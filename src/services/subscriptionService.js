const { stripe, STRIPE_PRICES, PLANS } = require('../config/stripe');
const db = require('../config/database');
const logger = require('../utils/logger');
const { AppError } = require('../utils/errorHandler');

/**
 * Subscription Service
 * Handles all subscription-related operations
 */
class SubscriptionService {
  /**
   * Create a new subscription for a user
   * @param {string} userId - User ID
   * @param {string} priceId - Stripe Price ID
   * @param {string} paymentMethodId - Stripe Payment Method ID
   * @returns {Promise<Object>} Subscription details
   */
  static async createSubscription(userId, priceId, paymentMethodId) {
    try {
      // Validate price ID
      if (!PLANS[priceId]) {
        throw new AppError('Invalid subscription plan', 400);
      }

      // Get or create Stripe customer
      const customer = await this.getOrCreateCustomer(userId);

      // Attach payment method to customer
      await stripe.paymentMethods.attach(paymentMethodId, {
        customer: customer.id,
      });

      // Set as default payment method
      await stripe.customers.update(customer.id, {
        invoice_settings: {
          default_payment_method: paymentMethodId,
        },
      });

      // Check if user already has an active subscription
      const existingSubscription = await this.getActiveSubscription(userId);
      if (existingSubscription) {
        throw new AppError('User already has an active subscription', 400);
      }

      // Create subscription
      const subscription = await stripe.subscriptions.create({
        customer: customer.id,
        items: [{ price: priceId }],
        payment_behavior: 'default_incomplete',
        payment_settings: { save_default_payment_method: 'on_subscription' },
        expand: ['latest_invoice.payment_intent'],
        metadata: {
          userId,
        },
      });

      // Store subscription in database
      await db.query(
        `INSERT INTO subscriptions 
        (id, user_id, stripe_subscription_id, stripe_price_id, status, plan_name, current_period_start, current_period_end)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          require('uuid').v4(),
          userId,
          subscription.id,
          priceId,
          subscription.status,
          PLANS[priceId].name,
          new Date(subscription.current_period_start * 1000),
          new Date(subscription.current_period_end * 1000),
        ]
      );

      logger.info('Subscription created', { userId, subscriptionId: subscription.id });

      return {
        subscriptionId: subscription.id,
        clientSecret: subscription.latest_invoice.payment_intent.client_secret,
        status: subscription.status,
      };
    } catch (error) {
      logger.error('Error creating subscription:', error);
      throw error;
    }
  }

  /**
   * Update an existing subscription (upgrade/downgrade)
   * @param {string} userId - User ID
   * @param {string} newPriceId - New Stripe Price ID
   * @returns {Promise<Object>} Updated subscription details
   */
  static async updateSubscription(userId, newPriceId) {
    try {
      // Validate new price ID
      if (!PLANS[newPriceId]) {
        throw new AppError('Invalid subscription plan', 400);
      }

      // Get current subscription
      const currentSub = await this.getActiveSubscription(userId);
      if (!currentSub) {
        throw new AppError('No active subscription found', 404);
      }

      // Get Stripe subscription
      const stripeSubscription = await stripe.subscriptions.retrieve(
        currentSub.stripe_subscription_id
      );

      // Update subscription
      const updatedSubscription = await stripe.subscriptions.update(
        stripeSubscription.id,
        {
          items: [
            {
              id: stripeSubscription.items.data[0].id,
              price: newPriceId,
            },
          ],
          proration_behavior: 'create_prorations', // Calculate prorated charges
        }
      );

      // Update database
      await db.query(
        `UPDATE subscriptions 
        SET stripe_price_id = $1, plan_name = $2, updated_at = NOW()
        WHERE user_id = $3 AND stripe_subscription_id = $4`,
        [newPriceId, PLANS[newPriceId].name, userId, stripeSubscription.id]
      );

      logger.info('Subscription updated', { userId, subscriptionId: updatedSubscription.id });

      return {
        subscriptionId: updatedSubscription.id,
        status: updatedSubscription.status,
        plan: PLANS[newPriceId].name,
      };
    } catch (error) {
      logger.error('Error updating subscription:', error);
      throw error;
    }
  }

  /**
   * Cancel a subscription (at period end)
   * @param {string} userId - User ID
   * @param {boolean} immediately - Cancel immediately or at period end
   * @returns {Promise<Object>} Cancellation details
   */
  static async cancelSubscription(userId, immediately = false) {
    try {
      const currentSub = await this.getActiveSubscription(userId);
      if (!currentSub) {
        throw new AppError('No active subscription found', 404);
      }

      let updatedSubscription;

      if (immediately) {
        // Cancel immediately
        updatedSubscription = await stripe.subscriptions.cancel(
          currentSub.stripe_subscription_id
        );

        // Update database
        await db.query(
          `UPDATE subscriptions 
          SET status = $1, updated_at = NOW()
          WHERE user_id = $2 AND stripe_subscription_id = $3`,
          ['canceled', userId, currentSub.stripe_subscription_id]
        );
      } else {
        // Cancel at period end
        updatedSubscription = await stripe.subscriptions.update(
          currentSub.stripe_subscription_id,
          {
            cancel_at_period_end: true,
          }
        );

        // Update database
        await db.query(
          `UPDATE subscriptions 
          SET cancel_at_period_end = true, updated_at = NOW()
          WHERE user_id = $2 AND stripe_subscription_id = $3`,
          [userId, currentSub.stripe_subscription_id]
        );
      }

      logger.info('Subscription canceled', { 
        userId, 
        subscriptionId: updatedSubscription.id,
        immediately 
      });

      return {
        subscriptionId: updatedSubscription.id,
        status: updatedSubscription.status,
        cancelAtPeriodEnd: updatedSubscription.cancel_at_period_end,
        currentPeriodEnd: new Date(updatedSubscription.current_period_end * 1000),
      };
    } catch (error) {
      logger.error('Error canceling subscription:', error);
      throw error;
    }
  }

  /**
   * Resume a canceled subscription (that hasn't ended yet)
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Resumed subscription details
   */
  static async resumeSubscription(userId) {
    try {
      const currentSub = await this.getActiveSubscription(userId);
      if (!currentSub) {
        throw new AppError('No subscription found', 404);
      }

      if (!currentSub.cancel_at_period_end) {
        throw new AppError('Subscription is not scheduled for cancellation', 400);
      }

      // Resume subscription
      const updatedSubscription = await stripe.subscriptions.update(
        currentSub.stripe_subscription_id,
        {
          cancel_at_period_end: false,
        }
      );

      // Update database
      await db.query(
        `UPDATE subscriptions 
        SET cancel_at_period_end = false, updated_at = NOW()
        WHERE user_id = $1 AND stripe_subscription_id = $2`,
        [userId, currentSub.stripe_subscription_id]
      );

      logger.info('Subscription resumed', { userId, subscriptionId: updatedSubscription.id });

      return {
        subscriptionId: updatedSubscription.id,
        status: updatedSubscription.status,
        cancelAtPeriodEnd: false,
      };
    } catch (error) {
      logger.error('Error resuming subscription:', error);
      throw error;
    }
  }

  /**
   * Get active subscription for a user
   * @param {string} userId - User ID
   * @returns {Promise<Object|null>} Subscription details or null
   */
  static async getActiveSubscription(userId) {
    try {
      const result = await db.query(
        `SELECT * FROM subscriptions 
        WHERE user_id = $1 AND status IN ('active', 'trialing', 'past_due')
        ORDER BY created_at DESC LIMIT 1`,
        [userId]
      );

      return result.rows[0] || null;
    } catch (error) {
      logger.error('Error getting active subscription:', error);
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
      // Check if user already has a Stripe customer
      const userResult = await db.query(
        'SELECT stripe_customer_id, email FROM users WHERE id = $1',
        [userId]
      );

      if (!userResult.rows[0]) {
        throw new AppError('User not found', 404);
      }

      const user = userResult.rows[0];

      // If customer exists, return it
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
        metadata: {
          userId,
        },
      });

      // Update user with Stripe customer ID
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
   * Get subscription details including billing info
   * @param {string} userId - User ID
   * @returns {Promise<Object>} Complete subscription details
   */
  static async getSubscriptionDetails(userId) {
    try {
      const subscription = await this.getActiveSubscription(userId);
      if (!subscription) {
        return null;
      }

      // Get Stripe subscription for additional details
      const stripeSubscription = await stripe.subscriptions.retrieve(
        subscription.stripe_subscription_id,
        {
          expand: ['default_payment_method'],
        }
      );

      return {
        id: subscription.id,
        plan: subscription.plan_name,
        status: subscription.status,
        currentPeriodStart: subscription.current_period_start,
        currentPeriodEnd: subscription.current_period_end,
        cancelAtPeriodEnd: subscription.cancel_at_period_end,
        interval: PLANS[subscription.stripe_price_id]?.interval,
        paymentMethod: stripeSubscription.default_payment_method
          ? {
              brand: stripeSubscription.default_payment_method.card?.brand,
              last4: stripeSubscription.default_payment_method.card?.last4,
              expMonth: stripeSubscription.default_payment_method.card?.exp_month,
              expYear: stripeSubscription.default_payment_method.card?.exp_year,
            }
          : null,
      };
    } catch (error) {
      logger.error('Error getting subscription details:', error);
      throw error;
    }
  }
}

module.exports = SubscriptionService;
