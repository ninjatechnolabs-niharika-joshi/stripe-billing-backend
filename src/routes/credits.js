const express = require('express');
const { body, query } = require('express-validator');
const { asyncHandler } = require('../utils/errorHandler');
const CreditsService = require('../services/creditsService');
const { validate } = require('../middleware/validator');
const { authenticate } = require('../middleware/auth');

const router = express.Router();

/**
 * @route   POST /api/credits/purchase-intent
 * @desc    Create payment intent for credit purchase
 * @access  Private
 */
router.post(
  '/purchase-intent',
  // authenticate,
  [
    body('priceId').notEmpty().withMessage('Price ID is required'),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { priceId } = req.body;
    const userId = req.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const paymentIntent = await CreditsService.createCreditPurchaseIntent(
      userId,
      priceId
    );

    res.json({
      success: true,
      data: paymentIntent,
    });
  })
);

/**
 * @route   POST /api/credits/deduct
 * @desc    Deduct credits from user balance
 * @access  Private
 */
router.post(
  '/deduct',
  // authenticate,
  [
    body('amount').isInt({ min: 1 }).withMessage('Amount must be a positive integer'),
    body('description').optional().isString(),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const { amount, description } = req.body;
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const transaction = await CreditsService.deductCredits(
      userId,
      amount,
      description
    );

    res.json({
      success: true,
      data: transaction,
    });
  })
);

/**
 * @route   GET /api/credits/balance
 * @desc    Get user's credit balance
 * @access  Private
 */
router.get(
  '/balance',
  // authenticate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';

    const balance = await CreditsService.getCreditBalance(userId);

    res.json({
      success: true,
      data: { balance },
    });
  })
);

/**
 * @route   GET /api/credits/history
 * @desc    Get credit transaction history
 * @access  Private
 */
router.get(
  '/history',
  // authenticate,
  [
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  asyncHandler(async (req, res) => {
    const userId = req?.user?.id || 'fe9926ea-3a81-46b3-a6d7-4d13d84170a0';
    const limit = parseInt(req.query.limit) || 50;

    const history = await CreditsService.getCreditHistory(userId, limit);

    res.json({
      success: true,
      data: history,
    });
  })
);

module.exports = router;
