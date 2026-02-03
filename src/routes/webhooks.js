const express = require('express');
const { asyncHandler } = require('../utils/errorHandler');
const WebhookService = require('../services/webhookService');
const logger = require('../utils/logger');

const router = express.Router();

/**
 * @route   POST /api/webhooks/stripe
 * @desc    Handle Stripe webhook events
 * @access  Public (but verified via signature)
 * @note    This route must use raw body, not JSON parsed body
 */
router.post(
  '/stripe',
  express.raw({ type: 'application/json' }),
  asyncHandler(async (req, res) => {
    const signature = req.headers['stripe-signature'];

    if (!signature) {
      logger.error('No Stripe signature found in webhook request');
      return res.status(400).json({
        success: false,
        error: 'No signature provided',
      });
    }

    try {
      // Verify webhook signature
      const event = WebhookService.verifyWebhook(req.body, signature);

      // Handle the event
      const result = await WebhookService.handleEvent(event);

      res.json({
        success: true,
        received: true,
        eventId: event.id,
        result,
      });
    } catch (error) {
      logger.error('Webhook processing error:', {
        error: error.message,
        stack: error.stack,
      });

      // Return 400 for signature verification failures
      if (error.message === 'Invalid signature') {
        return res.status(400).json({
          success: false,
          error: 'Invalid signature',
        });
      }

      // Return 500 for other errors but acknowledge receipt
      // Stripe will retry failed webhooks
      res.status(500).json({
        success: false,
        error: 'Webhook processing failed',
      });
    }
  })
);

/**
 * @route   GET /api/webhooks/history
 * @desc    Get webhook event history (admin only)
 * @access  Private/Admin
 */
router.get(
  '/history',
  // Add admin authentication middleware here
  asyncHandler(async (req, res) => {
    const limit = parseInt(req.query.limit) || 100;

    const history = await WebhookService.getWebhookHistory(limit);

    res.json({
      success: true,
      data: history,
    });
  })
);

module.exports = router;
