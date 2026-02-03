const { stripe, STRIPE_PRICES, CREDIT_AMOUNTS } = require('../config/stripe');
const db = require('../config/database');
const logger = require('../utils/logger');
const { AppError } = require('../utils/errorHandler');

/**
 * Credits Service
 * Handles credit purchase, usage, and balance management
 */
class CreditsService {
  /**
   * Create a payment intent for credit purchase
   * @param {string} userId - User ID
   * @param {string} priceId - Stripe Price ID for credit pack
   * @returns {Promise<Object>} Payment intent details
   */
  static async createCreditPurchaseIntent(userId, priceId) {
    try {
      // Validate price ID
      if (!CREDIT_AMOUNTS[priceId]) {
        throw new AppError('Invalid credit pack', 400);
      }

      // Get Stripe price to determine amount
      const price = await stripe.prices.retrieve(priceId);
      
      // Get or create Stripe customer
      const customer = await this.getOrCreateCustomer(userId);
      console.log({customer})

      // Create payment intent
      const paymentIntent = await stripe.paymentIntents.create({
        amount: price.unit_amount,
        currency: price.currency,
        customer: customer.id,
        metadata: {
          userId,
          priceId,
          creditAmount: CREDIT_AMOUNTS[priceId],
          type: 'credit_purchase',
        },
        description: `Purchase of ${CREDIT_AMOUNTS[priceId]} credits`,
        automatic_payment_methods: {
          enabled: true,
        },
      });

      logger.info('Credit purchase intent created', { 
        userId, 
        paymentIntentId: paymentIntent.id,
        creditAmount: CREDIT_AMOUNTS[priceId]
      });

      console.log({
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        amount: price.unit_amount,
        credits: CREDIT_AMOUNTS[priceId],
      })
      return {
        clientSecret: paymentIntent.client_secret,
        paymentIntentId: paymentIntent.id,
        amount: price.unit_amount,
        credits: CREDIT_AMOUNTS[priceId],
      };
    } catch (error) {
      logger.error('Error creating credit purchase intent:', error);
      throw error;
    }
  }

