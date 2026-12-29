'use strict';
// Parts on a repair: filled in from inventory, and out of stock when the repair is paid or picked up.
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

let server, base, custId, n = 0;
test.before(async () => {
  await pg.exec(fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8'));
  const staffId = (await one("INSERT INTO staff(name, role, pin_hash) VALUES ('Test Owner', 'owner', 'x') RETURNING id")).id;
  custId = (await one("INSERT INTO customers(name) VALUES ('Made-up Customer') RETURNING id")).id;
  const app = express();
  app.use(express.json(), (req, _res, next) => { req.staff = { id: staffId, role: 'owner' }; next(); });
  app.use(require('../server/api'));
  await new Promise(ok => { server = app.listen(0, '127.0.0.1', ok); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { if (server) await new Promise(ok => server.close(ok)); await pg.close(); });

async function send(method, path, body, want = 200) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  const out = await res.json();
  assert.equal(res.status, want, JSON.stringify(out));
  return out;
}
const newItem = async (onHand = 10) => {
  const pn = `T-100-${++n}`;
  return one("INSERT INTO items(part_no, barcode, brand, description, list_price, on_hand) VALUES ($1, $2, 'Toro', 'Deck belt', 42.5, $3) RETURNING *", [pn, `99000${n}`, onHand]);
};
const newRepair = async () => (await one("INSERT INTO work_orders(number, tag, customer_id, unit_text, problem) VALUES ($1, $1, $2, 'Mower', 'Belt') RETURNING id", [1000 + ++n, custId])).id;
const onHand = async it => (await one('SELECT on_hand FROM items WHERE id=$1', [it.id])).on_hand;
const addPart = (wo, body) => send('POST', `/work-orders/${wo}/lines`, { kind: 'part', qty: 1, ...body });
const pay = async wo => {
  const s = await send('POST', `/work-orders/${wo}/checkout`);
  const { total } = await one('SELECT total FROM sales WHERE id=$1', [s.id]);
  await send('POST', `/sales/${s.id}/payments`, { method: 'cash', amount: total });
  return s.id;
};

test('a part number alone fills in the description and list price', async () => {
  const it = await newItem();
  const l = await addPart(await newRepair(), { part_no: it.part_no.toLowerCase().replaceAll('-', ''), description: '', price: '' });
  assert.deepEqual([l.part_no, l.description, l.price, l.item_id], [it.part_no, 'Toro Deck belt', 42.5, it.id]);
});
test('a scanned barcode is saved as the part number, and typed words and price are kept', async () => {
  const it = await newItem();
  const l = await addPart(await newRepair(), { part_no: it.barcode, description: 'Belt, long', price: '0' });
  assert.deepEqual([l.part_no, l.description, l.price], [it.part_no, 'Belt, long', 0]);
});
test('an unknown part number needs a description', async () => {
  const wo = await newRepair();
  assert.match((await send('POST', `/work-orders/${wo}/lines`, { kind: 'part', part_no: 'NOPE-1' }, 400)).error, /isn't in inventory/);
  assert.equal((await addPart(wo, { part_no: 'NOPE-1', description: 'Odd bolt', price: '2' })).item_id, null);
});
test('paid parts come out of stock at checkout, and a void puts them back', async () => {
  const it = await newItem(), wo = await newRepair();
  await addPart(wo, { part_no: it.part_no, qty: 2 });
  assert.equal(await onHand(it), 10);
  const sale = await pay(wo);
  assert.equal(await onHand(it), 8);
  await send('POST', `/sales/${sale}/void`, { reason: 'Test' });
  assert.equal(await onHand(it), 10);
});
test('a part typed before this change is matched at checkout', async () => {
  const it = await newItem(), wo = await newRepair();
  await q("INSERT INTO wo_lines(wo_id, part_no, description, qty, price) VALUES ($1, $2, 'Belt', 1, 40)", [wo, it.part_no]);
  await pay(wo);
  assert.equal(await onHand(it), 9);
});
test('warranty parts come out once at pickup, and go back when reopened or removed', async () => {
  const it = await newItem(), wo = await newRepair();
  const l = await addPart(wo, { part_no: it.part_no, qty: 3, warranty: true });
  await send('PATCH', `/work-orders/${wo}`, { status: 'picked_up' });
  assert.equal(await onHand(it), 7);
  await send('PATCH', `/work-orders/${wo}`, { status: 'picked_up' });
  assert.equal(await onHand(it), 7);
  await send('PATCH', `/work-orders/${wo}`, { status: 'ready' });
  assert.equal(await onHand(it), 10);
  await send('PATCH', `/work-orders/${wo}`, { status: 'picked_up' });
  await send('DELETE', `/lines/${l.id}`);
  assert.equal(await onHand(it), 10);
  assert.equal((await all("SELECT 1 FROM inv_adjustments WHERE item_id=$1 AND reason='warranty_repair'", [it.id])).length, 4);
});
test('a repair with paid and warranty parts takes each out once', async () => {
  const it = await newItem(), wo = await newRepair();
  await addPart(wo, { part_no: it.part_no, qty: 1 });
  await addPart(wo, { part_no: it.part_no, qty: 2, warranty: true });
  await pay(wo);
  assert.equal(await onHand(it), 7);
});
