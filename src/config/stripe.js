const Stripe = require('stripe');
const logger = require('../utils/logger');

if (!process.env.STRIPE_SECRET_KEY) {
  logger.error('STRIPE_SECRET_KEY is not set in environment variables');
  process.exit(1);
}

// Initialize Stripe with API key
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, {
  apiVersion: '2023-10-16', // Use latest stable version
  maxNetworkRetries: 3,
  timeout: 30000, // 30 seconds
});

// Stripe Price IDs from environment
const STRIPE_PRICES = {
  BASIC_MONTHLY: process.env.STRIPE_PRICE_BASIC_MONTHLY,
  BASIC_YEARLY: process.env.STRIPE_PRICE_BASIC_YEARLY,
  PRO_MONTHLY: process.env.STRIPE_PRICE_PRO_MONTHLY,
  PRO_YEARLY: process.env.STRIPE_PRICE_PRO_YEARLY,
  CREDITS_100: process.env.STRIPE_PRICE_CREDITS_100,
  CREDITS_500: process.env.STRIPE_PRICE_CREDITS_500,
  CREDITS_1000: process.env.STRIPE_PRICE_CREDITS_1000,
};

// Credit amounts
const CREDIT_AMOUNTS = {
  [STRIPE_PRICES.CREDITS_100]: parseInt(process.env.CREDITS_100_AMOUNT || '100'),
  [STRIPE_PRICES.CREDITS_500]: parseInt(process.env.CREDITS_500_AMOUNT || '500'),
  [STRIPE_PRICES.CREDITS_1000]: parseInt(process.env.CREDITS_1000_AMOUNT || '1000'),
};

// Plan metadata
const PLANS = {
  [STRIPE_PRICES.BASIC_MONTHLY]: {
    name: 'Basic Monthly',
    interval: 'month',
    tier: 'basic',
  },
  [STRIPE_PRICES.BASIC_YEARLY]: {
    name: 'Basic Yearly',
    interval: 'year',
    tier: 'basic',
  },
  [STRIPE_PRICES.PRO_MONTHLY]: {
    name: 'Pro Monthly',
    interval: 'month',
    tier: 'pro',
  },
  [STRIPE_PRICES.PRO_YEARLY]: {
    name: 'Pro Yearly',
    interval: 'year',
    tier: 'pro',
  },
};

/**
 * Validate that all required Stripe price IDs are configured
 */
const validateStripeConfig = () => {
  const missingPrices = [];
  
  Object.entries(STRIPE_PRICES).forEach(([key, value]) => {
    if (!value) {
      missingPrices.push(key);
    }
  });

  if (missingPrices.length > 0) {
    logger.error('Missing Stripe price IDs:', missingPrices);
    throw new Error(`Missing Stripe configuration: ${missingPrices.join(', ')}`);
  }

  logger.info('Stripe configuration validated successfully');
};

// Validate on startup
validateStripeConfig();

module.exports = {
  stripe,
  STRIPE_PRICES,
  CREDIT_AMOUNTS,
  PLANS,
};
