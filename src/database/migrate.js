require('dotenv').config();
const { pool } = require('../config/database');
const logger = require('../utils/logger');

/**
 * Database Migration Script
 * Creates all necessary tables for the billing system
 */

const migrations = [
  {
    name: 'create_users_table',
    query: `
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        email VARCHAR(255) UNIQUE NOT NULL,
        stripe_customer_id VARCHAR(255) UNIQUE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
      CREATE INDEX IF NOT EXISTS idx_users_stripe_customer_id ON users(stripe_customer_id);
    `,
  },
  {
    name: 'create_subscriptions_table',
    query: `
      CREATE TABLE IF NOT EXISTS subscriptions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        stripe_subscription_id VARCHAR(255) UNIQUE NOT NULL,
        stripe_price_id VARCHAR(255) NOT NULL,
        status VARCHAR(50) NOT NULL,
        plan_name VARCHAR(100) NOT NULL,
        current_period_start TIMESTAMP,
        current_period_end TIMESTAMP,
        cancel_at_period_end BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_subscriptions_user_id ON subscriptions(user_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe_id ON subscriptions(stripe_subscription_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);
    `,
  },
  {
    name: 'create_credits_table',
    query: `
      CREATE TABLE IF NOT EXISTS credits (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE UNIQUE,
        balance INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT NOW(),
        updated_at TIMESTAMP DEFAULT NOW(),
        CONSTRAINT positive_balance CHECK (balance >= 0)
      );
      
      CREATE INDEX IF NOT EXISTS idx_credits_user_id ON credits(user_id);
    `,
  },
  {
    name: 'create_credit_transactions_table',
    query: `
      CREATE TABLE IF NOT EXISTS credit_transactions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        transaction_type VARCHAR(50) NOT NULL,
        stripe_payment_intent_id VARCHAR(255),
        description TEXT,
        created_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_credit_transactions_user_id ON credit_transactions(user_id);
      CREATE INDEX IF NOT EXISTS idx_credit_transactions_payment_intent ON credit_transactions(stripe_payment_intent_id);
      CREATE INDEX IF NOT EXISTS idx_credit_transactions_created_at ON credit_transactions(created_at DESC);
    `,
  },
  {
    name: 'create_payment_methods_table',
    query: `
      CREATE TABLE IF NOT EXISTS payment_methods (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        stripe_payment_method_id VARCHAR(255) UNIQUE NOT NULL,
        type VARCHAR(50) NOT NULL,
        card_brand VARCHAR(50),
        card_last4 VARCHAR(4),
        card_exp_month INTEGER,
        card_exp_year INTEGER,
        is_default BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_payment_methods_user_id ON payment_methods(user_id);
      CREATE INDEX IF NOT EXISTS idx_payment_methods_stripe_id ON payment_methods(stripe_payment_method_id);
      CREATE INDEX IF NOT EXISTS idx_payment_methods_is_default ON payment_methods(user_id, is_default);
    `,
  },
  {
    name: 'create_webhook_events_table',
    query: `
      CREATE TABLE IF NOT EXISTS webhook_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        stripe_event_id VARCHAR(255) UNIQUE NOT NULL,
        event_type VARCHAR(100) NOT NULL,
        processed BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMP DEFAULT NOW()
      );
      
      CREATE INDEX IF NOT EXISTS idx_webhook_events_stripe_id ON webhook_events(stripe_event_id);
      CREATE INDEX IF NOT EXISTS idx_webhook_events_processed ON webhook_events(processed);
      CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON webhook_events(created_at DESC);
    `,
  },
];

/**
 * Run all migrations
 */
async function runMigrations() {
  const client = await pool.connect();
  
  try {
    logger.info('Starting database migrations...');

    for (const migration of migrations) {
      try {
        logger.info(`Running migration: ${migration.name}`);
        await client.query(migration.query);
        logger.info(`✓ Migration completed: ${migration.name}`);
      } catch (error) {
        logger.error(`✗ Migration failed: ${migration.name}`, error);
        throw error;
      }
    }

    logger.info('All migrations completed successfully!');
  } catch (error) {
    logger.error('Migration error:', error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

/**
 * Rollback all tables (use with caution!)
 */
async function rollbackMigrations() {
  const client = await pool.connect();
  
  try {
    logger.warn('Rolling back all migrations...');

    const tables = [
      'webhook_events',
      'payment_methods',
      'credit_transactions',
      'credits',
      'subscriptions',
      'users',
    ];

    for (const table of tables) {
      try {
        await client.query(`DROP TABLE IF EXISTS ${table} CASCADE`);
        logger.info(`✓ Dropped table: ${table}`);
      } catch (error) {
        logger.error(`✗ Failed to drop table: ${table}`, error);
      }
    }

    logger.info('Rollback completed');
  } catch (error) {
    logger.error('Rollback error:', error);
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

// Run migrations based on command line argument
const command = process.argv[2];

if (command === 'up') {
  runMigrations()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
} else if (command === 'down') {
  rollbackMigrations()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
} else {
  logger.info('Usage: node migrate.js [up|down]');
  logger.info('  up   - Run migrations');
  logger.info('  down - Rollback migrations');
  process.exit(0);
}
