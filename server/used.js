'use strict';
// Used equipment: trade-ins and used units. Tracks what was paid plus every part and hour of labor
// put into it, and looks up what the same model has sold for.
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const { findPart, moveOut } = require('./repair-stock');

const cents = n => Math.round(Number(n || 0) * 100) / 100;
const STATUSES = ['prep', 'for_sale', 'sold', 'scrapped'];
const HOW = ['trade-in', 'bought', 'other'];
const KINDS = ['part', 'labor', 'upgrade', 'other'];
const modelKey = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const UNIT_COLS = `u.*, c.name AS customer_name,
  COALESCE((SELECT sum(cents) FROM (SELECT round(qty * cost, 2) AS cents FROM used_costs x WHERE x.used_id = u.id) y), 0) AS put_in,
  COALESCE((SELECT sum(qty) FROM used_costs x WHERE x.used_id = u.id AND x.kind = 'labor'), 0) AS labor_hours,
  sa.number AS sale_number`;
const UNIT_FROM = 'FROM used_units u LEFT JOIN customers c ON c.id = u.customer_id LEFT JOIN sales sa ON sa.id = u.sale_id';
const withTotals = u => {
  if (!u) return u;
  u.put_in = Number(u.put_in); u.in_it = cents(Number(u.acquired_cost) + u.put_in);
  u.margin = u.status === 'sold' && u.sold_price != null ? cents(u.sold_price - u.in_it) : u.asking_price != null ? cents(u.asking_price - u.in_it) : null;
  return u;
};

