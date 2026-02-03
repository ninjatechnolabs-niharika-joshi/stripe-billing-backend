const logger = require('./logger');

/**
 * Custom error class for application errors
 */
class AppError extends Error {
  constructor(message, statusCode = 500, isOperational = true) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = isOperational;
    this.status = `${statusCode}`.startsWith('4') ? 'fail' : 'error';
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Handle Stripe errors and convert to user-friendly messages
 * @param {Error} error - Stripe error object
 * @returns {Object} Formatted error response
 */
const handleStripeError = (error) => {
  logger.error('Stripe error:', {
    type: error.type,
    code: error.code,
    message: error.message,
    statusCode: error.statusCode,
  });

  // Map Stripe error codes to user-friendly messages
  const errorMessages = {
    card_declined: 'Your card was declined. Please try a different payment method.',
    insufficient_funds: 'Payment failed due to insufficient funds.',
    expired_card: 'Your card has expired. Please use a different card.',
    incorrect_cvc: 'The security code is incorrect. Please check and try again.',
    processing_error: 'An error occurred while processing your card. Please try again.',
    rate_limit: 'Too many requests. Please try again in a moment.',
    authentication_required: 'Additional authentication is required for this payment.',
    payment_intent_authentication_failure: 'Payment authentication failed. Please try again.',
  };

  const userMessage = errorMessages[error.code] || 'Payment processing failed. Please try again.';

  return {
    statusCode: error.statusCode || 500,
    message: userMessage,
    code: error.code,
  };
};

/**
 * Global error handling middleware
 * @param {Error} err - Error object
 * @param {Object} req - Express request
 * @param {Object} res - Express response
 * @param {Function} next - Express next function
 */
const errorHandler = (err, req, res, next) => {
  let error = { ...err };
  error.message = err.message;

  // Log error
  logger.error('Error handler:', {
    message: err.message,
    stack: err.stack,
    url: req.url,
    method: req.method,
  });

  // Handle Stripe errors
  if (err.type && err.type.includes('Stripe')) {
    const stripeError = handleStripeError(err);
    return res.status(stripeError.statusCode).json({
      success: false,
      error: stripeError.message,
      code: stripeError.code,
    });
  }

  // Handle custom AppError
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      success: false,
      error: err.message,
    });
  }

  // Handle database errors
  if (err.code && err.code.startsWith('23')) { // PostgreSQL constraint violations
    return res.status(400).json({
      success: false,
      error: 'Database operation failed. Please check your input.',
    });
  }

  // Handle validation errors
  if (err.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      error: err.message,
    });
  }

  // Default error response
  const statusCode = err.statusCode || 500;
  const message = process.env.NODE_ENV === 'production'
    ? 'Something went wrong. Please try again later.'
    : err.message;

  res.status(statusCode).json({
    success: false,
    error: message,
    ...(process.env.NODE_ENV !== 'production' && { stack: err.stack }),
  });
};

/**
 * Async handler wrapper to catch errors in async route handlers
 * @param {Function} fn - Async function to wrap
 * @returns {Function} Wrapped function
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/**
 * Handle 404 errors
 */
const notFound = (req, res, next) => {
  const error = new AppError(`Route ${req.originalUrl} not found`, 404);
  next(error);
};

module.exports = {
  AppError,
  errorHandler,
  asyncHandler,
  notFound,
  handleStripeError,
};
