'use strict';
// Special orders: parts a customer ordered. Ordered -> Parts in (tell the customer) -> Picked up.
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const STATUSES = ['ordered', 'arrived', 'picked_up', 'cancelled'];
const NAMES = { ordered: 'Ordered', arrived: 'Parts in', picked_up: 'Picked up', cancelled: 'Cancelled' };
const HOW = { text: 'Texted', email: 'Emailed', call: 'Called', person: 'Told in person' };

module.exports = function orderRoutes({ Bad, wrap, str, log, dateOrNull }) {
  const r = express.Router();
  const tech = auth.requireRole('tech');
  const counter = auth.requireRole('counter');
  const cents = n => Math.round(Number(n || 0) * 100) / 100;

  const COLS = `o.*, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, c.contact_pref,
    (SELECT phone FROM customer_phones p WHERE p.customer_id = c.id ORDER BY position LIMIT 1) AS customer_phone,
    w.number AS wo_number, (CASE WHEN w.tag_prefix = '' THEN w.tag::text ELSE w.tag_prefix || '-' || w.tag::text END) AS wo_tag,
    st.name AS created_by_name`;
  const FROM = `FROM special_orders o JOIN customers c ON c.id = o.customer_id LEFT JOIN work_orders w ON w.id = o.wo_id
    LEFT JOIN staff st ON st.id = o.created_by`;
  const event = (id, staffId, text) => db.q('INSERT INTO special_order_events(order_id, staff_id, text) VALUES ($1,$2,$3)', [id, staffId, text]);

  async function load(id) {
    const o = await db.one(`SELECT ${COLS} ${FROM} WHERE o.id=$1`, [id]);
    if (!o) throw new Bad('Special order not found.', 404);
    o.events = await db.all(`SELECT e.*, s.name AS staff_name FROM special_order_events e LEFT JOIN staff s ON s.id = e.staff_id
      WHERE e.order_id=$1 ORDER BY e.created_at DESC, e.id DESC`, [id]);
    return o;
  }

  r.get('/orders', wrap(async (req, res) => {
    const which = req.query.which || 'open';
    let where = "o.status IN ('ordered','arrived')", params = [];
    if (which === 'closed') where = "o.status IN ('picked_up','cancelled') AND o.updated_at > now() - interval '90 days'";
    if (which === 'customer') {
      // The customer's file: every special order they ever had, newest first, with its full history
      const cid = Number(req.query.customer_id) || 0;
      return res.json(await db.all(`SELECT ${COLS}, sa.number AS sale_number,
          COALESCE((SELECT json_agg(json_build_object('text', e.text, 'at', e.created_at, 'by', s2.name) ORDER BY e.created_at, e.id)
            FROM special_order_events e LEFT JOIN staff s2 ON s2.id = e.staff_id WHERE e.order_id = o.id), '[]') AS history
        ${FROM} LEFT JOIN sales sa ON sa.id = o.sale_id WHERE o.customer_id = $1 ORDER BY o.created_at DESC, o.id DESC LIMIT 5000`, [cid]));
    }
    if (which === 'repair') { where = 'o.wo_id = $1'; params = [Number(req.query.wo_id) || 0]; }
    res.json(await db.all(`SELECT ${COLS} ${FROM} WHERE ${where}
      ORDER BY (o.status = 'arrived') DESC, COALESCE(o.arrived_at, o.created_at) ASC LIMIT 500`, params));
  }));

  r.get('/orders/:id', wrap(async (req, res) => res.json(await load(Number(req.params.id)))));

  function fields(b, cur = {}) {
    const g = (k, max) => (b[k] !== undefined ? str(b[k], max) : cur[k] ?? '');
    const f = {
      part_no: g('part_no', 60), description: g('description', 300), supplier: g('supplier', 100), notes: g('notes', 2000),
      qty: b.qty !== undefined ? Number(b.qty) : cur.qty ?? 1,
      price: b.price !== undefined ? cents(b.price) : cur.price ?? 0,
      expected_on: b.expected_on !== undefined ? dateOrNull(b.expected_on) : cur.expected_on ?? null
    };
    if (!f.description) throw new Bad('Type what part they ordered.');
    if (!(f.qty > 0)) throw new Bad('Quantity must be more than zero.');
    if (f.price < 0) throw new Bad('Price cannot be below zero.');
    return f;
  }

  r.post('/orders', tech, wrap(async (req, res) => {
    const b = req.body || {};
    const cid = Number(b.customer_id);
    if (!(await db.one('SELECT id FROM customers WHERE id=$1', [cid]))) throw new Bad('Pick the customer.');
    const woId = b.wo_id ? Number(b.wo_id) : null;
    if (woId && !(await db.one('SELECT id FROM work_orders WHERE id=$1 AND customer_id=$2', [woId, cid]))) throw new Bad('That repair is not this customer\'s.');
    const f = fields(b);
    const o = await db.one(`INSERT INTO special_orders(customer_id, wo_id, part_no, description, qty, price, supplier, expected_on, notes, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, number`,
      [cid, woId, f.part_no, f.description, f.qty, f.price, f.supplier, f.expected_on, f.notes, req.staff.id]);
    await event(o.id, req.staff.id, 'Ordered' + (f.supplier ? ` from ${f.supplier}` : ''));
    if (woId) await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [woId, req.staff.id, `Special order P-${o.number}: ${f.description}`]);
    res.json(o);
  }));

  r.patch('/orders/:id', tech, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const cur = await db.one('SELECT * FROM special_orders WHERE id=$1', [id]);
    if (!cur) throw new Bad('Special order not found.', 404);
    const b = req.body || {};
    const status = b.status ?? cur.status;
    if (!STATUSES.includes(status)) throw new Bad('Unknown status.');
    if (status === 'cancelled' && cur.status !== 'cancelled' && req.staff.role === 'tech') throw new Bad('Ask the counter to cancel a special order.', 403);
    const f = fields(b, cur);
    await db.q(`UPDATE special_orders SET part_no=$2, description=$3, qty=$4, price=$5, supplier=$6, expected_on=$7, notes=$8, status=$9,
        arrived_at = CASE WHEN $9 = 'arrived' THEN COALESCE(arrived_at, now()) WHEN $9 = 'ordered' THEN NULL ELSE arrived_at END,
        notified_at = CASE WHEN $9 = 'ordered' THEN NULL ELSE notified_at END,
        picked_up_at = CASE WHEN $9 = 'picked_up' THEN COALESCE(picked_up_at, now()) WHEN $9 IN ('ordered','arrived') THEN NULL ELSE picked_up_at END,
        updated_at=now() WHERE id=$1`,
      [id, f.part_no, f.description, f.qty, f.price, f.supplier, f.expected_on, f.notes, status]);
    // Changes to the part are kept in the history too
    const label = { description: 'Part', part_no: 'Part #', qty: 'Qty', price: 'Price', supplier: 'Supplier', expected_on: 'Expected', notes: 'Notes' };
    const show = (k, v) => (v === null || v === '' ? '(blank)' : k === 'price' ? '$' + Number(v).toFixed(2) : String(v));
    const changed = Object.keys(label).filter(k => String(cur[k] ?? '') !== String(f[k] ?? '') && !(k === 'qty' || k === 'price' ? Number(cur[k]) === Number(f[k]) : false));
    if (changed.length) await event(id, req.staff.id, 'Changed ' + changed.map(k => k === 'notes' ? 'notes' : `${label[k]}: ${show(k, cur[k])} → ${show(k, f[k])}`).join('; '));
    if (status !== cur.status) {
      await event(id, req.staff.id, NAMES[status]);
      if (cur.wo_id) await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [cur.wo_id, req.staff.id, `Special order P-${cur.number}: ${NAMES[status]}`]);
    }
    res.json(await load(id));
  }));

  // Someone let the customer know the parts are in
  r.post('/orders/:id/notified', tech, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const how = (req.body || {}).how;
    if (!HOW[how]) throw new Bad('How did you tell them?');
    const o = await db.one('UPDATE special_orders SET notified_at=now(), notified_how=$2, updated_at=now() WHERE id=$1 RETURNING id', [id, how]);
    if (!o) throw new Bad('Special order not found.', 404);
    await event(id, req.staff.id, `${HOW[how]} the customer that the parts are in`);
    res.json(await load(id));
  }));

  // Put the part on a sale. When the sale is paid, the order is marked picked up.
  r.post('/orders/:id/ringup', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const o = await db.one('SELECT * FROM special_orders WHERE id=$1', [id]);
    if (!o) throw new Bad('Special order not found.', 404);
    if (['picked_up', 'cancelled'].includes(o.status)) throw new Bad('This order is already closed.');
    if (o.sale_id) {
      const s = await db.one("SELECT id, number FROM sales WHERE id=$1 AND status='open'", [o.sale_id]);
      if (s) return res.json(s);
    }
    const rate = Number((await db.one("SELECT value FROM settings WHERE key='sales_tax_rate'"))?.value ?? 8.25);
    const s = await db.tx(async c => {
      const sale = (await c.query('INSERT INTO sales(customer_id, tax_rate, created_by) VALUES ($1,$2,$3) RETURNING id, number', [o.customer_id, rate, req.staff.id])).rows[0];
      await c.query(`INSERT INTO sale_lines(sale_id, kind, part_no, description, qty, list_price, price, taxable)
        VALUES ($1,'part',$2,$3,$4,$5,$5,true)`, [sale.id, o.part_no, `${o.description} (special order P-${o.number})`, o.qty, o.price]);
      const lines = (await c.query('SELECT qty, price FROM sale_lines WHERE sale_id=$1', [sale.id])).rows;
      const sub = cents(lines.reduce((t, l) => t + cents(l.qty * l.price), 0));
      const tax = cents(sub * rate / 100);
      await c.query('UPDATE sales SET subtotal=$2, taxable_sub=$2, tax=$3, total=$4 WHERE id=$1', [sale.id, sub, tax, cents(sub + tax)]);
      await c.query('UPDATE special_orders SET sale_id=$2, updated_at=now() WHERE id=$1', [id, sale.id]);
      return sale;
    });
    await event(id, req.staff.id, `Rung up on sale S-${s.number}`);
    res.json(s);
  }));

  return r;
};
