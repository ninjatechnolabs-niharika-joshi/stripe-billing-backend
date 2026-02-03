const express = require('express');
const { body, param } = require('express-validator');
const { asyncHandler } = require('../utils/errorHandler');
const PaymentMethodService = require('../services/paymentMethodService');
const { validate } = require('../middleware/validator');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

/**
 * @route   POST /api/payment-methods/setup-intent
 * @desc    Create setup intent for adding a new card
 * @access  Private
 */
router.post(
  '/setup-intent',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const setupIntent = await PaymentMethodService.createSetupIntent(userId);

    res.json({
      success: true,
      data: setupIntent,
    });
  })
);

/**
 * @route   POST /api/payment-methods/attach
 * @desc    Attach a payment method to customer
 * @access  Private
 */
router.post(
  '/attach',
  // authenticate,
  [
    body('paymentMethodId').notEmpty().withMessage('Payment method ID is required'),
    body('setAsDefault').optional().isBoolean(),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { paymentMethodId, setAsDefault = false } = req.body;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const paymentMethod = await PaymentMethodService.attachPaymentMethod(
      userId,
      paymentMethodId,
      setAsDefault
    );

    res.status(201).json({
      success: true,
      data: paymentMethod,
    });
  })
);

/**
 * @route   DELETE /api/payment-methods/:paymentMethodId
 * @desc    Detach a payment method
 * @access  Private
 */
router.delete(
  '/:paymentMethodId',
  // authenticate,
  [
    param('paymentMethodId').notEmpty().withMessage('Payment method ID is required'),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { paymentMethodId } = req.params;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const result = await PaymentMethodService.detachPaymentMethod(
      userId,
      paymentMethodId
    );

    res.json({
      success: true,
      data: result,
    });
  })
);

/**
 * @route   POST /api/payment-methods/:paymentMethodId/set-default
 * @desc    Set a payment method as default
 * @access  Private
 */
router.post(
  '/:paymentMethodId/set-default',
  // authenticate,
  [
    param('paymentMethodId').notEmpty().withMessage('Payment method ID is required'),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { paymentMethodId } = req.params;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const result = await PaymentMethodService.setDefaultPaymentMethod(
      userId,
      paymentMethodId
    );

    res.json({
      success: true,
      data: result,
    });
  })
);

/**
 * @route   GET /api/payment-methods
 * @desc    Get all payment methods for user
 * @access  Private
 */
router.get(
  '/',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const paymentMethods = await PaymentMethodService.getPaymentMethods(userId);

    res.json({
      success: true,
      data: paymentMethods,
    });
  })
);

/**
 * @route   GET /api/payment-methods/default
 * @desc    Get default payment method
 * @access  Private
 */
router.get(
  '/default',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const paymentMethod = await PaymentMethodService.getDefaultPaymentMethod(userId);

    res.json({
      success: true,
      data: paymentMethod,
    });
  })
);

/**
 * @route   POST /api/payment-methods/sync
 * @desc    Sync payment methods from Stripe
 * @access  Private
 */
router.post(
  '/sync',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const paymentMethods = await PaymentMethodService.syncPaymentMethods(userId);

    res.json({
      success: true,
      data: paymentMethods,
    });
  })
);

module.exports = router;
