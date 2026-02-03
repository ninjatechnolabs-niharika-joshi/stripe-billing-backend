const express = require('express');
const { body, param } = require('express-validator');
const { asyncHandler } = require('../utils/errorHandler');
const SubscriptionService = require('../services/subscriptionService');
const { validate } = require('../middleware/validator');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

/**
 * @route   POST /api/subscriptions/create
 * @desc    Create a new subscription
 * @access  Private
 */
router.post(
  '/create',
  // authenticate,
  [
    body('priceId').notEmpty().withMessage('Price ID is required'),
    body('paymentMethodId').notEmpty().withMessage('Payment method ID is required'),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { priceId, paymentMethodId } = req.body;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const subscription = await SubscriptionService.createSubscription(
      userId,
      priceId,
      paymentMethodId
    );

    res.status(201).json({
      success: true,
      data: subscription,
    });
  })
);

/**
 * @route   POST /api/subscriptions/update
 * @desc    Update subscription (upgrade/downgrade)
 * @access  Private
 */
router.post(
  '/update',
  // authenticate,
  [
    body('priceId').notEmpty().withMessage('New price ID is required'),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { priceId } = req.body;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const subscription = await SubscriptionService.updateSubscription(
      userId,
      priceId
    );

    res.json({
      success: true,
      data: subscription,
    });
  })
);

/**
 * @route   POST /api/subscriptions/cancel
 * @desc    Cancel subscription
 * @access  Private
 */
router.post(
  '/cancel',
  // authenticate,
  [
    body('immediately').optional().isBoolean(),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { immediately = false } = req.body;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const subscription = await SubscriptionService.cancelSubscription(
      userId,
      immediately
    );

    res.json({
      success: true,
      data: subscription,
    });
  })
);

/**
 * @route   POST /api/subscriptions/resume
 * @desc    Resume a canceled subscription
 * @access  Private
 */
router.post(
  '/resume',
  // authentica te,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const subscription = await SubscriptionService.resumeSubscription(userId);

    res.json({
      success: true,
      data: subscription,
    });
  })
);

/**
 * @route   GET /api/subscriptions/current
 * @desc    Get current subscription details
 * @access  Private
 */
router.get(
  '/current',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const subscription = await SubscriptionService.getSubscriptionDetails(userId);

    res.json({
      success: true,
      data: subscription,
    });
  })
);

module.exports = router;
