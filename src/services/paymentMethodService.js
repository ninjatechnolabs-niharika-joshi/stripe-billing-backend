const { stripe } = require('../config/stripe');
const db = require('../config/database');
const logger = require('../utils/logger');
const { AppError } = require('../utils/errorHandler');

/**
 * Payment Method Service
 * Handles saved cards and payment method management (PCI-compliant)
 */
class PaymentMethodService {
  /**
   * Attach a payment method to a customer and save to database
   * @param {string} userId - User ID
   * @param {string} paymentMethodId - Stripe Payment Method ID
   * @param {boolean} setAsDefault - Set as default payment method
   * @returns {Promise<Object>} Payment method details
   */
  static async attachPaymentMethod(userId, paymentMethodId, setAsDefault = false) {
    try {
      // Get user's Stripe customer ID
      const userResult = await db.query(
        'SELECT stripe_customer_id FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]?.stripe_customer_id) {
        throw new AppError('Stripe customer not found', 404);
      }

      const customerId = userResult.rows[0].stripe_customer_id;

      // Attach payment method to customer
      const paymentMethod = await stripe.paymentMethods.attach(paymentMethodId, {
        customer: customerId,
      });

      // Save to database
      await db.query(
        `INSERT INTO payment_methods 
        (id, user_id, stripe_payment_method_id, type, card_brand, card_last4, card_exp_month, card_exp_year, is_default)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          require('uuid').v4(),
          userId,
          paymentMethod.id,
          paymentMethod.type,
          paymentMethod.card?.brand,
          paymentMethod.card?.last4,
          paymentMethod.card?.exp_month,
          paymentMethod.card?.exp_year,
          setAsDefault,
        ]
      );

      // Set as default if requested
      if (setAsDefault) {
        await this.setDefaultPaymentMethod(userId, paymentMethodId);
      }

      logger.info('Payment method attached', { userId, paymentMethodId });

      return this.formatPaymentMethod(paymentMethod, setAsDefault);
    } catch (error) {
      logger.error('Error attaching payment method:', error);
      throw error;
    }
  }

  /**
   * Detach a payment method from a customer
   * @param {string} userId - User ID
   * @param {string} paymentMethodId - Stripe Payment Method ID
   * @returns {Promise<Object>} Detachment confirmation
   */
  static async detachPaymentMethod(userId, paymentMethodId) {
    try {
      // Verify payment method belongs to user
      const pmResult = await db.query(
        'SELECT id, is_default FROM payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2',
        [userId, paymentMethodId]
      );

      if (pmResult.rows.length === 0) {
        throw new AppError('Payment method not found', 404);
      }

      // Don't allow removing the only payment method if user has active subscription
      const activeSubscription = await db.query(
        `SELECT id FROM subscriptions 
        WHERE user_id = $1 AND status IN ('active', 'trialing', 'past_due')`,
        [userId]
      );

      if (activeSubscription.rows.length > 0) {
        const paymentMethodCount = await db.query(
          'SELECT COUNT(*) FROM payment_methods WHERE user_id = $1',
          [userId]
        );

        if (parseInt(paymentMethodCount.rows[0].count) === 1) {
          throw new AppError('Cannot remove the only payment method with an active subscription', 400);
        }
      }

      // If this is the default, set another as default first
      if (pmResult.rows[0].is_default) {
        const otherPm = await db.query(
          `SELECT stripe_payment_method_id FROM payment_methods 
          WHERE user_id = $1 AND stripe_payment_method_id != $2 
          LIMIT 1`,
          [userId, paymentMethodId]
        );

        if (otherPm.rows.length > 0) {
          await this.setDefaultPaymentMethod(userId, otherPm.rows[0].stripe_payment_method_id);
        }
      }

      // Detach from Stripe
      await stripe.paymentMethods.detach(paymentMethodId);

      // Remove from database
      await db.query(
        'DELETE FROM payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2',
        [userId, paymentMethodId]
      );

      logger.info('Payment method detached', { userId, paymentMethodId });

      return { success: true, paymentMethodId };
    } catch (error) {
      logger.error('Error detaching payment method:', error);
      throw error;
    }
  }

  /**
   * Set a payment method as default
   * @param {string} userId - User ID
   * @param {string} paymentMethodId - Stripe Payment Method ID
   * @returns {Promise<Object>} Updated payment method details
   */
  static async setDefaultPaymentMethod(userId, paymentMethodId) {
    try {
      // Verify payment method belongs to user
      const pmResult = await db.query(
        'SELECT id FROM payment_methods WHERE user_id = $1 AND stripe_payment_method_id = $2',
        [userId, paymentMethodId]
      );

      if (pmResult.rows.length === 0) {
        throw new AppError('Payment method not found', 404);
      }

      // Get user's Stripe customer ID
      const userResult = await db.query(
        'SELECT stripe_customer_id FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]?.stripe_customer_id) {
        throw new AppError('Stripe customer not found', 404);
      }

      const customerId = userResult.rows[0].stripe_customer_id;

      await db.transaction(async (client) => {
        // Remove default from all other payment methods
        await client.query(
          'UPDATE payment_methods SET is_default = false WHERE user_id = $1',
          [userId]
        );

        // Set new default
        await client.query(
          'UPDATE payment_methods SET is_default = true WHERE user_id = $1 AND stripe_payment_method_id = $2',
          [userId, paymentMethodId]
        );

        // Update in Stripe (for subscriptions and invoices)
        await stripe.customers.update(customerId, {
          invoice_settings: {
            default_payment_method: paymentMethodId,
          },
        });
      });

      logger.info('Default payment method updated', { userId, paymentMethodId });

      return { success: true, defaultPaymentMethod: paymentMethodId };
    } catch (error) {
      logger.error('Error setting default payment method:', error);
      throw error;
    }
  }

  /**
   * Get all payment methods for a user
   * @param {string} userId - User ID
   * @returns {Promise<Array>} List of payment methods
   */
  static async getPaymentMethods(userId) {
    try {
      // Get from database
      const result = await db.query(
        `SELECT stripe_payment_method_id, type, card_brand, card_last4, 
        card_exp_month, card_exp_year, is_default, created_at
        FROM payment_methods
        WHERE user_id = $1
        ORDER BY is_default DESC, created_at DESC`,
        [userId]
      );

      return result.rows.map(pm => ({
        id: pm.stripe_payment_method_id,
        type: pm.type,
        card: {
          brand: pm.card_brand,
          last4: pm.card_last4,
          expMonth: pm.card_exp_month,
          expYear: pm.card_exp_year,
        },
        isDefault: pm.is_default,
        createdAt: pm.created_at,
      }));
    } catch (error) {
      logger.error('Error getting payment methods:', error);
      throw error;
    }
  }

  /**
   * Get default payment method for a user
   * @param {string} userId - User ID
   * @returns {Promise<Object|null>} Default payment method or null
   */
  static async getDefaultPaymentMethod(userId) {
    try {
      const result = await db.query(
        `SELECT stripe_payment_method_id, type, card_brand, card_last4, 
        card_exp_month, card_exp_year
        FROM payment_methods
        WHERE user_id = $1 AND is_default = true`,
        [userId]
      );

      if (result.rows.length === 0) {
        return null;
      }

      const pm = result.rows[0];
      return {
        id: pm.stripe_payment_method_id,
        type: pm.type,
        card: {
          brand: pm.card_brand,
          last4: pm.card_last4,
          expMonth: pm.card_exp_month,
          expYear: pm.card_exp_year,
        },
      };
    } catch (error) {
      logger.error('Error getting default payment method:', error);
      throw error;
    }
  }

  /**
   * Create a Setup Intent for adding a new card
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Setup Intent details
   */
  static async createSetupIntent(userId) {
    try {
      // Get or create Stripe customer
      const userResult = await db.query(
        'SELECT stripe_customer_id, email FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]) {
        throw new AppError('User not found', 404);
      }

      let customerId = userResult.rows[0].stripe_customer_id;

      // Create customer if doesn't exist
      if (!customerId) {
        const customer = await stripe.customers.create({
          email: userResult.rows[0].email,
          metadata: { userId },
        });

        customerId = customer.id;

        await db.query(
          'UPDATE users SET stripe_customer_id = $1 WHERE id = $2',
          [customerId, userId]
        );
      }

      // Create Setup Intent
      const setupIntent = await stripe.setupIntents.create({
        customer: customerId,
        payment_method_types: ['card'],
        metadata: { userId },
      });

      logger.info('Setup intent created', { userId, setupIntentId: setupIntent.id });

      return {
        clientSecret: setupIntent.client_secret,
        setupIntentId: setupIntent.id,
      };
    } catch (error) {
      logger.error('Error creating setup intent:', error);
      throw error;
    }
  }

  /**
   * Format payment method for API response
   * @param {Object} paymentMethod - Stripe payment method
   * @param {boolean} isDefault - Is default payment method
   * @returns {Object} Formatted payment method
   */
  static formatPaymentMethod(paymentMethod, isDefault = false) {
    return {
      id: paymentMethod.id,
      type: paymentMethod.type,
      card: paymentMethod.card ? {
        brand: paymentMethod.card.brand,
        last4: paymentMethod.card.last4,
        expMonth: paymentMethod.card.exp_month,
        expYear: paymentMethod.card.exp_year,
      } : null,
      isDefault,
    };
  }

  /**
   * Sync payment methods from Stripe (useful for recovery)
   * @param {string} userId - User ID
   * @returns {Promise<Array>} Synced payment methods
   */
  static async syncPaymentMethods(userId) {
    try {
      const userResult = await db.query(
        'SELECT stripe_customer_id FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]?.stripe_customer_id) {
        throw new AppError('Stripe customer not found', 404);
      }

      const customerId = userResult.rows[0].stripe_customer_id;

      // Get payment methods from Stripe
      const paymentMethods = await stripe.paymentMethods.list({
        customer: customerId,
        type: 'card',
      });

      // Get current default from Stripe
      const customer = await stripe.customers.retrieve(customerId);
      const defaultPmId = customer.invoice_settings?.default_payment_method;

      await db.transaction(async (client) => {
        // Clear existing payment methods
        await client.query(
          'DELETE FROM payment_methods WHERE user_id = $1',
          [userId]
        );

        // Insert all payment methods
        for (const pm of paymentMethods.data) {
          await client.query(
            `INSERT INTO payment_methods 
            (id, user_id, stripe_payment_method_id, type, card_brand, card_last4, card_exp_month, card_exp_year, is_default)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [
              require('uuid').v4(),
              userId,
              pm.id,
              pm.type,
              pm.card?.brand,
              pm.card?.last4,
              pm.card?.exp_month,
              pm.card?.exp_year,
              pm.id === defaultPmId,
            ]
          );
        }
      });

      logger.info('Payment methods synced', { userId, count: paymentMethods.data.length });

      return await this.getPaymentMethods(userId);
    } catch (error) {
      logger.error('Error syncing payment methods:', error);
      throw error;
    }
  }
}

module.exports = PaymentMethodService;
