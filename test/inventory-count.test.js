'use strict';
// The yearly physical count, run through the real routes on a throwaway in-memory PostgreSQL.
// server/db.js is swapped out before anything loads it, so this never connects to a real database.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');

const pg = new PGlite({ parsers: { 1082: v => v, 1700: Number } });
const q = (text, params) => pg.query(text, params);
const all = async (text, params) => (await q(text, params)).rows;
const one = async (text, params) => (await all(text, params))[0] || null;
const dbPath = require.resolve('../server/db.js');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { q, one, all, tx: fn => pg.transaction(fn) } };

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const str = (v, max) => String(v ?? '').trim().slice(0, max);

let server, base, staffId, partNo = 0;
test.before(async () => {
  await pg.exec(fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8'));
  staffId = (await one("INSERT INTO staff(name, role, pin_hash) VALUES ('Test Manager', 'manager', 'x') RETURNING id")).id;
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.staff = { id: staffId, role: 'manager' }; next(); });
  app.use(require('../server/inventory')({ Bad, wrap, str, log: async () => {} }));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message }));
  await new Promise(ok => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { if (server) await new Promise(ok => server.close(ok)); await pg.close(); });

async function post(path, body = {}) {
  const res = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  assert.equal(res.status, 200, out.error);
  return out;
}
// Start a count with one made-up part in stock
async function startCount(onHand) {
  await q("UPDATE inv_counts SET status='cancelled' WHERE status='open'");   // left open if an earlier test failed
  const item = (await one("INSERT INTO items(part_no, description, on_hand) VALUES ($1, 'Made-up part', $2) RETURNING id", [`TEST-${++partNo}`, onHand])).id;
  const count = (await post('/inv-counts', { name: 'Test count' })).id;
  return {
    count: async (qty, mode) => (await post(`/inv-counts/${count}/count`, { item_id: item, qty, mode })).lines[0],
    stockChange: n => q('UPDATE items SET on_hand = on_hand + $2 WHERE id=$1', [item, n]),   // a sale (-) or a received order (+)
    finish: async () => {
      await post(`/inv-counts/${count}/post`);
      return { onHand: (await one('SELECT on_hand FROM items WHERE id=$1', [item])).on_hand, adjustments: await all('SELECT from_qty, to_qty FROM inv_adjustments WHERE item_id=$1', [item]) };
    }
  };
}

test('recount after a sale: the sale is not taken off twice', async () => {
  const c = await startCount(10);
  await c.count(10, 'set');
  await c.stockChange(-2);
  assert.equal((await c.count(8, 'set')).will_be, 8);
  assert.deepEqual(await c.finish(), { onHand: 8, adjustments: [] });
});
test('recount after an order comes in: the order is not added twice', async () => {
  const c = await startCount(5);
  await c.count(5, 'set');
  await c.stockChange(3);
  assert.equal((await c.count(8, 'set')).will_be, 8);
  assert.deepEqual(await c.finish(), { onHand: 8, adjustments: [] });
});
test('a sale after the recount is still allowed for', async () => {
  const c = await startCount(10);
  await c.count(10, 'set');
  await c.stockChange(-2);
  await c.count(7, 'set');
  await c.stockChange(-1);
  assert.deepEqual(await c.finish(), { onHand: 6, adjustments: [{ from_qty: 7, to_qty: 6 }] });
});
test('adding a second shelf keeps allowing for a sale from the first shelf', async () => {
  const c = await startCount(10);
  await c.count(6, 'set');
  await c.stockChange(-2);
  assert.equal((await c.count(4, 'add')).counted, 10);
  assert.deepEqual(await c.finish(), { onHand: 8, adjustments: [] });
});
