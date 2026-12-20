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

// The practice copy (SANDBOX=1) keeps its tables in their own schema, "practice",
// inside the same database. Its connections can only see that schema, so
// practice data and real shop data never mix.
const SANDBOX = process.env.SANDBOX === '1';
const SCHEMA = SANDBOX ? 'practice' : 'public';
const pool = new Pool({ connectionString: url, ssl, max: SANDBOX ? 4 : 10, options: `-c search_path=${SCHEMA}` });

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
  if (SANDBOX) await pool.query('CREATE SCHEMA IF NOT EXISTS practice');
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);
  const defaults = require('./defaults');
  for (const [key, value] of Object.entries(defaults.settings)) {
    await pool.query('INSERT INTO settings(key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, JSON.stringify(value)]);
  }
}

// Practice copy only: wipe everything and start again with the sample data.
async function resetPractice() {
  if (!SANDBOX || SCHEMA !== 'practice') throw new Error('Reset only works on the practice copy.');
  await pool.query('DROP SCHEMA IF EXISTS practice CASCADE');
  await migrate();
  await require('./practice-seed').seed();
}

module.exports = { pool, q, one, all, tx, migrate, resetPractice, SANDBOX, SCHEMA };
