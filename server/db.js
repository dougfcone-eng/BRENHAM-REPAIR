'use strict';
const fs = require('fs');
const path = require('path');
const { Pool, types } = require('pg');

// Return DATE columns as 'YYYY-MM-DD' strings, not JS Dates (avoids time zone shifts)
types.setTypeParser(1082, v => v);
// Return NUMERIC as JS numbers (money and hours here are small)
types.setTypeParser(1700, v => (v === null ? null : Number(v)));

const url = process.env.DATABASE_URL || 'postgres://localhost/brenham_repair';
// Render's internal connection string doesn't use SSL; external ones need it.
const ssl = /sslmode=require/.test(url) || process.env.PGSSL === '1' ? { rejectUnauthorized: false } : false;

const pool = new Pool({ connectionString: url, ssl, max: 10 });

const q = (text, params) => pool.query(text, params);
const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;
const all = async (text, params) => (await pool.query(text, params)).rows;

async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  const defaults = require('./defaults');
  for (const [key, value] of Object.entries(defaults.settings)) {
    await pool.query('INSERT INTO settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, JSON.stringify(value)]);
  }
}

module.exports = { pool, q, one, all, tx, migrate };