module.exports = function usedRoutes({ Bad, wrap, str, log, dateOrNull }) {
  const r = express.Router();
  const counter = auth.requireRole('counter');
  const num = v => (v === '' || v == null ? null : cents(v));

  r.get('/used', counter, wrap(async (req, res) => {
    const which = req.query.which === 'sold' ? "u.status IN ('sold','scrapped')" : "u.status IN ('prep','for_sale')";
    res.json((await db.all(`SELECT ${UNIT_COLS} ${UNIT_FROM} WHERE ${which} ORDER BY u.updated_at DESC LIMIT 500`)).map(withTotals));
  }));

  r.get('/used/:id', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const u = withTotals(await db.one(`SELECT ${UNIT_COLS} ${UNIT_FROM} WHERE u.id=$1`, [id]));
    if (!u) throw new Bad('Used unit not found.', 404);
    // Who owned it: where it came from, and who bought it
    u.sold_to = u.sale_id ? await db.one(`SELECT c.id, c.name, s.number, s.paid_at, s.status FROM sales s LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id=$1`, [u.sale_id]) : null;
    u.owners = u.serial ? await db.all(`SELECT un.id, un.customer_id, c.name, un.purchased_on, un.source FROM units un JOIN customers c ON c.id = un.customer_id
      WHERE regexp_replace(lower(un.serial), '[\s-]', '', 'g') = regexp_replace(lower($1), '[\s-]', '', 'g') ORDER BY un.id`, [u.serial]) : [];
    u.costs = await db.all('SELECT x.*, s.name AS staff_name FROM used_costs x LEFT JOIN staff s ON s.id = x.staff_id WHERE x.used_id=$1 ORDER BY x.id', [id]);
    // Resale lookup: what this model sold for before (used), and what it sells for new
    const key = modelKey(u.model);
    u.comps = key.length < 3 ? [] : (await db.all(`SELECT ${UNIT_COLS} ${UNIT_FROM} WHERE u.status='sold' AND u.id<>$1 AND u.sold_price IS NOT NULL
        AND regexp_replace(upper(u.model), '[^A-Z0-9]', '', 'g') LIKE '%' || $2 || '%' ORDER BY u.sold_on DESC NULLS LAST LIMIT 20`, [id, key])).map(withTotals);
    u.new_sales = key.length < 3 ? [] : await db.all(`SELECT l.description, l.price, s.number, s.paid_at FROM sale_lines l JOIN sales s ON s.id = l.sale_id
        WHERE s.status='paid' AND l.kind='equipment' AND regexp_replace(upper(l.description), '[^A-Z0-9]', '', 'g') LIKE '%' || $1 || '%'
          AND NOT EXISTS (SELECT 1 FROM used_units x WHERE x.sale_id = s.id) ORDER BY s.paid_at DESC LIMIT 10`, [key]);
    u.old_sales = key.length < 3 ? [] : await db.all(`SELECT doc_no, doc_date, description, line_total FROM old_history
        WHERE doc_type='invoice' AND line_total >= 150 AND regexp_replace(upper(description || ' ' || unit_text), '[^A-Z0-9]', '', 'g') LIKE '%' || $1 || '%'
        ORDER BY doc_date DESC NULLS LAST LIMIT 15`, [key]);
    res.json(u);
  }));

  const fields = (b, cur = {}) => {
    const g = (k, n) => (b[k] !== undefined ? str(b[k], n) : cur[k] ?? '');
    const f = {
      brand: g('brand', 40), model: g('model', 120), serial: g('serial', 60).toUpperCase(), year: g('year', 6), hours: g('hours', 12), deck: g('deck', 6),
      acquired_how: b.acquired_how !== undefined ? b.acquired_how : cur.acquired_how || 'trade-in',
      customer_id: b.customer_id !== undefined ? (Number(b.customer_id) || null) : cur.customer_id ?? null,
      acquired_on: b.acquired_on !== undefined ? dateOrNull(b.acquired_on) : cur.acquired_on ?? null,
      acquired_cost: b.acquired_cost !== undefined ? cents(b.acquired_cost) : cur.acquired_cost ?? 0,
      asking_price: b.asking_price !== undefined ? num(b.asking_price) : cur.asking_price ?? null,
      status: b.status !== undefined ? b.status : cur.status || 'prep',
      notes: g('notes', 2000),
      battery: ['', 'yes', 'no', 'na'].includes(b.battery) ? b.battery : cur.battery || '',
      charger: ['', 'yes', 'no', 'na'].includes(b.charger) ? b.charger : cur.charger || '',
      battery_serials: g('battery_serials', 300)
    };
    if (!f.model) throw new Bad('Type the model, like Toro TimeCutter 50.');
    if (!HOW.includes(f.acquired_how)) throw new Bad('Pick how you got it.');
    if (!STATUSES.includes(f.status)) throw new Bad('Unknown status.');
    if (f.acquired_cost < 0 || (f.asking_price ?? 0) < 0) throw new Bad('Amounts cannot be below zero.');
    return f;
  };
  const COLS = ['brand', 'model', 'serial', 'year', 'hours', 'deck', 'acquired_how', 'customer_id', 'acquired_on', 'acquired_cost', 'asking_price', 'status', 'notes', 'battery', 'charger', 'battery_serials'];

  r.post('/used', counter, wrap(async (req, res) => {
    const f = fields(req.body || {});
    if (!f.acquired_on) f.acquired_on = new Date().toISOString().slice(0, 10);
    const u = await db.one(`INSERT INTO used_units(${COLS}, created_by) VALUES (${COLS.map((_, i) => '$' + (i + 1))}, $${COLS.length + 1}) RETURNING id, number`, [...COLS.map(k => f[k]), req.staff.id]);
    await log(req.staff.id, 'used_add', `U-${u.number} ${f.brand} ${f.model} ${f.serial} cost ${f.acquired_cost}`);
    res.json(u);
  }));

  r.patch('/used/:id', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const cur = await db.one('SELECT * FROM used_units WHERE id=$1', [id]);
    if (!cur) throw new Bad('Used unit not found.', 404);
    const f = fields(req.body || {}, cur);
    if (f.status === 'sold' && cur.status !== 'sold') throw new Bad('Ring it up to sell it: tap Sell it.');
    await db.q(`UPDATE used_units SET ${COLS.map((k, i) => `${k}=$${i + 2}`)}, updated_at=now() WHERE id=$1`, [id, ...COLS.map(k => f[k])]);
    if (Number(cur.acquired_cost) !== f.acquired_cost || Number(cur.asking_price) !== Number(f.asking_price)) {
      await log(req.staff.id, 'used_price', `U-${cur.number}: cost ${cur.acquired_cost} → ${f.acquired_cost}, asking ${cur.asking_price} → ${f.asking_price}`);
    }
    res.json({ ok: true });
  }));

  // Labor, parts and upgrades put into it
  r.post('/used/:id/costs', counter, wrap(async (req, res) => {
    const id = Number(req.params.id), b = req.body || {};
    const u = await db.one('SELECT number, status FROM used_units WHERE id=$1', [id]);
    if (!u) throw new Bad('Used unit not found.', 404);
    const kind = KINDS.includes(b.kind) ? b.kind : 'part';
    const qty = cents(b.qty) || 1;
    let cost = b.cost === '' || b.cost == null ? null : cents(b.cost);
    let desc = str(b.description, 200);
    const pn = str(b.part_no, 60);
    if (kind === 'labor' && cost === null) cost = Number((await db.one("SELECT value FROM settings WHERE key='used_labor_rate'"))?.value ?? 95);
    // A part we stock comes out of stock now. An unknown or unclear part number is saved, but stock is left alone.
    let it = null;
    if (kind !== 'labor') {
      if (Number(b.item_id)) it = await db.one("SELECT * FROM items WHERE id=$1 AND active AND category IN ('part','accessory')", [Number(b.item_id)]);
      if (!it && pn) it = await findPart({ query: db.q }, pn);
    }
    if (it) { cost = cost ?? Number(it.cost); desc = desc || it.description; }
    if (it && qty < 0) throw new Bad('Type how many were put on. To put a part back in stock, tap Remove next to it.');
    if (cost === null) throw new Bad(pn ? `"${pn}" doesn't match one part in inventory. Type what it cost us to add it anyway.` : 'Type what it cost us.');
    if (!desc && kind === 'labor') desc = 'Shop labor';
    if (!desc) throw new Bad('Type what was done or put on.');
    const x = await db.tx(async c => {
      const out = it ? await moveOut(c, it.id, qty, 'used_unit', `Used machine U-${u.number}`, req.staff.id) : false;
      const row = (await c.query('INSERT INTO used_costs(used_id, kind, part_no, description, qty, cost, staff_id, item_id, stock_out) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
        [id, kind, it?.part_no || pn, desc, qty, cost, req.staff.id, out ? it.id : null, out ? qty : 0])).rows[0];
      await c.query('UPDATE used_units SET updated_at=now() WHERE id=$1', [id]);
      return row;
    });
    res.json(x);
  }));
  r.delete('/used-costs/:id', counter, wrap(async (req, res) => {
    const x = await db.tx(async c => {
      const row = (await c.query('DELETE FROM used_costs WHERE id=$1 RETURNING *', [Number(req.params.id)])).rows[0];
      if (row && row.item_id && Number(row.stock_out)) {
        const u = (await c.query('SELECT number FROM used_units WHERE id=$1', [row.used_id])).rows[0];
        await moveOut(c, row.item_id, -Number(row.stock_out), 'used_unit', `Taken off used machine U-${u.number}`, req.staff.id);
      }
      return row;
    });
    if (x) await log(req.staff.id, 'used_cost_delete', `unit ${x.used_id}: ${x.description} ${x.qty} x ${x.cost}`);
    res.json({ ok: true });
  }));

  // Sell it: a sale with the machine on it. Marked sold when the sale is paid.
  r.post('/used/:id/sell', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const u = await db.one('SELECT * FROM used_units WHERE id=$1', [id]);
    if (!u) throw new Bad('Used unit not found.', 404);
    if (['sold', 'scrapped'].includes(u.status)) throw new Bad('This one is already sold.');
    if (u.sale_id) { const s = await db.one("SELECT id, number FROM sales WHERE id=$1 AND status='open'", [u.sale_id]); if (s) return res.json(s); }
    if (u.asking_price == null) throw new Bad('Type the asking price first.');
    const rate = Number((await db.one("SELECT value FROM settings WHERE key='sales_tax_rate'"))?.value ?? 8.25);
    const s = await db.tx(async c => {
      const sale = (await c.query('INSERT INTO sales(tax_rate, created_by) VALUES ($1,$2) RETURNING id, number', [rate, req.staff.id])).rows[0];
      const desc = `Used ${[u.brand, u.model].filter(Boolean).join(' ')}${u.year ? ' (' + u.year + ')' : ''}${u.hours ? ', ' + u.hours + ' hours' : ''} · stock U-${u.number}`;
      await c.query(`INSERT INTO sale_lines(sale_id, kind, part_no, description, qty, list_price, price, taxable, serial) VALUES ($1,'equipment','',$2,1,$3,$3,true,$4)`, [sale.id, desc.slice(0, 300), u.asking_price, u.serial]);
      const sub = cents(u.asking_price), tax = cents(sub * rate / 100);
      await c.query('UPDATE sales SET subtotal=$2, taxable_sub=$2, tax=$3, total=$4 WHERE id=$1', [sale.id, sub, tax, cents(sub + tax)]);
      await c.query("UPDATE used_units SET sale_id=$2, status='for_sale', updated_at=now() WHERE id=$1", [id, sale.id]);
      return sale;
    });
    await log(req.staff.id, 'used_sell', `U-${u.number} on sale S-${s.number}`);
    res.json(s);
  }));

  return r;
};
