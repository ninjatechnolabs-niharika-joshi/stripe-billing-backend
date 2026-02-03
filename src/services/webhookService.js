const { stripe } = require('../config/stripe');
const db = require('../config/database');
const logger = require('../utils/logger');
const CreditsService = require('./creditsService');

/**
 * Webhook Service
 * Handles all Stripe webhook events with idempotency
 */
class WebhookService {
  /**
   * Verify webhook signature
   * @param {string} payload - Raw request body
   * @param {string} signature - Stripe signature header
   * @returns {Object} Verified event object
   */
  static verifyWebhook(payload, signature) {
    try {
      const event = stripe.webhooks.constructEvent(
        payload,
        signature,
        process.env.STRIPE_WEBHOOK_SECRET
      );
      return event;
    } catch (error) {
      logger.error('Webhook signature verification failed:', error);
      throw new Error('Invalid signature');
    }
  }

  /**
   * Check if webhook event has already been processed (idempotency)
   * @param {string} eventId - Stripe event ID
   * @returns {Promise<boolean>} True if already processed
   */
  static async isEventProcessed(eventId) {
    try {
      const result = await db.query(
        'SELECT processed FROM webhook_events WHERE stripe_event_id = $1',
        [eventId]
      );

      return result.rows.length > 0 && result.rows[0].processed;
    } catch (error) {
      logger.error('Error checking event status:', error);
      return false;
    }
  }

  /**
   * Mark webhook event as processed
   * @param {string} eventId - Stripe event ID
   * @param {string} eventType - Event type
   * @returns {Promise<void>}
   */
  static async markEventProcessed(eventId, eventType) {
    try {
      await db.query(
        `INSERT INTO webhook_events (id, stripe_event_id, event_type, processed)
        VALUES ($1, $2, $3, true)
        ON CONFLICT (stripe_event_id) DO UPDATE SET processed = true`,
        [require('uuid').v4(), eventId, eventType]
      );
    } catch (error) {
      logger.error('Error marking event as processed:', error);
    }
  }

  /**
   * Handle webhook event
   * @param {Object} event - Stripe event object
   * @returns {Promise<Object>} Processing result
   */
  static async handleEvent(event) {
    logger.info('Processing webhook event', { 
      eventId: event.id, 
      type: event.type 
    });

    // Check if already processed
    if (await this.isEventProcessed(event.id)) {
      logger.info('Event already processed', { eventId: event.id });
      return { success: true, message: 'Event already processed' };
    }

    try {
      let result;

      switch (event.type) {
        // Subscription events
        case 'customer.subscription.created':
          result = await this.handleSubscriptionCreated(event.data.object);
          break;

        case 'customer.subscription.updated':
          result = await this.handleSubscriptionUpdated(event.data.object);
          break;

        case 'customer.subscription.deleted':
          result = await this.handleSubscriptionDeleted(event.data.object);
          break;

        // Invoice events
        case 'invoice.payment_succeeded':
          result = await this.handleInvoicePaymentSucceeded(event.data.object);
          break;

        case 'invoice.payment_failed':
          result = await this.handleInvoicePaymentFailed(event.data.object);
          break;

        // Payment Intent events (for one-time credit purchases)
        case 'payment_intent.succeeded':
          result = await this.handlePaymentIntentSucceeded(event.data.object);
          break;

        case 'payment_intent.payment_failed':
          result = await this.handlePaymentIntentFailed(event.data.object);
          break;

        // Payment Method events
        case 'payment_method.attached':
          result = await this.handlePaymentMethodAttached(event.data.object);
          break;

        case 'payment_method.detached':
          result = await this.handlePaymentMethodDetached(event.data.object);
          break;

        default:
          logger.info('Unhandled webhook event type', { type: event.type });
          result = { success: true, message: 'Event type not handled' };
      }

      // Mark as processed
      await this.markEventProcessed(event.id, event.type);

      logger.info('Webhook event processed successfully', { 
        eventId: event.id, 
        type: event.type 
      });

      return result;
    } catch (error) {
      logger.error('Error processing webhook event:', {
        eventId: event.id,
        type: event.type,
        error: error.message,
      });
      throw error;
    }
  }

  /**
   * Handle subscription created event
   * @param {Object} subscription - Stripe subscription object
   */
  static async handleSubscriptionCreated(subscription) {
    const userId = subscription.metadata?.userId;

    if (!userId) {
      logger.warn('Subscription created without userId metadata', { 
        subscriptionId: subscription.id 
      });
      return { success: false, message: 'No userId in metadata' };
    }

    // Update or insert subscription
    await db.query(
      `INSERT INTO subscriptions 
      (id, user_id, stripe_subscription_id, stripe_price_id, status, plan_name, current_period_start, current_period_end, cancel_at_period_end)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (stripe_subscription_id) DO UPDATE SET
        status = EXCLUDED.status,
        current_period_start = EXCLUDED.current_period_start,
        current_period_end = EXCLUDED.current_period_end,
        updated_at = NOW()`,
      [
        require('uuid').v4(),
        userId,
        subscription.id,
        subscription.items.data[0].price.id,
        subscription.status,
        'Subscription', // You can derive plan name from price ID
        new Date(subscription.current_period_start * 1000),
        new Date(subscription.current_period_end * 1000),
        subscription.cancel_at_period_end,
      ]
    );

    logger.info('Subscription created in database', { 
      userId, 
      subscriptionId: subscription.id 
    });

    return { success: true };
  }

