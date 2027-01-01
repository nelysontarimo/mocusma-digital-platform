require('dotenv').config();
const { Pool } = require('pg');

if (!process.env.DATABASE_URL && process.env.NODE_ENV === 'production') {
  console.error('[FATAL CONFIG] DATABASE_URL is missing in Render Environment Variables!');
}

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: (process.env.DATABASE_URL && !/localhost|127\.0\.0\.1|\.railway\.internal/i.test(process.env.DATABASE_URL)) ? { rejectUnauthorized: false } : false,
      connectionTimeoutMillis: 6000,
      query_timeout: 8000,
      statement_timeout: 8000,
      idleTimeoutMillis: 20000,
      max: 30
    })
  : new Pool({
      user: process.env.DB_USER || 'postgres',
      host: process.env.DB_HOST || 'localhost',
      database: process.env.DB_NAME || 'mocusma_db',
      password: process.env.DB_PASSWORD || '',
      port: Number(process.env.DB_PORT) || 5432,
      connectionTimeoutMillis: 5000,
      query_timeout: 8000
    });

module.exports = pool;
