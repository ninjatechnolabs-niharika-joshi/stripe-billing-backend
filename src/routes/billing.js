const express = require('express');
const { asyncHandler } = require('../utils/errorHandler');
const SubscriptionService = require('../services/subscriptionService');
const CreditsService = require('../services/creditsService');
const PaymentMethodService = require('../services/paymentMethodService');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

/**
 * @route   GET /api/billing/status
 * @desc    Get complete billing status for user
 * @access  Private
 */
router.get(
  '/status',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    // Fetch all billing-related data in parallel
    const [subscription, creditBalance, paymentMethods] = await Promise.all([
      SubscriptionService.getSubscriptionDetails(userId),
      CreditsService.getCreditBalance(userId),
      PaymentMethodService.getPaymentMethods(userId),
    ]);

    res.json({
      success: true,
      data: {
        subscription,
        credits: {
          balance: creditBalance,
        },
        paymentMethods,
      },
    });
  })
);

module.exports = router;