  /**
   * Process successful credit purchase (called by webhook)
   * @param {string} paymentIntentId - Stripe Payment Intent ID
   * @returns {Promise<Object>} Credit transaction details
   */
  static async processCreditPurchase(paymentIntentId) {
    try {
      // Retrieve payment intent
      const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);

      const { userId, creditAmount, priceId } = paymentIntent.metadata;

      if (!userId || !creditAmount) {
        throw new AppError('Invalid payment intent metadata', 400);
      }

      // Use transaction to ensure atomicity
      const result = await db.transaction(async (client) => {
        // Check if this payment has already been processed (idempotency)
        const existingTransaction = await client.query(
          `SELECT id FROM credit_transactions 
          WHERE stripe_payment_intent_id = $1`,
          [paymentIntentId]
        );

        if (existingTransaction.rows.length > 0) {
          logger.warn('Payment intent already processed', { paymentIntentId });
          return existingTransaction.rows[0];
        }

        // Get or create credit balance
        let creditBalance = await client.query(
          `SELECT id, balance FROM credits WHERE user_id = $1`,
          [userId]
        );

        if (creditBalance.rows.length === 0) {
          // Create credit balance
          await client.query(
            `INSERT INTO credits (id, user_id, balance) VALUES ($1, $2, $3)`,
            [require('uuid').v4(), userId, 0]
          );
          creditBalance = await client.query(
            `SELECT id, balance FROM credits WHERE user_id = $1`,
            [userId]
          );
        }

        const currentBalance = creditBalance.rows[0].balance;
        const newBalance = currentBalance + parseInt(creditAmount);

        // Update credit balance
        await client.query(
          `UPDATE credits SET balance = $1, updated_at = NOW() WHERE user_id = $2`,
          [newBalance, userId]
        );

        // Create transaction record
        const transactionId = require('uuid').v4();
        await client.query(
          `INSERT INTO credit_transactions 
          (id, user_id, amount, transaction_type, stripe_payment_intent_id, description)
          VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            transactionId,
            userId,
            parseInt(creditAmount),
            'purchase',
            paymentIntentId,
            `Purchased ${creditAmount} credits`,
          ]
        );

        logger.info('Credit purchase processed', {
          userId,
          paymentIntentId,
          creditAmount,
          newBalance,
        });

        return {
          transactionId,
          userId,
          creditAmount: parseInt(creditAmount),
          newBalance,
        };
      });

      return result;
    } catch (error) {
      logger.error('Error processing credit purchase:', error);
      throw error;
    }
  }

  /**
   * Deduct credits from user balance
   * @param {string} userId - User ID
   * @param {number} amount - Amount of credits to deduct
   * @param {string} description - Transaction description
   * @returns {Promise<Object>} Transaction details
   */
  static async deductCredits(userId, amount, description = 'Credit usage') {
    try {
      if (amount <= 0) {
        throw new AppError('Amount must be positive', 400);
      }

      const result = await db.transaction(async (client) => {
        // Get current balance with row lock (FOR UPDATE)
        const creditBalance = await client.query(
          `SELECT id, balance FROM credits WHERE user_id = $1 FOR UPDATE`,
          [userId]
        );

        if (creditBalance.rows.length === 0) {
          throw new AppError('No credit balance found', 404);
        }

        const currentBalance = creditBalance.rows[0].balance;

        if (currentBalance < amount) {
          throw new AppError('Insufficient credits', 400);
        }

        const newBalance = currentBalance - amount;

        // Update balance
        await client.query(
          `UPDATE credits SET balance = $1, updated_at = NOW() WHERE user_id = $2`,
          [newBalance, userId]
        );

        // Create transaction record (negative amount for deduction)
        const transactionId = require('uuid').v4();
        await client.query(
          `INSERT INTO credit_transactions 
          (id, user_id, amount, transaction_type, description)
          VALUES ($1, $2, $3, $4, $5)`,
          [transactionId, userId, -amount, 'usage', description]
        );

        logger.info('Credits deducted', { userId, amount, newBalance });

        return {
          transactionId,
          userId,
          amountDeducted: amount,
          newBalance,
        };
      });

      return result;
    } catch (error) {
      logger.error('Error deducting credits:', error);
      throw error;
    }
  }

  /**
   * Get credit balance for a user
   * @param {string} userId - User ID
   * @returns {Promise<number>} Credit balance
   */
  static async getCreditBalance(userId) {
    try {
      const result = await db.query(
        `SELECT balance FROM credits WHERE user_id = $1`,
        [userId]
      );

      if (result.rows.length === 0) {
        // Create initial balance
        await db.query(
          `INSERT INTO credits (id, user_id, balance) VALUES ($1, $2, $3)`,
          [require('uuid').v4(), userId, 0]
        );
        return 0;
      }

      return result.rows[0].balance;
    } catch (error) {
      logger.error('Error getting credit balance:', error);
      throw error;
    }
  }

  /**
   * Get credit transaction history
   * @param {string} userId - User ID
   * @param {number} limit - Number of transactions to return
   * @returns {Promise<Array>} Transaction history
   */
  static async getCreditHistory(userId, limit = 50) {
    try {
      const result = await db.query(
        `SELECT id, amount, transaction_type, description, created_at
        FROM credit_transactions
        WHERE user_id = $1
        ORDER BY created_at DESC
        LIMIT $2`,
        [userId, limit]
      );

      return result.rows;
    } catch (error) {
      logger.error('Error getting credit history:', error);
      throw error;
    }
  }

  /**
   * Get or create Stripe customer for a user
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Stripe customer object
   */
  static async getOrCreateCustomer(userId) {
    try {
      const userResult = await db.query(
        'SELECT stripe_customer_id, email FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]) {
        throw new AppError('User not found', 404);
      }

      const user = userResult.rows[0];

      if (user.stripe_customer_id) {
        try {
          const customer = await stripe.customers.retrieve(user.stripe_customer_id);
          if (!customer.deleted) {
            return customer;
          }
        } catch (error) {
          logger.warn('Stripe customer not found, creating new one', { userId });
        }
      }

      // Create new Stripe customer
      const customer = await stripe.customers.create({
        email: user.email,
        metadata: { userId },
      });

      await db.query(
        'UPDATE users SET stripe_customer_id = $1 WHERE id = $2',
        [customer.id, userId]
      );

      logger.info('Stripe customer created', { userId, customerId: customer.id });

      return customer;
    } catch (error) {
      logger.error('Error getting or creating customer:', error);
      throw error;
    }
  }

  /**
   * Refund credit purchase (admin function)
   * @param {string} paymentIntentId - Stripe Payment Intent ID
   * @returns {Promise<Object>} Refund details
   */
  static async refundCreditPurchase(paymentIntentId) {
    try {
      // Retrieve payment intent
      const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
      const { userId, creditAmount } = paymentIntent.metadata;

      // Create refund in Stripe
      const refund = await stripe.refunds.create({
        payment_intent: paymentIntentId,
      });

      // Deduct credits from user balance (if they haven't been used)
      await db.transaction(async (client) => {
        const creditBalance = await client.query(
          `SELECT balance FROM credits WHERE user_id = $1 FOR UPDATE`,
          [userId]
        );

        if (creditBalance.rows.length > 0) {
          const currentBalance = creditBalance.rows[0].balance;
          const newBalance = Math.max(0, currentBalance - parseInt(creditAmount));

          await client.query(
            `UPDATE credits SET balance = $1, updated_at = NOW() WHERE user_id = $2`,
            [newBalance, userId]
          );

          // Create refund transaction
          await client.query(
            `INSERT INTO credit_transactions 
            (id, user_id, amount, transaction_type, stripe_payment_intent_id, description)
            VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              require('uuid').v4(),
              userId,
              -parseInt(creditAmount),
              'refund',
              paymentIntentId,
              `Refund of ${creditAmount} credits`,
            ]
          );
        }
      });

      logger.info('Credit purchase refunded', { userId, paymentIntentId, creditAmount });

      return {
        refundId: refund.id,
        status: refund.status,
        creditAmount: parseInt(creditAmount),
      };
    } catch (error) {
      logger.error('Error refunding credit purchase:', error);
      throw error;
    }
  }
}

module.exports = CreditsService;
console.log(process.env.STRIPE_SECRET_KEY?.startsWith('sk_'));