  /**
   * Handle subscription updated event
   * @param {Object} subscription - Stripe subscription object
   */
  static async handleSubscriptionUpdated(subscription) {
    await db.query(
      `UPDATE subscriptions SET
        status = $1,
        stripe_price_id = $2,
        current_period_start = $3,
        current_period_end = $4,
        cancel_at_period_end = $5,
        updated_at = NOW()
      WHERE stripe_subscription_id = $6`,
      [
        subscription.status,
        subscription.items.data[0].price.id,
        new Date(subscription.current_period_start * 1000),
        new Date(subscription.current_period_end * 1000),
        subscription.cancel_at_period_end,
        subscription.id,
      ]
    );

    logger.info('Subscription updated in database', { 
      subscriptionId: subscription.id,
      status: subscription.status 
    });

    return { success: true };
  }

  /**
   * Handle subscription deleted event
   * @param {Object} subscription - Stripe subscription object
   */
  static async handleSubscriptionDeleted(subscription) {
    await db.query(
      `UPDATE subscriptions SET
        status = 'canceled',
        updated_at = NOW()
      WHERE stripe_subscription_id = $1`,
      [subscription.id]
    );

    logger.info('Subscription canceled in database', { 
      subscriptionId: subscription.id 
    });

    return { success: true };
  }

  /**
   * Handle successful invoice payment
   * @param {Object} invoice - Stripe invoice object
   */
  static async handleInvoicePaymentSucceeded(invoice) {
    // Update subscription status if applicable
    if (invoice.subscription) {
      await db.query(
        `UPDATE subscriptions SET
          status = 'active',
          updated_at = NOW()
        WHERE stripe_subscription_id = $1`,
        [invoice.subscription]
      );

      logger.info('Subscription activated after payment', { 
        subscriptionId: invoice.subscription 
      });
    }

    return { success: true };
  }

  /**
   * Handle failed invoice payment
   * @param {Object} invoice - Stripe invoice object
   */
  static async handleInvoicePaymentFailed(invoice) {
    // Update subscription status
    if (invoice.subscription) {
      await db.query(
        `UPDATE subscriptions SET
          status = 'past_due',
          updated_at = NOW()
        WHERE stripe_subscription_id = $1`,
        [invoice.subscription]
      );

      logger.warn('Subscription payment failed', { 
        subscriptionId: invoice.subscription,
        invoiceId: invoice.id 
      });

      // TODO: Send notification to user about failed payment
    }

    return { success: true };
  }

  /**
   * Handle successful payment intent (credit purchases)
   * @param {Object} paymentIntent - Stripe payment intent object
   */
  static async handlePaymentIntentSucceeded(paymentIntent) {
    // Check if this is a credit purchase
    if (paymentIntent.metadata?.type === 'credit_purchase') {
      await CreditsService.processCreditPurchase(paymentIntent.id);
      logger.info('Credit purchase processed via webhook', { 
        paymentIntentId: paymentIntent.id 
      });
    }

    return { success: true };
  }

  /**
   * Handle failed payment intent
   * @param {Object} paymentIntent - Stripe payment intent object
   */
  static async handlePaymentIntentFailed(paymentIntent) {
    logger.warn('Payment intent failed', {
      paymentIntentId: paymentIntent.id,
      lastPaymentError: paymentIntent.last_payment_error,
    });

    // TODO: Send notification to user about failed payment

    return { success: true };
  }

  /**
   * Handle payment method attached
   * @param {Object} paymentMethod - Stripe payment method object
   */
  static async handlePaymentMethodAttached(paymentMethod) {
    // Payment method attachment is handled in the PaymentMethodService
    // This webhook is mainly for logging/monitoring
    logger.info('Payment method attached', { 
      paymentMethodId: paymentMethod.id,
      customerId: paymentMethod.customer 
    });

    return { success: true };
  }

  /**
   * Handle payment method detached
   * @param {Object} paymentMethod - Stripe payment method object
   */
  static async handlePaymentMethodDetached(paymentMethod) {
    // Remove from database if exists
    await db.query(
      'DELETE FROM payment_methods WHERE stripe_payment_method_id = $1',
      [paymentMethod.id]
    );

    logger.info('Payment method detached', { 
      paymentMethodId: paymentMethod.id 
    });

    return { success: true };
  }

  /**
   * Get webhook event history
   * @param {number} limit - Number of events to return
   * @returns {Promise<Array>} Webhook events
   */
  static async getWebhookHistory(limit = 100) {
    try {
      const result = await db.query(
        `SELECT stripe_event_id, event_type, processed, created_at
        FROM webhook_events
        ORDER BY created_at DESC
        LIMIT $1`,
        [limit]
      );

      return result.rows;
    } catch (error) {
      logger.error('Error getting webhook history:', error);
      throw error;
    }
  }
}

module.exports = WebhookService;
