'use strict';
// Parts put into used equipment: out of stock when added, back when removed, left alone when the part number is unclear.
// Runs the real routes on a throwaway in-memory PostgreSQL; server/db.js is swapped out first.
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

const schema = fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8');
let server, base, n = 0;
test.before(async () => {
  await pg.exec(schema);
  const staffId = (await one("INSERT INTO staff(name, role, pin_hash) VALUES ('Test Owner', 'owner', 'x') RETURNING id")).id;
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.staff = { id: staffId, role: 'owner' }; next(); });
  app.use(require('../server/api'));
  await new Promise(ok => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { if (server) await new Promise(ok => server.close(ok)); await pg.close(); });

async function send(method, path, body, want = 200) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const out = await res.json();
  assert.equal(res.status, want, JSON.stringify(out));
  return out;
}
const newItem = async (onHand = 10, pn = `U-200-${++n}`) =>
  one("INSERT INTO items(part_no, barcode, brand, description, cost, on_hand) VALUES ($1, $2, 'Toro', 'Blade', 12.5, $3) RETURNING *", [pn, `88000${++n}`, onHand]);
const newUsed = () => send('POST', '/used', { brand: 'Toro', model: 'Made-up 50', acquired_cost: 500 });
const add = (u, body, want) => send('POST', `/used/${u.id}/costs`, { kind: 'part', qty: 1, ...body }, want);
const onHand = async it => (await one('SELECT on_hand FROM items WHERE id=$1', [it.id])).on_hand;
const moves = it => all('SELECT from_qty, to_qty, reason, note FROM inv_adjustments WHERE item_id=$1 ORDER BY id', [it.id]);

test('a part comes out of stock when added and goes back when removed', async () => {
  const it = await newItem(), u = await newUsed();
  const x = await add(u, { part_no: it.part_no.toLowerCase().replaceAll('-', ''), qty: 3 });
  assert.deepEqual([x.part_no, x.description, x.cost, x.item_id, x.stock_out], [it.part_no, 'Blade', 12.5, it.id, 3]);
  assert.equal(await onHand(it), 7);
  await send('DELETE', `/used-costs/${x.id}`);
  await send('DELETE', `/used-costs/${x.id}`);
  assert.equal(await onHand(it), 10);
  assert.deepEqual(await moves(it), [
    { from_qty: 10, to_qty: 7, reason: 'used_unit', note: `Used machine U-${u.number}` },
    { from_qty: 7, to_qty: 10, reason: 'used_unit', note: `Taken off used machine U-${u.number}` }]);
});
test('a scanned barcode works, upgrades count too, and a typed cost is kept', async () => {
  const it = await newItem();
  const x = await add(await newUsed(), { kind: 'upgrade', part_no: it.barcode, cost: '9', description: 'Mulching blade' });
  assert.deepEqual([x.part_no, x.cost, x.description], [it.part_no, 9, 'Mulching blade']);
  assert.equal(await onHand(it), 9);
});
test('stock can go below zero, the same as a repair', async () => {
  const it = await newItem(1);
  await add(await newUsed(), { part_no: it.part_no, qty: 2 });
  assert.equal(await onHand(it), -1);
});
test('an unknown part number is saved without touching stock, and needs a cost', async () => {
  const u = await newUsed();
  assert.match((await add(u, { part_no: 'NOPE-1', description: 'Odd bolt' }, 400)).error, /doesn't match one part/);
  const x = await add(u, { part_no: 'NOPE-1', description: 'Odd bolt', cost: '2' });
  assert.deepEqual([x.item_id, x.stock_out], [null, 0]);
});
test('a part number that could be two parts is left unlinked', async () => {
  const a = await newItem(10, 'AB-12-3'), b = await newItem(10, 'AB-1-23'), u = await newUsed();
  await add(u, { part_no: 'AB123' }, 400);
  const x = await add(u, { part_no: 'AB123', description: 'Blade', cost: '5' });
  assert.equal(x.item_id, null);
  await send('DELETE', `/used-costs/${x.id}`);
  assert.deepEqual([await onHand(a), await onHand(b)], [10, 10]);
  // Tapping one of them in the list says which it is
  assert.equal((await add(u, { part_no: 'AB123', item_id: String(b.id) })).item_id, b.id);
  assert.deepEqual([await onHand(a), await onHand(b)], [10, 9]);
});
test('labor never touches stock', async () => {
  const it = await newItem();
  await add(await newUsed(), { kind: 'labor', part_no: it.part_no, qty: 2 });
  assert.equal(await onHand(it), 10);
});
test('a below-zero quantity of a stocked part is refused', async () => {
  const it = await newItem();
  await add(await newUsed(), { part_no: it.part_no, qty: -2 }, 400);
  assert.equal(await onHand(it), 10);
});
test('a part listed before this change does not add to stock when removed, even after a restart', async () => {
  const it = await newItem(), u = await newUsed();
  const x = await one("INSERT INTO used_costs(used_id, part_no, description, qty, cost) VALUES ($1, $2, 'Blade', 2, 5) RETURNING id", [u.id, it.part_no]);
  await pg.exec(schema);
  assert.equal(await onHand(it), 10);
  await send('DELETE', `/used-costs/${x.id}`);
  assert.equal(await onHand(it), 10);
});
test('selling the machine does not take the parts out again', async () => {
  const it = await newItem(), u = await newUsed();
  await add(u, { part_no: it.part_no, qty: 2 });
  await send('PATCH', `/used/${u.id}`, { asking_price: 900 });
  const s = await send('POST', `/used/${u.id}/sell`);
  const { total } = await one('SELECT total FROM sales WHERE id=$1', [s.id]);
  await send('POST', `/sales/${s.id}/payments`, { method: 'cash', amount: total });
  assert.equal((await one('SELECT status FROM used_units WHERE id=$1', [u.id])).status, 'sold');
  assert.equal(await onHand(it), 8);
});
