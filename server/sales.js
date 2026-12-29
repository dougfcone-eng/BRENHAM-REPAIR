'use strict';
// Sales, payments, end-of-day drawer close, deposits, charge accounts and inventory.
// Card payments are run on the shop's card machine (Gravity Payments). This app
// keeps only the amount and the approval number, never a card number.
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const pdf = require('./pdf');
const repairStock = require('./repair-stock');

const TZ = 'America/Chicago';
const LOCAL_DATE = col => `(${col} AT TIME ZONE '${TZ}')::date`;
const cents = n => Math.round(Number(n || 0) * 100) / 100;

const METHODS = ['cash', 'check', 'card', 'account', 'ach', 'finance'];
const METHOD_NAMES = { cash: 'Cash', check: 'Check', card: 'Card', account: 'Charged to account', ach: 'ACH / bank transfer', finance: 'Lender financing', shopcheck: 'Shop check', credit: 'Return credit', checkhold: 'Refund waiting for their check to clear' };
const LINE_KINDS = ['equipment', 'part', 'accessory', 'service', 'labor', 'fee'];
const CATEGORIES = ['equipment', 'part', 'accessory', 'service'];

module.exports = function salesRoutes({ Bad, wrap, str, log, numOrNull, dateOrNull }) {
  const r = express.Router();
  const counter = auth.requireRole('counter');
  const manager = auth.requireRole('manager');

  const setting = async (key, dflt) => {
    const s = await db.one('SELECT value FROM settings WHERE key=$1', [key]);
    return s ? s.value : dflt;
  };
  const bizToday = async () => (await db.one(`SELECT ${LOCAL_DATE('now()')} AS d`)).d;

  // A long run of digits looks like a card number. Never keep one.
  const noCardNumbers = v => {
    if (/\d[\d\s-]{11,}\d/.test(v) && v.replace(/\D/g, '').length >= 12) {
      throw new Bad('That looks like a card number. Never type card numbers here: run the card on the card machine and type only its approval number.');
    }
    return v;
  };

  // ---------- Inventory ----------

  // Part labels (2.25 x 1.25 in) for one or more items: /labels.pdf?items=12x3,15x1 (item id x how many)
  r.get('/labels.pdf', wrap(async (req, res) => {
    const want = String(req.query.items || '').split(',').map(x => x.split('x').map(Number)).filter(([id, n]) => id > 0 && n > 0).slice(0, 200);
    if (!want.length) throw new Bad('Pick the items to print labels for.');
    const rows = await db.all('SELECT id, part_no, barcode, brand, description FROM items WHERE id = ANY($1::int[])', [want.map(w => w[0])]);
    const list = want.map(([id, n]) => ({ ...rows.find(r => r.id === id), qty: Math.min(n, 500) })).filter(x => x.id);
    const buf = await require('./labels').labels(list);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="part-labels.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(buf);
  }));
  r.get('/items', wrap(async (req, res) => {
    const qs = str(req.query.q, 100);
    const low = req.query.low === '1';
    if (!qs) {
      return res.json(await db.all(
        `SELECT * FROM items WHERE active ${low ? 'AND on_hand <= reorder_at AND reorder_at > 0' : ''}
         ORDER BY ${low ? 'description' : 'updated_at DESC'} LIMIT ${low ? 500 : 100}`));
    }
    res.json(await db.all(
      `SELECT * FROM items WHERE active AND (barcode = $1 OR lower(part_no) = lower($1)
         OR part_no ILIKE $2 OR description ILIKE $2 OR brand ILIKE $2 OR old_part_nos ILIKE $2)
       ORDER BY (barcode = $1 OR lower(part_no) = lower($1) OR (E'\n' || lower(old_part_nos) || E'\n') LIKE '%' || E'\n' || lower($1) || E'\n' || '%') DESC, description LIMIT 30`, [qs, `%${qs}%`]));
  }));

  r.get('/items/:id', wrap(async (req, res) => {
    const it = await db.one('SELECT * FROM items WHERE id=$1', [Number(req.params.id)]);
    if (!it) throw new Bad('Item not found.', 404);
    res.json(it);
  }));

  // Old part numbers: one per line, upper case, no repeats
  const oldList = v => [...new Set(String(v || '').split(/[\n,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean))].slice(0, 20).join('\n').slice(0, 1000);
  function itemFields(b, cur = {}) {
    const g = (k, max) => (b[k] !== undefined ? str(b[k], max) : cur[k] ?? '');
    const n = k => (b[k] !== undefined ? cents(b[k]) : cur[k] ?? 0);
    const f = {
      old_part_nos: b.old_part_nos !== undefined ? oldList(b.old_part_nos) : cur.old_part_nos || '',
      part_no: g('part_no', 60), barcode: g('barcode', 60), description: g('description', 200), brand: g('brand', 60),
      category: b.category !== undefined ? b.category : cur.category || 'part',
      list_price: n('list_price'), cost: n('cost'), on_hand: n('on_hand'), reorder_at: n('reorder_at'),
      taxable: b.taxable !== undefined ? !!b.taxable : cur.taxable ?? true,
      active: b.active !== undefined ? !!b.active : cur.active ?? true,
      supplier_id: b.supplier_id !== undefined ? (Number(b.supplier_id) || null) : cur.supplier_id ?? null
    };
    if (!f.description) throw new Bad('Type what the item is.');
    if (!CATEGORIES.includes(f.category)) throw new Bad('Pick a kind of item.');
    if (f.list_price < 0 || f.cost < 0) throw new Bad('Prices cannot be below zero.');
    return f;
  }
  const ITEM_COLS = ['old_part_nos', 'part_no', 'barcode', 'description', 'brand', 'category', 'list_price', 'cost', 'on_hand', 'reorder_at', 'taxable', 'active', 'supplier_id'];

  r.post('/items', manager, wrap(async (req, res) => {
    const f = itemFields(req.body || {});
    const it = await db.one(
      `INSERT INTO items(${ITEM_COLS.join(',')}) VALUES (${ITEM_COLS.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
      ITEM_COLS.map(k => f[k]));
    await log(req.staff.id, 'item_add', `${it.part_no} ${it.description}`);
    res.json(it);
  }));

  r.patch('/items/:id', manager, wrap(async (req, res) => {
    const cur = await db.one('SELECT * FROM items WHERE id=$1', [Number(req.params.id)]);
    if (!cur) throw new Bad('Item not found.', 404);
    const f = itemFields(req.body || {}, cur);
    // Renumbered: keep the old number so searches for it still find this part
    const renum = cur.part_no && f.part_no.toUpperCase() !== cur.part_no.toUpperCase();
    if (renum) f.old_part_nos = oldList([cur.part_no, f.old_part_nos].join('\n').split('\n').filter(x => x.toUpperCase() !== f.part_no.toUpperCase()).join('\n'));
    const it = await db.one(
      `UPDATE items SET ${ITEM_COLS.map((k, i) => `${k}=$${i + 2}`).join(', ')}, updated_at=now() WHERE id=$1 RETURNING *`,
      [cur.id, ...ITEM_COLS.map(k => f[k])]);
    if (renum) await log(req.staff.id, 'item_renumber', `${it.description}: old # ${cur.part_no} → new # ${it.part_no}`);
    if (cur.list_price !== it.list_price) await log(req.staff.id, 'item_price', `${it.part_no || it.description}: ${cur.list_price} → ${it.list_price}`);
    if (cur.on_hand !== it.on_hand) await log(req.staff.id, 'item_count', `${it.part_no || it.description}: ${cur.on_hand} → ${it.on_hand}`);
    if (cur.on_hand !== it.on_hand) await db.q("INSERT INTO inv_adjustments(item_id, from_qty, to_qty, reason, cost, staff_id) VALUES ($1,$2,$3,'item_edit',$4,$5)", [it.id, cur.on_hand, it.on_hand, it.cost, req.staff.id]);
    res.json(it);
  }));

  // ---------- Sales ----------

  const SALE_COLS = `s.id, s.number, s.kind, s.return_of, s.return_reason, s.valid_until, s.from_id, s.converted_to, (s.kind = 'estimate' AND s.status = 'open' AND s.valid_until < ${LOCAL_DATE('now()')}) AS expired,
    c.alert_note AS customer_alert, c.credit_limit AS customer_credit_limit,
    COALESCE((SELECT sum(p.amount) FROM payments p JOIN sales s2 ON s2.id = p.sale_id WHERE s2.customer_id = c.id AND p.method = 'account' AND p.status = 'pending'), 0) AS customer_owed,
    s.customer_id, s.wo_id, s.status, s.tax_mode, s.tax_rate, s.ag_number, s.ag_expired_ok,
    s.exempt_note, s.notes, s.subtotal, s.taxable_sub, s.tax, s.total, s.created_by, s.created_at, s.paid_at, s.voided_at,
    s.void_reason, s.signed_name, s.signed_at, (s.signature IS NOT NULL) AS signed, c.name AS customer_name, c.company AS customer_company, c.email AS customer_email, c.contact_pref, c.rcpt_print, c.rcpt_text, c.rcpt_email, c.ag_number AS customer_ag_number,
    c.ag_expires AS customer_ag_expires, (CASE WHEN w.tag_prefix = '' THEN w.tag::text ELSE w.tag_prefix || '-' || w.tag::text END) AS wo_tag, w.number AS wo_number, st.name AS created_by_name,
    (SELECT phone FROM customer_phones p WHERE p.customer_id = c.id ORDER BY position LIMIT 1) AS customer_phone,
    COALESCE((SELECT sum(amount) FROM payments p WHERE p.sale_id = s.id), 0) AS paid`;
  const SALE_FROM = `FROM sales s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN work_orders w ON w.id = s.wo_id
    LEFT JOIN staff st ON st.id = s.created_by`;

  async function loadSale(id, c = db) {
    const q = (t, p) => (c === db ? db.all(t, p) : c.query(t, p).then(x => x.rows));
    const [s] = await q(`SELECT ${SALE_COLS} ${SALE_FROM} WHERE s.id=$1`, [id]);
    if (!s) throw new Bad('Sale not found.', 404);
    s.lines = await q(`SELECT l.*, cp.price::float AS saved_price FROM sale_lines l LEFT JOIN customer_prices cp ON cp.item_id = l.item_id
      AND cp.customer_id = (SELECT customer_id FROM sales WHERE id = l.sale_id) WHERE l.sale_id=$1 ORDER BY l.id`, [id]);
    s.payments = await q(`SELECT p.*, st.name AS staff_name FROM payments p LEFT JOIN staff st ON st.id = p.created_by
      WHERE p.sale_id=$1 ORDER BY p.id`, [id]);
    s.balance = cents(s.total - s.paid);
    // A repair's details print on its invoice, warranty work included (no prices)
    if (s.wo_id) {
      // Every repair on this invoice (one, or several checked out together)
      s.repairs = await q(`SELECT w.id, w.number, CASE WHEN w.tag_prefix = '' THEN w.tag::text ELSE w.tag_prefix || '-' || w.tag::text END AS tag_label,
          w.unit_text, w.serial, w.power, w.bar_size, w.bar_serial, w.bar_pitch, w.bar_gauge, w.battery_serials, w.hours, w.use_type, w.problem, w.work_done, w.created_at, w.po_number,
          t.name AS tech_name, (SELECT x.name FROM staff x WHERE x.id = w.salesperson_id) AS salesperson_name, u.brand AS unit_brand, u.model AS unit_model
        FROM work_orders w LEFT JOIN staff t ON t.id = w.tech_id LEFT JOIN units u ON u.id = w.unit_id
        WHERE w.id = $1 OR w.id IN (SELECT wo_id FROM sale_wos WHERE sale_id = $2) ORDER BY w.id = $1 DESC, w.number`, [s.wo_id, id]);
      for (const r of s.repairs) {
        r.warranty_lines = await q('SELECT kind, part_no, description, qty FROM wo_lines WHERE wo_id=$1 AND warranty ORDER BY id', [r.id]);
        r.warranty_claims = await q('SELECT number, brand, status FROM warranty_claims WHERE wo_id=$1 ORDER BY id', [r.id]);
      }
      const [w] = await q(`SELECT w.number, w.unit_text, w.serial, w.power, w.bar_size, w.bar_serial, w.bar_pitch, w.bar_gauge, w.battery_serials, w.hours, w.use_type, w.problem, w.work_done, w.labor_hours, w.created_at, w.closed_at,
          t.name AS tech_name, u.brand AS unit_brand, u.model AS unit_model
        FROM work_orders w LEFT JOIN staff t ON t.id = w.tech_id LEFT JOIN units u ON u.id = w.unit_id WHERE w.id=$1`, [s.wo_id]);
      s.repair = w || null;
      s.warranty_lines = s.repairs.flatMap(r => r.warranty_lines);
      s.warranty_claims = s.repairs.flatMap(r => r.warranty_claims);
    }
    s.ag_status = agStatus(s.customer_ag_number, s.customer_ag_expires);
    // Returns: on a sale, what's been brought back; on a return, the sale it came from
    s.returns = await q(`SELECT id, number, total, paid_at, return_reason FROM sales WHERE return_of=$1 AND status='paid' ORDER BY id`, [id]);
    if (s.returns.length) {
      const back = await q(`SELECT l.return_of AS line_id, -sum(l.qty)::float AS qty FROM sale_lines l JOIN sales r ON r.id = l.sale_id
        WHERE r.return_of=$1 AND r.status='paid' AND l.return_of IS NOT NULL GROUP BY l.return_of`, [id]);
      for (const l of s.lines) l.returned_qty = (back.find(b => b.line_id === l.id) || {}).qty || 0;
    } else for (const l of s.lines) l.returned_qty = 0;
    s.refund_ways = refundWays([...new Set(s.payments.filter(p => p.amount > 0).map(p => p.method))]);
    if (s.return_of) s.return_of_sale = (await q('SELECT id, number, paid_at FROM sales WHERE id=$1', [s.return_of]))[0] || null;
    return s;
  }
  function agStatus(num, exp) {
    if (!num && !exp) return null;
    if (!exp) return 'nodate';
    const today = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
    return exp < today ? 'expired' : 'valid';
  }

  // Totals are always worked out here, from the lines, never trusted from the screen.
  async function recalc(c, id) {
    const s = (await c.query('SELECT tax_mode, tax_rate FROM sales WHERE id=$1', [id])).rows[0];
    const lines = (await c.query('SELECT qty, price, taxable FROM sale_lines WHERE sale_id=$1', [id])).rows;
    const subtotal = cents(lines.reduce((t, l) => t + cents(l.qty * l.price), 0));
    const taxableSub = cents(lines.filter(l => l.taxable).reduce((t, l) => t + cents(l.qty * l.price), 0));
    const tax = s.tax_mode === 'tax' ? cents(taxableSub * s.tax_rate / 100) : 0;
    await c.query('UPDATE sales SET subtotal=$2, taxable_sub=$3, tax=$4, total=$5 WHERE id=$1',
      [id, subtotal, taxableSub, tax, cents(subtotal + tax)]);
  }

  // How the money may go back, from how the sale was paid
  function refundWays(paidBy) {
    const w = [];
    if (paidBy.includes('cash')) w.push('cash');
    if (paidBy.includes('card')) w.push('card');
    if (paidBy.includes('account')) w.push('account');
    if (paidBy.includes('check')) w.push('checkhold');
    if (paidBy.includes('ach') || paidBy.includes('finance')) w.push('shopcheck');
    return w;
  }

  async function openSale(c, id) {
    const s = (await c.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!s) throw new Bad('Sale not found.', 404);
    if (s.status !== 'open') throw new Bad(s.status === 'paid' ? 'This sale is already paid. Start a new sale.' : s.status === 'converted' ? 'This was made into an invoice already. Open the invoice.' : 'This sale was voided.');
    return s;
  }

  r.get('/sales', counter, wrap(async (req, res) => {
    const which = req.query.which || 'today';
    let where, params = [];
    if (which === 'open') where = "s.status = 'open' AND s.kind = 'sale'";
    else if (which === 'quotes') where = "s.status = 'open' AND s.kind <> 'sale'";
    else if (which === 'customer') { where = 's.customer_id = $1'; params = [Number(req.query.customer_id) || 0]; }
    else if (which === 'date') { where = `(s.status <> 'open' AND ${LOCAL_DATE('COALESCE(s.paid_at, s.voided_at)')} = $1)`; params = [dateOrNull(req.query.date)]; }
    else if (which === 'search') {
      const qs = str(req.query.q, 100);
      const num = /^\d+$/.test(qs) ? Number(qs) : -1;
      where = `(s.number = $1 OR c.name ILIKE $2 OR c.company ILIKE $2 OR EXISTS (SELECT 1 FROM customer_phones p WHERE p.customer_id = c.id AND p.phone LIKE $3)
        OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND (l.serial ILIKE $2 OR l.part_no ILIKE $2 OR l.description ILIKE $2)))`;
      params = [num, `%${qs}%`, `%${qs.replace(/\D/g, '') || 'x'}%`];
    } else where = `s.kind IN ('sale','return') AND (s.status = 'open' OR ${LOCAL_DATE('COALESCE(s.paid_at, s.created_at)')} = ${LOCAL_DATE('now()')})`;
    res.json(await db.all(`SELECT ${SALE_COLS} ${SALE_FROM} WHERE ${where} ORDER BY s.id DESC LIMIT 200`, params));
  }));

  r.get('/sales/:id', counter, wrap(async (req, res) => res.json(await loadSale(Number(req.params.id)))));

  r.post('/sales', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const rate = Number(await setting('sales_tax_rate', 8.25));
    const custId = b.customer_id ? Number(b.customer_id) : null;
    if (custId && !(await db.one('SELECT id FROM customers WHERE id=$1', [custId]))) throw new Bad('Customer not found.', 404);
    const kind = ['estimate', 'order'].includes(b.kind) ? b.kind : 'sale';
    if (kind !== 'sale' && !custId) throw new Bad(kind === 'estimate' ? 'Pick the customer for the estimate.' : 'Pick the customer for the sales order.');
    // An estimate is good for 90 days
    const s = await db.one(`INSERT INTO sales(customer_id, tax_rate, created_by, kind, valid_until)
      VALUES ($1,$2,$3,$4, CASE WHEN $4 = 'estimate' THEN ${LOCAL_DATE('now()')} + 90 END) RETURNING id, number`,
      [custId, rate, req.staff.id, kind]);
    res.json(s);
  }));

  // Estimate or sales order -> invoice: a new sale with the same lines. The estimate stays in the customer's history.
  r.post('/sales/:id/convert', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const out = await db.tx(async c => {
      const s = await openSale(c, id);
      if (s.kind === 'sale') throw new Bad('This is already a sale.');
      const exp = (await c.query(`SELECT valid_until < ${LOCAL_DATE('now()')} AS expired FROM sales WHERE id=$1`, [id])).rows[0];
      if (s.kind === 'estimate' && exp.expired) throw new Bad('This estimate is past its 90 days. Check the prices, then tap Renew for 90 more days.');
      if (!(await c.query('SELECT 1 FROM sale_lines WHERE sale_id=$1', [id])).rowCount) throw new Bad('Nothing on it yet.');
      const rate = Number(await setting('sales_tax_rate', 8.25));
      const n = (await c.query(`INSERT INTO sales(customer_id, wo_id, tax_mode, tax_rate, ag_number, ag_expired_ok, exempt_note, notes, created_by, from_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, number`,
        [s.customer_id, s.wo_id, s.tax_mode, rate, s.ag_number, s.ag_expired_ok, s.exempt_note, s.notes, req.staff.id, id])).rows[0];
      await c.query(`INSERT INTO sale_lines(sale_id, item_id, kind, part_no, description, serial, qty, list_price, price, taxable)
        SELECT $1, item_id, kind, part_no, description, serial, qty, list_price, price, taxable FROM sale_lines WHERE sale_id=$2 AND fee_payment_id IS NULL ORDER BY id`, [n.id, id]);
      await recalc(c, n.id);
      await c.query("UPDATE sales SET status='converted', converted_to=$2 WHERE id=$1", [id, n.id]);
      return n;
    });
    res.json(out);
  }));

  // An expired estimate gets 90 more days (after checking prices)
  r.post('/sales/:id/renew', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const s = await db.one(`UPDATE sales SET valid_until = ${LOCAL_DATE('now()')} + 90 WHERE id=$1 AND kind='estimate' AND status='open' RETURNING id`, [id]);
    if (!s) throw new Bad('Only an open estimate can be renewed.');
    res.json(await loadSale(id));
  }));

  // Checking out a repair: its parts and labor become a sale. Warranty-covered lines are left off.
  r.post('/work-orders/:id/checkout', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const w = await db.one('SELECT * FROM work_orders WHERE id=$1', [id]);
    if (!w) throw new Bad('Repair not found.', 404);
    const existing = await db.one("SELECT s.id, s.number FROM sales s WHERE s.status='open' AND (s.wo_id=$1 OR s.id IN (SELECT sale_id FROM sale_wos WHERE wo_id=$1)) LIMIT 1", [id]);
    if (existing) return res.json(existing);
    const rate = Number(await setting('sales_tax_rate', 8.25));
    const out = await db.tx(async c => {
      const s = (await c.query('INSERT INTO sales(customer_id, wo_id, tax_rate, created_by) VALUES ($1,$2,$3,$4) RETURNING id, number',
        [w.customer_id, id, rate, req.staff.id])).rows[0];
      await addRepairLines(c, s.id, id);
      await recalc(c, s.id);
      await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)",
        [id, req.staff.id, `Checkout started: sale S-${s.number}`]);
      return s;
    });
    res.json(out);
  }));

  async function addRepairLines(c, saleId, woId) {
    await c.query('INSERT INTO sale_wos(sale_id, wo_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [saleId, woId]);
    await repairStock.linkParts(c, woId);
    const lines = (await c.query('SELECT * FROM wo_lines WHERE wo_id=$1 AND NOT warranty ORDER BY id', [woId])).rows;
    for (const l of lines) {
      await c.query(`INSERT INTO sale_lines(sale_id, item_id, kind, part_no, description, qty, list_price, price, taxable, wo_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$7,true,$8)`, [saleId, l.item_id, l.kind, l.part_no, l.description || (l.kind === 'labor' ? 'Labor' : ''), l.qty, l.price, woId]);
    }
  }
  // Several repairs for one customer on one invoice: all the totals, and each repair's report
  r.post('/work-orders/checkout-many', counter, wrap(async (req, res) => {
    const ids = [...new Set(((req.body || {}).ids || []).map(Number).filter(Boolean))];
    if (ids.length < 2) throw new Bad('Pick two or more repairs to put on one invoice.');
    const wos = await db.all('SELECT * FROM work_orders WHERE id = ANY($1::int[]) ORDER BY number', [ids]);
    if (wos.length !== ids.length) throw new Bad('A repair was not found. Tap Refresh and try again.');
    if (new Set(wos.map(w => w.customer_id)).size > 1) throw new Bad('All the repairs must be for the same customer.');
    const closed = wos.find(w => ['picked_up', 'cancelled'].includes(w.status));
    if (closed) throw new Bad(`Repair #${closed.number} is already closed.`);
    const busy = await db.one(`SELECT s.number, w.number AS wo FROM sale_wos x JOIN sales s ON s.id = x.sale_id JOIN work_orders w ON w.id = x.wo_id
      WHERE x.wo_id = ANY($1::int[]) AND s.status = 'open' LIMIT 1`, [ids]);
    if (busy) throw new Bad(`Repair #${busy.wo} is already on unfinished sale S-${busy.number}. Finish or void that sale first.`);
    const rate = Number(await setting('sales_tax_rate', 8.25));
    const out = await db.tx(async c => {
      const s = (await c.query('INSERT INTO sales(customer_id, wo_id, tax_rate, created_by) VALUES ($1,$2,$3,$4) RETURNING id, number',
        [wos[0].customer_id, wos[0].id, rate, req.staff.id])).rows[0];
      for (const w of wos) {
        await addRepairLines(c, s.id, w.id);
        await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [w.id, req.staff.id, `Checkout started: sale S-${s.number} (with ${wos.length - 1} other repair${wos.length === 2 ? '' : 's'})`]);
      }
      await recalc(c, s.id);
      return s;
    });
    await log(req.staff.id, 'wo_checkout_many', `S-${out.number}: repairs ${wos.map(w => '#' + w.number).join(', ')}`);
    res.json(out);
  }));

  // Save the price on a line as this customer's price for that item (or clear it)
  r.post('/sale-lines/:id/save-price', counter, wrap(async (req, res) => {
    const l = await db.one('SELECT l.*, s.customer_id, c.name AS customer_name FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN customers c ON c.id = s.customer_id WHERE l.id=$1', [Number(req.params.id)]);
    if (!l) throw new Bad('Line not found.', 404);
    if (!l.customer_id) throw new Bad('Pick the customer first.');
    if (!l.item_id) throw new Bad('Only items from inventory can have a saved price.');
    if ((req.body || {}).clear) {
      await db.q('DELETE FROM customer_prices WHERE customer_id=$1 AND item_id=$2', [l.customer_id, l.item_id]);
      await log(req.staff.id, 'customer_price', `${l.customer_name}: ${l.description} back to list price`);
    } else {
      await db.q(`INSERT INTO customer_prices(customer_id, item_id, price, saved_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (customer_id, item_id) DO UPDATE SET price = EXCLUDED.price, saved_by = EXCLUDED.saved_by, saved_at = now()`, [l.customer_id, l.item_id, l.price, req.staff.id]);
      await log(req.staff.id, 'customer_price', `${l.customer_name}: ${l.description} at ${l.price} (list ${l.list_price})`);
    }
    res.json(await loadSale(l.sale_id));
  }));
  r.get('/customers/:id/prices', counter, wrap(async (req, res) => {
    res.json(await db.all(`SELECT p.*, i.part_no, i.description, i.brand, i.list_price, s.name AS saved_by_name FROM customer_prices p JOIN items i ON i.id = p.item_id
      LEFT JOIN staff s ON s.id = p.saved_by WHERE p.customer_id=$1 ORDER BY i.description`, [Number(req.params.id)]));
  }));
  r.delete('/customers/:id/prices/:item', counter, wrap(async (req, res) => {
    await db.q('DELETE FROM customer_prices WHERE customer_id=$1 AND item_id=$2', [Number(req.params.id), Number(req.params.item)]);
    await log(req.staff.id, 'customer_price', `customer ${req.params.id} item ${req.params.item} back to list price`);
    res.json({ ok: true });
  }));

  // Notes on a sale, estimate or sales order: can be added or changed any time until it's voided
  r.put('/sales/:id/notes', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const s = await db.one('SELECT id, number, status FROM sales WHERE id=$1', [id]);
    if (!s) throw new Bad('Sale not found.', 404);
    if (s.status === 'void') throw new Bad('This sale was voided.');
    await db.q('UPDATE sales SET notes=$2 WHERE id=$1', [id, str((req.body || {}).notes, 2000)]);
    await log(req.staff.id, 'sale_notes', `S-${s.number}`);
    res.json(await loadSale(id));
  }));
  r.patch('/sales/:id', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    await db.tx(async c => {
      const s = await openSale(c, id);
      let custId = s.customer_id;
      if (b.customer_id !== undefined) {
        custId = b.customer_id ? Number(b.customer_id) : null;
        if (custId && !(await c.query('SELECT 1 FROM customers WHERE id=$1', [custId])).rowCount) throw new Bad('Customer not found.', 404);
        if (!custId && (await c.query("SELECT 1 FROM payments WHERE sale_id=$1 AND method='account'", [id])).rowCount) {
          throw new Bad('This sale is charged to the customer\'s account, so it needs a customer.');
        }
      }
      let mode = b.tax_mode !== undefined ? b.tax_mode : s.tax_mode;
      if (!['tax', 'ag', 'exempt'].includes(mode)) throw new Bad('Pick how sales tax works on this sale.');
      let agNumber = s.ag_number, agOk = s.ag_expired_ok, note = b.exempt_note !== undefined ? str(b.exempt_note, 200) : s.exempt_note;
      if (b.tax_mode !== undefined || b.customer_id !== undefined) {
        agNumber = ''; agOk = false;
        if (mode === 'ag') {
          const cu = custId ? (await c.query('SELECT ag_number, ag_expires FROM customers WHERE id=$1', [custId])).rows[0] : null;
          if (!cu || !cu.ag_number) throw new Bad('No Ag/Timber number on file for this customer. Add it on their customer page first, or charge tax.');
          agNumber = cu.ag_number;
          if (agStatus(cu.ag_number, cu.ag_expires) === 'expired') {
            if (!b.ag_expired_ok) throw new Bad('Their Ag/Timber card is expired. Charge tax, or choose to use the card anyway.');
            agOk = true;
            await log(req.staff.id, 'ag_expired_used', `Sale S-${s.number}: expired Ag/Timber card ${cu.ag_number} (expired ${cu.ag_expires}) used for no tax`);
          }
        }
        if (mode === 'exempt' && !note) throw new Bad('Type why there is no tax (for example: resale certificate, church, school).');
      }
      await c.query('UPDATE sales SET customer_id=$2, tax_mode=$3, ag_number=$4, ag_expired_ok=$5, exempt_note=$6, notes=$7 WHERE id=$1',
        [id, custId, mode, agNumber, agOk, mode === 'exempt' ? note : '', b.notes !== undefined ? str(b.notes, 2000) : s.notes]);
      await recalc(c, id);
    });
    res.json(await loadSale(id));
  }));

  r.post('/sales/:id/lines', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    await db.tx(async c => {
      const sale = await openSale(c, id);
      let f;
      if (b.item_id) {
        const it = (await c.query('SELECT * FROM items WHERE id=$1 AND active', [Number(b.item_id)])).rows[0];
        if (!it) throw new Bad('Item not found.', 404);
        // Same item again: add one more instead of a second line
        const same = (await c.query("SELECT id FROM sale_lines WHERE sale_id=$1 AND item_id=$2 AND serial='' AND wo_id IS NULL", [id, it.id])).rows[0];
        if (same && it.category !== 'equipment') {
          await c.query('UPDATE sale_lines SET qty = qty + 1 WHERE id=$1', [same.id]);
          await recalc(c, id);
          return;
        }
        const replaces = it.old_part_nos ? ` (replaces old # ${it.old_part_nos.split('\n').join(', ')})` : '';
        f = { item_id: it.id, kind: it.category, part_no: it.part_no, description: ([it.brand, it.description].filter(Boolean).join(' ') + replaces).slice(0, 300),
          qty: 1, list_price: it.list_price, price: it.list_price, taxable: it.taxable, serial: str(b.serial, 80) };
        // This customer's saved price for the item, if there is one
        if (sale.customer_id) {
          const cp = (await c.query('SELECT price FROM customer_prices WHERE customer_id=$1 AND item_id=$2', [sale.customer_id, it.id])).rows[0];
          if (cp) f.price = Number(cp.price);
        }
      } else {
        f = { item_id: null, kind: LINE_KINDS.includes(b.kind) ? b.kind : 'part', part_no: str(b.part_no, 60), description: str(b.description, 200),
          qty: Number(b.qty) || 1, list_price: cents(b.price), price: cents(b.price), taxable: b.taxable !== false, serial: str(b.serial, 80) };
        if (!f.description) throw new Bad('Type what is being sold.');
      }
      if (f.qty <= 0 || f.qty > 10000) throw new Bad('Quantity must be more than zero.');
      if (f.price < 0) throw new Bad('Price cannot be below zero.');
      await c.query(`INSERT INTO sale_lines(sale_id, item_id, kind, part_no, description, serial, qty, list_price, price, taxable)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [id, f.item_id, f.kind, f.part_no, f.description, f.serial, f.qty, f.list_price, f.price, f.taxable]);
      await recalc(c, id);
    });
    res.json(await loadSale(id));
  }));

  r.patch('/sale-lines/:id', counter, wrap(async (req, res) => {
    const l = await db.one('SELECT * FROM sale_lines WHERE id=$1', [Number(req.params.id)]);
    if (!l) throw new Bad('Line not found.', 404);
    const b = req.body || {};
    await db.tx(async c => {
      await openSale(c, l.sale_id);
      const qty = b.qty !== undefined ? Number(b.qty) : l.qty;
      const price = b.price !== undefined ? cents(b.price) : l.price;
      if (!(qty > 0) || qty > 10000) throw new Bad('Quantity must be more than zero.');
      if (!(price >= 0)) throw new Bad('Price cannot be below zero.');
      await c.query('UPDATE sale_lines SET qty=$2, price=$3, taxable=$4, serial=$5, description=$6 WHERE id=$1',
        [l.id, qty, price, b.taxable !== undefined ? !!b.taxable : l.taxable,
          b.serial !== undefined ? str(b.serial, 80) : l.serial, b.description !== undefined ? str(b.description, 200) || l.description : l.description]);
      await recalc(c, l.sale_id);
    });
    res.json(await loadSale(l.sale_id));
  }));

  r.delete('/sale-lines/:id', counter, wrap(async (req, res) => {
    const l = await db.one('SELECT * FROM sale_lines WHERE id=$1', [Number(req.params.id)]);
    if (!l) throw new Bad('Line not found.', 404);
    await db.tx(async c => {
      await openSale(c, l.sale_id);
      await c.query('DELETE FROM sale_lines WHERE id=$1', [l.id]);
      await recalc(c, l.sale_id);
    });
    res.json(await loadSale(l.sale_id));
  }));

  // When the balance reaches zero the sale is done: stock goes down and a linked repair is picked up.
  async function finishIfPaid(c, id, staffId) {
    const s = (await c.query(`SELECT s.*, COALESCE((SELECT sum(amount) FROM payments p WHERE p.sale_id = s.id), 0) AS paid
      FROM sales s WHERE id=$1`, [id])).rows[0];
    if (s.status !== 'open' || cents(s.total - s.paid) > 0) return false;
    await c.query("UPDATE sales SET status='paid', paid_at=now() WHERE id=$1", [id]);
    // Machines sold to a customer go on their Equipment list (warranty, repairs, Sold machines report)
    if (s.customer_id) {
      const eq = (await c.query(`SELECT l.id, l.serial, l.part_no, l.description, round(l.qty * l.price, 2) AS net, i.brand AS item_brand, i.part_no AS item_pn, i.cost AS item_cost,
          uu.brand AS used_brand, uu.model AS used_model, uu.acquired_on, uu.year AS used_year,
          uu.acquired_cost + COALESCE((SELECT sum(round(x.qty * x.cost, 2)) FROM used_costs x WHERE x.used_id = uu.id), 0) AS used_in_it,
          (SELECT name FROM staff WHERE id = $2) AS counter
        FROM sale_lines l LEFT JOIN items i ON i.id = l.item_id
        LEFT JOIN used_units uu ON uu.sale_id = l.sale_id AND l.description LIKE '%stock U-' || uu.number || '%'
        WHERE l.sale_id=$1 AND l.kind='equipment' AND l.serial <> ''`, [id, s.created_by])).rows;
      for (const l of eq) {
        if ((await c.query('SELECT 1 FROM units WHERE customer_id=$1 AND lower(serial)=lower($2)', [s.customer_id, l.serial])).rows.length) continue;
        const used = !!(l.used_brand || l.used_model);
        await c.query(`INSERT INTO units(customer_id, brand, model, description, serial, purchased_on, received_on, source, sale_line_id,
            year, condition, cost, sold_price, counter_person, invoice_no)
          VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [s.customer_id, l.used_brand || l.item_brand || '', l.used_model || l.item_pn || l.part_no || '', l.description.slice(0, 200), l.serial,
           l.acquired_on || null, used ? 'Used, sale S-' + s.number : 'Sale S-' + s.number, l.id,
           l.used_year || '', used ? 'used' : 'new', used ? l.used_in_it : l.item_cost, l.net, l.counter || '', 'S-' + s.number]);
      }
    }
    // A used machine on this sale is sold, at the price on the sale line
    await c.query(`UPDATE used_units u SET status='sold', sold_on=CURRENT_DATE, updated_at=now(),
        sold_price = COALESCE((SELECT l.price FROM sale_lines l WHERE l.sale_id=$1 AND l.kind='equipment' AND l.description LIKE '%stock U-' || u.number || '%' LIMIT 1), u.asking_price)
      WHERE u.sale_id=$1 AND u.status IN ('prep','for_sale')`, [id]);
    // Special orders on this sale are picked up
    const so = (await c.query(`UPDATE special_orders SET status='picked_up', picked_up_at=now(), updated_at=now()
      WHERE sale_id=$1 AND status IN ('ordered','arrived') RETURNING id`, [id])).rows;
    for (const o of so) await c.query("INSERT INTO special_order_events(order_id, staff_id, text) VALUES ($1,$2,$3)", [o.id, staffId, `Paid on sale S-${s.number} and picked up`]);
    await c.query(`UPDATE items i SET on_hand = i.on_hand - x.qty, updated_at = now()
      FROM (SELECT item_id, sum(qty) AS qty FROM sale_lines WHERE sale_id=$1 AND item_id IS NOT NULL GROUP BY item_id) x WHERE i.id = x.item_id`, [id]);
    const woIds = s.wo_id ? [...new Set([s.wo_id, ...(await c.query('SELECT wo_id FROM sale_wos WHERE sale_id=$1', [id])).rows.map(x => x.wo_id)])] : [];
    for (const woId of woIds) {
      const w = (await c.query("SELECT status, CASE WHEN tag_prefix = '' THEN tag::text ELSE tag_prefix || '-' || tag::text END AS tag FROM work_orders WHERE id=$1", [woId])).rows[0];
      if (w && !['picked_up', 'cancelled'].includes(w.status)) {
        await c.query("UPDATE work_orders SET status='picked_up', closed_at=now(), updated_at=now() WHERE id=$1", [woId]);
        await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'status',$3)",
          [woId, staffId, `Paid on sale S-${s.number} and picked up (tag ${w.tag} is free again)`]);
        await repairStock.settleWarranty(c, woId, staffId);
      }
    }
    return true;
  }

  // Card fee: percent of the card amount when the sale (before any fee) is over the set amount. Not on debit cards.
  async function cardFee(c, id, amount, debit) {
    if (debit) return null;
    const pct = Number(await setting('card_fee_percent', 3));
    const over = Number(await setting('card_fee_over', 500));
    if (!(pct > 0)) return null;
    const base = (await c.query(`SELECT s.total - COALESCE((SELECT sum(qty * price) FROM sale_lines WHERE sale_id = s.id AND fee_payment_id IS NOT NULL), 0)
      * (CASE WHEN s.tax_mode = 'tax' THEN 1 + s.tax_rate / 100 ELSE 1 END) AS base FROM sales s WHERE id=$1`, [id])).rows[0].base;
    if (!(base > over)) return null;
    const fee = cents(amount * pct / 100);
    return fee > 0 ? { amount: fee, label: `Credit card fee ${pct}% (sales over ${money0(over)})` } : null;
  }
  const money0 = n => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

  r.post('/sales/:id/payments', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const method = b.method;
    if (!METHODS.includes(method)) throw new Bad('Pick how they are paying.');
    let change = 0;
    await db.tx(async c => {
      const s = await openSale(c, id);
      if (s.kind !== 'sale') throw new Bad('Tap Make it an invoice first. Estimates and sales orders do not take payments.');
      await recalc(c, id);
      const tot = (await c.query(`SELECT total, COALESCE((SELECT sum(amount) FROM payments WHERE sale_id=$1), 0) AS paid FROM sales WHERE id=$1`, [id])).rows[0];
      const balance = cents(tot.total - tot.paid);
      if (balance <= 0) throw new Bad('Nothing left to pay on this sale.');
      const amount = cents(b.amount);
      if (!(amount > 0)) throw new Bad('Type the amount.');
      const p = { amount, tendered: null, check_no: '', ref: '', lender: '', dealer_fee: 0, status: 'received' };
      if (method === 'cash') {
        // Amount is what the customer handed over; any extra is change
        p.tendered = amount;
        p.amount = Math.min(amount, balance);
        change = cents(amount - p.amount);
      } else if (amount > balance) {
        throw new Bad(`That is more than the ${balance.toFixed(2)} still owed.`);
      }
      if (method === 'check') p.check_no = str(b.check_no, 30);
      if (method === 'card' || method === 'ach') p.ref = noCardNumbers(str(b.ref, 60));
      if (method === 'account') {
        if (!s.customer_id) throw new Bad('Pick the customer first. A charge goes on their account.');
        if (!s.signature) throw new Bad('Have the customer sign first. A charge needs their signature.');
        p.status = 'pending';
        const cu = (await c.query(`SELECT name, credit_limit, COALESCE((SELECT sum(p.amount) FROM payments p JOIN sales s2 ON s2.id = p.sale_id
          WHERE s2.customer_id = $1 AND p.method = 'account' AND p.status = 'pending'), 0) AS owed FROM customers WHERE id=$1`, [s.customer_id])).rows[0];
        if (cu.credit_limit !== null && cents(cu.owed + p.amount) > cu.credit_limit) {
          const mgr = ['manager', 'owner'].includes(req.staff.role);
          if (!(mgr && b.over_limit_ok)) {
            throw new Bad(`Over their credit limit. ${cu.name} owes ${cu.owed.toFixed(2)} and the limit is ${cu.credit_limit.toFixed(2)}; this would make ${cents(cu.owed + p.amount).toFixed(2)}. Take another payment, or ask a manager.`);
          }
          await log(req.staff.id, 'over_credit_limit', `Sale S-${s.number}: ${cu.name} charged ${p.amount.toFixed(2)} over limit ${cu.credit_limit.toFixed(2)} (owed ${cu.owed.toFixed(2)})`);
        }
      }
      if (method === 'finance') {
        p.lender = str(b.lender, 80);
        if (!p.lender) throw new Bad('Pick the lender.');
        p.dealer_fee = cents(b.dealer_fee);
        if (p.dealer_fee < 0 || p.dealer_fee >= p.amount) throw new Bad('The dealer fee must be less than the amount financed.');
        p.ref = str(b.ref, 60);
        p.status = 'pending';
      }
      const pay = (await c.query(`INSERT INTO payments(sale_id, method, amount, tendered, check_no, ref, lender, dealer_fee, status, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [id, method, p.amount, p.tendered, p.check_no, p.ref, p.lender, p.dealer_fee, p.status, req.staff.id])).rows[0];
      // Credit card fee on a big sale: a line on the invoice, and the card is charged that much more
      if (method === 'card') {
        const fee = await cardFee(c, id, p.amount, !!b.debit);
        if (fee) {
          await c.query(`INSERT INTO sale_lines(sale_id, kind, description, qty, list_price, price, taxable, fee_payment_id)
            VALUES ($1,'fee',$2,1,$3,$3,true,$4)`, [id, fee.label, fee.amount, pay.id]);
          await recalc(c, id);
          const after = (await c.query('SELECT total FROM sales WHERE id=$1', [id])).rows[0].total;
          await c.query('UPDATE payments SET amount=$2 WHERE id=$1', [pay.id, cents(p.amount + after - tot.total)]);
        } else if (b.debit) {
          await c.query("UPDATE payments SET ref = trim(ref || ' debit') WHERE id=$1", [pay.id]);
        }
      }
      await finishIfPaid(c, id, req.staff.id);
    });
    const out = await loadSale(id);
    out.change = change;
    res.json(out);
  }));

  // Customer signature: a PNG drawn on the screen
  r.put('/sales/:id/signature', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const name = str(b.name, 80);
    if (!name) throw new Bad('Type the name of the person signing.');
    const buf = Buffer.from(String(b.data || ''), 'base64');
    if (buf.length < 200 || buf.length > 400000 || buf.readUInt32BE(0) !== 0x89504e47) throw new Bad('The signature did not come through. Have them sign again.');
    await db.tx(async c => {
      const s = (await c.query('SELECT status FROM sales WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!s) throw new Bad('Sale not found.', 404);
      if (s.status === 'void') throw new Bad('This sale was voided.');
      await c.query('UPDATE sales SET signature=$2, signed_name=$3, signed_at=now() WHERE id=$1', [id, buf, name]);
    });
    res.json(await loadSale(id));
  }));

  r.get('/sales/:id/signature', counter, wrap(async (req, res) => {
    const s = await db.one('SELECT signature FROM sales WHERE id=$1', [Number(req.params.id)]);
    if (!s || !s.signature) throw new Bad('No signature.', 404);
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(s.signature);
  }));

  // Receipt as a PDF, to email or text from the device's share menu
  r.get('/sales/:id/receipt.pdf', counter, wrap(async (req, res) => {
    const s = await loadSale(Number(req.params.id));
    const sig = s.signed ? (await db.one('SELECT signature FROM sales WHERE id=$1', [s.id])).signature : null;
    const buf = await pdf.receipt(s, await setting('shop', {}), sig);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="Brenham-Repair-receipt-S-${s.number}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  }));

  // A sale with nothing to pay (all warranty, or no charge) can be finished as-is
  r.post('/sales/:id/finish', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await db.tx(async c => {
      const s = await openSale(c, id);
      if (s.kind !== 'sale') throw new Bad('Tap Make it an invoice first.');
      await recalc(c, id);
      if (!(await finishIfPaid(c, id, req.staff.id))) throw new Bad('There is still money owed on this sale.');
    });
    res.json(await loadSale(id));
  }));

  r.delete('/payments/:id', counter, wrap(async (req, res) => {
    const p = await db.one('SELECT * FROM payments WHERE id=$1', [Number(req.params.id)]);
    if (!p) throw new Bad('Payment not found.', 404);
    await db.tx(async c => {
      const s = (await c.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE', [p.sale_id])).rows[0];
      if (s.status !== 'open') throw new Bad('This sale is finished. A manager can void it instead.');
      await c.query('DELETE FROM payments WHERE id=$1', [p.id]);
      await recalc(c, p.sale_id); // a card fee line goes with its payment
    });
    await log(req.staff.id, 'payment_removed', `Sale ${p.sale_id}: ${METHOD_NAMES[p.method]} ${p.amount}`);
    res.json(await loadSale(p.sale_id));
  }));

  // Void: an open sale by the counter; a finished one only by a manager, and only before that day is closed.
  r.post('/sales/:id/void', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const reason = str((req.body || {}).reason, 300);
    if (!reason) throw new Bad('Type why the sale is being voided.');
    await db.tx(async c => {
      const s = (await c.query(`SELECT s.*, ${LOCAL_DATE('s.paid_at')} AS paid_date FROM sales s WHERE id=$1 FOR UPDATE`, [id])).rows[0];
      if (!s) throw new Bad('Sale not found.', 404);
      if (s.status === 'void') throw new Bad('Already voided.');
      if (s.kind === 'return') throw new Bad('A return cannot be voided. To undo it, ring the items up on a new sale.');
      if (s.status === 'paid' && (await c.query("SELECT 1 FROM sales WHERE return_of=$1 AND status='paid'", [id])).rowCount) throw new Bad('Part of this sale was returned. Void is not possible; use another return instead.');
      if (s.status === 'paid') {
        if (!['manager', 'owner'].includes(req.staff.role)) throw new Bad('Ask a manager to void a finished sale.', 403);
        if ((await c.query('SELECT 1 FROM day_closes WHERE business_date=$1', [s.paid_date])).rowCount) {
          throw new Bad('That day is already closed. Refunds are coming soon; for now ask the owner.');
        }
        if ((await c.query("SELECT 1 FROM payments WHERE sale_id=$1 AND settled_method <> ''", [id])).rowCount) {
          throw new Bad('Part of this sale was already paid off on account or by the lender. Ask the owner.');
        }
        await c.query(`UPDATE items i SET on_hand = i.on_hand + x.qty, updated_at = now()
          FROM (SELECT item_id, sum(qty) AS qty FROM sale_lines WHERE sale_id=$1 AND item_id IS NOT NULL GROUP BY item_id) x WHERE i.id = x.item_id`, [id]);
      }
      await c.query("UPDATE sales SET status='void', voided_at=now(), void_reason=$2 WHERE id=$1", [id, reason]);
    });
    await log(req.staff.id, 'sale_void', `S-${id}: ${reason}`);
    res.json(await loadSale(id));
  }));

  // ---------- Returns and refunds ----------
  // Bring back some or all of a paid sale: the lines come back as minus quantities (into stock if ticked)
  // and the money goes back as a minus payment: cash from the drawer, back on the card, a shop check, or off their account.
  r.post('/sales/:id/return', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const reason = str(b.reason, 300);
    if (!reason) throw new Bad('Pick or type why it is coming back.');
    const how = b.how;
    if (!['cash', 'card', 'shopcheck', 'account', 'checkhold'].includes(how)) throw new Bad('Pick how the money goes back.');
    const ref = how === 'card' ? noCardNumbers(str(b.ref, 60)) : str(b.ref, 60);
    const checkNo = str(b.check_no, 30);
    if (how === 'shopcheck' && !checkNo) throw new Bad('Type the number of the check you are writing.');
    let rid;
    await db.tx(async c => {
      const s = (await c.query('SELECT * FROM sales WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!s) throw new Bad('Sale not found.', 404);
      if (s.kind !== 'sale' || s.status !== 'paid') throw new Bad('Only a paid sale can be returned.');
      // The money goes back the way it was paid: cash only for cash, back on the card, off the account,
      // and for a check only after the check clears. A manager can choose another way (noted in the log).
      const paidBy = (await c.query('SELECT DISTINCT method FROM payments WHERE sale_id=$1 AND amount > 0', [id])).rows.map(x => x.method);
      const ok = refundWays(paidBy);
      if (!ok.includes(how)) {
        if (!['manager', 'owner'].includes(req.staff.role)) throw new Bad(`This sale was paid by ${paidBy.map(m => METHOD_NAMES[m]).join(' and ')}. The money goes back the same way. Ask a manager for anything else.`, 403);
        if (!b.override) throw new Bad('Tick "Manager: give it back another way" to do this.');
      }
      const lines = (await c.query('SELECT * FROM sale_lines WHERE sale_id=$1', [id])).rows;
      const back = (await c.query(`SELECT l.return_of AS line_id, -sum(l.qty) AS qty FROM sale_lines l JOIN sales r ON r.id = l.sale_id
        WHERE r.return_of=$1 AND r.status='paid' AND l.return_of IS NOT NULL GROUP BY l.return_of`, [id])).rows;
      const want = (Array.isArray(b.lines) ? b.lines : []).map(x => ({ line: lines.find(l => l.id === Number(x.line_id)), qty: Number(x.qty), restock: !!x.restock })).filter(x => x.line && x.qty > 0);
      if (!want.length) throw new Bad('Pick what is coming back and how many.');
      for (const w of want) {
        const left = Number(w.line.qty) - Number((back.find(x => x.line_id === w.line.id) || {}).qty || 0);
        if (w.qty > left + 1e-9) throw new Bad(`Only ${left} of "${w.line.description}" can still come back.`);
      }
      rid = (await c.query(`INSERT INTO sales(kind, customer_id, status, tax_mode, tax_rate, ag_number, exempt_note, created_by, return_of, return_reason, notes)
        VALUES ('return',$1,'open',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [s.customer_id, s.tax_mode, s.tax_rate, s.ag_number, s.exempt_note, req.staff.id, id, reason, `Return from S-${s.number}: ${reason}`])).rows[0].id;
      for (const w of want) {
        const l = w.line;
        await c.query(`INSERT INTO sale_lines(sale_id, item_id, kind, part_no, description, serial, qty, list_price, price, taxable, return_of, restock)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [rid, l.item_id, l.kind, l.part_no, l.description, l.serial, -w.qty, l.list_price, l.price, l.taxable, l.id, !!(w.restock && l.item_id)]);
      }
      await recalc(c, rid);
      const total = Number((await c.query('SELECT total FROM sales WHERE id=$1', [rid])).rows[0].total);
      const amt = cents(-total);
      if (!(amt > 0)) throw new Bad('Nothing to refund on those lines.');
      if (how === 'account') {
        // Take it off what they owe on account, oldest charges first
        if (!s.customer_id) throw new Bad('A walk-in sale cannot go back on an account.');
        const owed = (await c.query(`SELECT p.* FROM payments p JOIN sales x ON x.id = p.sale_id WHERE x.customer_id=$1 AND p.method='account' AND p.status='pending'
          AND p.amount > 0 AND x.status <> 'void' ORDER BY p.created_at FOR UPDATE OF p`, [s.customer_id])).rows;
        const owes = cents(owed.reduce((t, p) => t + Number(p.amount), 0));
        if (amt > owes + 0.001) throw new Bad(`They only owe ${owes.toFixed(2)} on account. Give the rest back another way, or return fewer.`);
        let left = amt;
        for (const p of owed) {
          if (left <= 0) break;
          const use = cents(Math.min(left, Number(p.amount)));
          if (use >= Number(p.amount)) {
            await c.query("UPDATE payments SET status='received', received_on=CURRENT_DATE, received_amount=amount, settled_method='credit', settled_by=$2, ref=$3 WHERE id=$1", [p.id, req.staff.id, 'Return']);
          } else {
            await c.query('UPDATE payments SET amount = amount - $2 WHERE id=$1', [p.id, use]);
            await c.query(`INSERT INTO payments(sale_id, method, amount, status, received_on, received_amount, settled_method, settled_by, ref, created_by, created_at)
              VALUES ($1,'account',$2,'received',CURRENT_DATE,$2,'credit',$3,'Return',$4,$5)`, [p.sale_id, use, req.staff.id, p.created_by, p.created_at]);
          }
          left = cents(left - use);
        }
        await c.query(`INSERT INTO payments(sale_id, method, amount, status, received_on, received_amount, settled_method, ref, created_by)
          VALUES ($1,'account',$2,'received',CURRENT_DATE,$2,'credit','Taken off their account',$3)`, [rid, -amt, req.staff.id]);
      } else if (how === 'checkhold') {
        // Paid by check: hold the refund until their check clears, then give it back from the Returns screen
        await c.query("INSERT INTO payments(sale_id, method, amount, status, ref, created_by) VALUES ($1,'checkhold',$2,'pending',$3,$4)", [rid, -amt, 'Waiting for their check to clear', req.staff.id]);
      } else {
        await c.query('INSERT INTO payments(sale_id, method, amount, check_no, ref, created_by) VALUES ($1,$2,$3,$4,$5,$6)', [rid, how, -amt, checkNo, ref, req.staff.id]);
      }
      // Into stock, for the lines ticked
      await c.query(`UPDATE items i SET on_hand = i.on_hand - x.qty, updated_at = now()
        FROM (SELECT item_id, sum(qty) AS qty FROM sale_lines WHERE sale_id=$1 AND item_id IS NOT NULL AND restock GROUP BY item_id) x WHERE i.id = x.item_id`, [rid]);
      // A used machine that comes back is for sale again
      for (const w of want.filter(x => x.line.kind === 'equipment')) {
        await c.query(`UPDATE used_units SET status='for_sale', sale_id=NULL, sold_on=NULL, sold_price=NULL, updated_at=now()
          WHERE sale_id=$1 AND $2 LIKE '%stock U-' || number || '%'`, [id, w.line.description]);
        if (w.line.serial) await c.query("UPDATE units SET source = left(source || ' · returned R-' || (SELECT number FROM sales WHERE id=$2), 200) WHERE sale_line_id=$1", [w.line.id, rid]);
      }
      await c.query("UPDATE sales SET status='paid', paid_at=now() WHERE id=$1", [rid]);
    });
    const r2 = await loadSale(rid);
    if (b.override) await log(req.staff.id, 'refund_override', `R-${r2.number}: given back by ${METHOD_NAMES[how]} instead of the way it was paid`);
    await log(req.staff.id, 'sale_return', `R-${r2.number} from S-${r2.return_of_sale.number}: ${(-r2.total).toFixed(2)} by ${METHOD_NAMES[how]} (${reason})`);
    res.json(r2);
  }));

  // Refunds waiting for a customer's check to clear
  r.get('/refund-holds', counter, wrap(async (_req, res) => {
    res.json(await db.all(`SELECT p.id, -p.amount AS amount, p.created_at, s.id AS sale_id, s.number, s.return_reason, s.customer_id, c.name AS customer_name,
        o.id AS from_id, o.number AS from_number, (SELECT string_agg(NULLIF(check_no, ''), ', ') FROM payments WHERE sale_id = o.id AND method = 'check') AS their_check
      FROM payments p JOIN sales s ON s.id = p.sale_id LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN sales o ON o.id = s.return_of
      WHERE p.method = 'checkhold' AND p.status = 'pending' ORDER BY p.created_at`));
  }));
  // Their check cleared: give the money back now, cash from the drawer or a shop check
  r.post('/refund-holds/:id/release', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const how = b.how;
    if (!['cash', 'shopcheck'].includes(how)) throw new Bad('Pick cash or a shop check.');
    const checkNo = str(b.check_no, 30);
    if (how === 'shopcheck' && !checkNo) throw new Bad('Type the number of the check you are writing.');
    const p = await db.one("SELECT * FROM payments WHERE id=$1 AND method='checkhold' AND status='pending'", [Number(req.params.id)]);
    if (!p) throw new Bad('That refund was already given back.', 404);
    const held = new Date(p.created_at).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric' });
    // It counts on today's close of day
    await db.q("UPDATE payments SET method=$2, status='received', check_no=$3, ref=$4, created_at=now(), created_by=$5 WHERE id=$1",
      [p.id, how, checkNo, `Held from ${held} until their check cleared`, req.staff.id]);
    await log(req.staff.id, 'refund_released', `Payment ${p.id}: ${(-p.amount).toFixed(2)} by ${METHOD_NAMES[how]}`);
    res.json({ ok: true });
  }));

  // ---------- Money still coming: charge accounts and lenders ----------

  r.get('/receivables', counter, wrap(async (req, res) => {
    res.json(await db.all(
      `SELECT p.*, s.number AS sale_number, s.customer_id, c.name AS customer_name, c.company AS customer_company,
         ${LOCAL_DATE('p.created_at')} AS sale_date,
         (SELECT phone FROM customer_phones x WHERE x.customer_id = c.id ORDER BY position LIMIT 1) AS customer_phone
       FROM payments p JOIN sales s ON s.id = p.sale_id LEFT JOIN customers c ON c.id = s.customer_id
       WHERE p.status = 'pending' AND p.amount > 0 AND s.status <> 'void' ${req.query.customer_id ? 'AND s.customer_id = $1' : ''}
       ORDER BY p.created_at`, req.query.customer_id ? [Number(req.query.customer_id)] : []));
  }));

  // Mark a charge paid off (customer paid their account) or a lender's money arrived
  r.post('/payments/:id/received', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const p = await db.one('SELECT * FROM payments WHERE id=$1', [Number(req.params.id)]);
    if (!p) throw new Bad('Payment not found.', 404);
    if (p.status !== 'pending') throw new Bad('Already marked paid.');
    const how = p.method === 'finance' ? 'ach' : b.how;
    if (!['cash', 'check', 'card', 'ach'].includes(how)) throw new Bad('Pick how it was paid.');
    const on = dateOrNull(b.received_on) || await bizToday();
    const amt = b.received_amount !== undefined && b.received_amount !== '' ? cents(b.received_amount)
      : cents(p.amount - p.dealer_fee);
    if (!(amt > 0)) throw new Bad('Type the amount received.');
    if (p.method === 'account' && cents(amt) !== cents(p.amount)) {
      throw new Bad(`Account charges are paid in full here (${p.amount.toFixed(2)}). For part payments, ask the manager.`);
    }
    const ref = how === 'card' || how === 'ach' ? noCardNumbers(str(b.ref, 60)) : str(b.ref, 60);
    await db.q(`UPDATE payments SET status='received', received_on=$2, received_amount=$3, settled_method=$4, settled_by=$5,
      ref = CASE WHEN $6 <> '' THEN $6 ELSE ref END WHERE id=$1`, [p.id, on, amt, how, req.staff.id, ref]);
    await log(req.staff.id, p.method === 'finance' ? 'lender_paid' : 'account_paid', `Payment ${p.id}: ${amt} by ${how}`);
    res.json({ ok: true });
  }));

  // ---------- End of day ----------

  async function dayReport(date) {
    const sales = await db.all(
      `SELECT ${SALE_COLS} ${SALE_FROM}
       WHERE (s.status = 'paid' AND ${LOCAL_DATE('s.paid_at')} = $1) OR (s.status = 'void' AND ${LOCAL_DATE('s.voided_at')} = $1)
       ORDER BY s.number`, [date]);
    // Money taken at the counter today (charges and lender money are not in the drawer)
    const pays = await db.all(
      `SELECT p.method, p.status, sum(p.amount) AS amount, sum(p.dealer_fee) AS dealer_fee, count(*)::int AS n
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.status <> 'void' AND ${LOCAL_DATE('p.created_at')} = $1 GROUP BY p.method, p.status`, [date]);
    // Money given back on returns today (minus payments)
    const refunds = (await db.all(
      `SELECT p.method, -sum(p.amount) AS amount FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.kind = 'return' AND s.status = 'paid' AND p.amount < 0 AND ${LOCAL_DATE('p.created_at')} = $1 GROUP BY p.method`, [date]));
    // Old charges paid off today, and lender money that arrived today
    const settled = await db.all(
      `SELECT p.settled_method AS method, p.method AS was, sum(p.received_amount) AS amount, count(*)::int AS n
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE s.status <> 'void' AND p.received_on = $1 AND p.settled_method <> '' GROUP BY p.settled_method, p.method`, [date]);
    const checks = await db.all(
      `SELECT p.amount, p.check_no, c.name AS customer_name, s.number AS sale_number FROM payments p JOIN sales s ON s.id = p.sale_id
       LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.status <> 'void' AND p.method = 'check' AND ${LOCAL_DATE('p.created_at')} = $1 ORDER BY p.id`, [date]);
    const settledChecks = await db.all(
      `SELECT p.received_amount AS amount, p.ref AS check_no, c.name AS customer_name, s.number AS sale_number FROM payments p
       JOIN sales s ON s.id = p.sale_id LEFT JOIN customers c ON c.id = s.customer_id
       WHERE s.status <> 'void' AND p.received_on = $1 AND p.settled_method = 'check' ORDER BY p.id`, [date]);
    const sum = (rows, f) => cents(rows.filter(f).reduce((t, x) => t + Number(x.amount || 0), 0));
    const by = m => sum(pays, x => x.method === m);
    const paidOff = m => sum(settled, x => x.method === m && x.was === 'account');
    const paid = sales.filter(s => s.status === 'paid');
    const fl = Number(await setting('drawer_float', 200));
    const close = await db.one(`SELECT d.*, st.name AS closed_by_name, dp.deposited_on FROM day_closes d
      LEFT JOIN staff st ON st.id = d.closed_by LEFT JOIN deposits dp ON dp.id = d.deposit_id WHERE d.business_date=$1`, [date]);
    const openCount = (await db.one("SELECT count(*)::int AS n FROM sales WHERE status='open' AND kind='sale' AND total > 0")).n;
    return {
      date, sales, close, open_sales: openCount, float: close ? close.float_amount : fl,
      totals: {
        sales: cents(paid.reduce((t, s) => t + s.total, 0)), count: paid.filter(s => s.kind !== 'return').length,
        tax: cents(paid.reduce((t, s) => t + s.tax, 0)),
        taxable: cents(paid.filter(s => s.tax_mode === 'tax').reduce((t, s) => t + s.taxable_sub, 0)),
        ag_exempt: cents(paid.filter(s => s.tax_mode === 'ag').reduce((t, s) => t + s.subtotal, 0)),
        other_exempt: cents(paid.filter(s => s.tax_mode === 'exempt').reduce((t, s) => t + s.subtotal, 0)),
        voids: sales.filter(s => s.status === 'void').length,
        returns: paid.filter(s => s.kind === 'return').length, refunded: cents(-paid.filter(s => s.kind === 'return').reduce((t, s) => t + s.total, 0))
      },
      money: {
        cash: by('cash'), check: by('check'), card: by('card'), ach: by('ach'),
        account: by('account'), finance: by('finance'), shopcheck: by('shopcheck'),
        refund_cash: sum(refunds, x => x.method === 'cash'), refund_card: sum(refunds, x => x.method === 'card'), refund_account: sum(refunds, x => x.method === 'account'),
        dealer_fee: cents(pays.filter(x => x.method === 'finance').reduce((t, x) => t + Number(x.dealer_fee || 0), 0)),
        paid_off_cash: paidOff('cash'), paid_off_check: paidOff('check'), paid_off_card: paidOff('card'), paid_off_ach: paidOff('ach'),
        lender_received: sum(settled, x => x.was === 'finance')
      },
      checks: [...checks, ...settledChecks]
    };
  }

  r.get('/day/:date', counter, wrap(async (req, res) => {
    const date = req.params.date === 'today' ? await bizToday() : dateOrNull(req.params.date);
    if (!date) throw new Bad('Pick a date.');
    res.json(await dayReport(date));
  }));

  r.post('/day/:date/close', counter, wrap(async (req, res) => {
    const date = dateOrNull(req.params.date);
    if (!date) throw new Bad('Pick a date.');
    if (date > await bizToday()) throw new Bad('That day has not happened yet.');
    const b = req.body || {};
    const rep = await dayReport(date);
    if (rep.close && rep.close.deposit_id) throw new Bad('That day\'s bag is already in a bank deposit. It cannot be recounted.');
    if (rep.close && !['manager', 'owner'].includes(req.staff.role)) throw new Bad('This day is already closed. Ask a manager to recount it.', 403);
    const cashCounted = cents(b.cash_counted), checksCounted = cents(b.checks_counted);
    if (b.cash_counted === '' || b.cash_counted == null || cashCounted < 0) throw new Bad('Count the cash in the drawer and type the total.');
    if (checksCounted < 0) throw new Bad('Checks total cannot be below zero.');
    const float = b.float_amount !== undefined && b.float_amount !== '' ? cents(b.float_amount) : rep.float;
    const m = rep.money;
    const cashExpected = cents(float + m.cash + m.paid_off_cash);
    const checksExpected = cents(m.check + m.paid_off_check);
    const overShort = cents(cashCounted - cashExpected + checksCounted - checksExpected);
    const depositCash = cents(Math.max(0, cashCounted - float));
    const row = [date, float, cashExpected, cashCounted, checksExpected, checksCounted, Number(b.check_count) || 0, overShort,
      depositCash, checksCounted, str(b.notes, 1000), req.staff.id];
    await db.q(`INSERT INTO day_closes(business_date, float_amount, cash_expected, cash_counted, checks_expected, checks_counted,
        check_count, over_short, deposit_cash, deposit_checks, notes, closed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
      ON CONFLICT (business_date) DO UPDATE SET float_amount=$2, cash_expected=$3, cash_counted=$4, checks_expected=$5,
        checks_counted=$6, check_count=$7, over_short=$8, deposit_cash=$9, deposit_checks=$10, notes=$11, closed_by=$12, closed_at=now()`, row);
    await log(req.staff.id, rep.close ? 'day_recount' : 'day_close', `${date}: over/short ${overShort}`);
    res.json(await dayReport(date));
  }));

  // ---------- Bank deposits (several days' bags at once) ----------

  r.get('/deposits', counter, wrap(async (_req, res) => {
    const bags = await db.all(`SELECT d.*, st.name AS closed_by_name FROM day_closes d LEFT JOIN staff st ON st.id = d.closed_by
      WHERE d.deposit_id IS NULL ORDER BY d.business_date`);
    const done = await db.all(`SELECT dp.*, st.name AS created_by_name,
        (SELECT string_agg(to_char(business_date, 'Mon DD'), ', ' ORDER BY business_date) FROM day_closes WHERE deposit_id = dp.id) AS days
      FROM deposits dp LEFT JOIN staff st ON st.id = dp.created_by ORDER BY dp.deposited_on DESC, dp.id DESC LIMIT 60`);
    res.json({ bags, done });
  }));

  r.post('/deposits', manager, wrap(async (req, res) => {
    const b = req.body || {};
    const ids = (Array.isArray(b.close_ids) ? b.close_ids : []).map(Number).filter(Boolean);
    if (!ids.length) throw new Bad('Pick the days going to the bank.');
    const on = dateOrNull(b.deposited_on) || await bizToday();
    const dep = await db.tx(async c => {
      const bags = (await c.query('SELECT * FROM day_closes WHERE id = ANY($1) AND deposit_id IS NULL FOR UPDATE', [ids])).rows;
      if (bags.length !== ids.length) throw new Bad('One of those days is already in a deposit. Refresh and try again.');
      const cash = cents(bags.reduce((t, x) => t + x.deposit_cash, 0)), checks = cents(bags.reduce((t, x) => t + x.deposit_checks, 0));
      const d = (await c.query('INSERT INTO deposits(deposited_on, cash, checks, notes, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *',
        [on, cash, checks, str(b.notes, 500), req.staff.id])).rows[0];
      await c.query('UPDATE day_closes SET deposit_id=$1 WHERE id = ANY($2)', [d.id, ids]);
      return d;
    });
    await log(req.staff.id, 'deposit', `${on}: cash ${dep.cash}, checks ${dep.checks}`);
    res.json(dep);
  }));

  // ---------- Monthly statements for charge accounts ----------

  const monthRange = async m => {
    let ym = /^\d{4}-\d{2}$/.test(m || '') ? m : null;
    if (!ym) { // default: last month
      const t = await bizToday();
      const d = new Date(t.slice(0, 7) + '-15T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1);
      ym = d.toISOString().slice(0, 7);
    }
    const start = ym + '-01';
    const e = new Date(start + 'T12:00:00Z'); e.setUTCMonth(e.getUTCMonth() + 1); e.setUTCDate(0);
    return { month: ym, start, end: e.toISOString().slice(0, 10) };
  };

  async function statementData(range, customerId) {
    const rows = await db.all(
      `SELECT p.id, p.amount, p.received_on, p.settled_method, p.ref, s.id AS sale_id, s.number AS sale_number, s.customer_id,
         ${LOCAL_DATE('p.created_at')} AS charge_date
       FROM payments p JOIN sales s ON s.id = p.sale_id
       WHERE p.method = 'account' AND p.amount > 0 AND s.status <> 'void' ${customerId ? 'AND s.customer_id = $1' : ''}
       ORDER BY p.created_at`, customerId ? [customerId] : []);
    const { start, end } = range;
    const days = d => Math.round((Date.parse(end) - Date.parse(d)) / 864e5);
    const by = {};
    for (const x of rows) (by[x.customer_id] = by[x.customer_id] || []).push(x);
    const out = [];
    for (const [cid, list] of Object.entries(by)) {
      const openAt = (d, strict) => list.filter(x => x.charge_date <= d && (!x.received_on || (strict ? x.received_on > d : x.received_on >= d)));
      const opening = cents(list.filter(x => x.charge_date < start && (!x.received_on || x.received_on >= start)).reduce((t, x) => t + x.amount, 0));
      const unpaid = openAt(end, true);
      const closing = cents(unpaid.reduce((t, x) => t + x.amount, 0));
      const activity = [
        ...list.filter(x => x.charge_date >= start && x.charge_date <= end).map(x => ({ kind: 'charge', date: x.charge_date, amount: x.amount, sale_number: x.sale_number })),
        ...list.filter(x => x.received_on && x.received_on >= start && x.received_on <= end)
          .map(x => ({ kind: 'payment', date: x.received_on, amount: x.amount, sale_number: x.sale_number, how: METHOD_NAMES[x.settled_method] || x.settled_method, ref: x.ref }))
      ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.kind === 'charge' ? -1 : 1));
      if (!closing && !activity.length && !opening) continue;
      const aging = { current: 0, d30: 0, d60: 0, d90: 0 };
      for (const u of unpaid) {
        const n = days(u.charge_date);
        aging[n <= 30 ? 'current' : n <= 60 ? 'd30' : n <= 90 ? 'd60' : 'd90'] += u.amount;
      }
      for (const k of Object.keys(aging)) aging[k] = cents(aging[k]);
      out.push({ customer_id: Number(cid), opening, closing, activity, aging,
        unpaid: unpaid.map(u => ({ sale_id: u.sale_id, sale_number: u.sale_number, date: u.charge_date, amount: u.amount })) });
    }
    if (!out.length) return out;
    const custs = await db.all(`SELECT c.id, c.name, c.company, c.email, c.address, c.contact_pref, c.stmt_print, c.stmt_text, c.stmt_email,
        (SELECT phone FROM customer_phones p WHERE p.customer_id = c.id ORDER BY position LIMIT 1) AS phone
      FROM customers c WHERE c.id = ANY($1)`, [out.map(x => x.customer_id)]);
    for (const x of out) { x.customer = custs.find(c => c.id === x.customer_id) || { name: 'Unknown' }; Object.assign(x, range); }
    return out.sort((a, b) => a.customer.name.localeCompare(b.customer.name));
  }

  async function withInvoices(st) {
    const invoices = [];
    for (const u of st.unpaid) {
      const sale = await loadSale(u.sale_id);
      const signature = sale.signed ? (await db.one('SELECT signature FROM sales WHERE id=$1', [u.sale_id])).signature : null;
      invoices.push({ sale, signature });
    }
    return { st, invoices };
  }
  const sendPdf = (res, buf, name) => {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buf);
  };

  r.get('/statements', counter, wrap(async (req, res) => {
    const range = await monthRange(req.query.month);
    const list = await statementData(range);
    res.json({ ...range, statements: list.map(x => ({ ...x, activity: undefined })) });
  }));

  // Everyone who owes, in one PDF, for printing and mailing
  r.get('/statements/all.pdf', counter, wrap(async (req, res) => {
    const range = await monthRange(req.query.month);
    const list = (await statementData(range)).filter(x => x.closing > 0 && (x.customer.stmt_print || (!x.customer.stmt_text && !x.customer.stmt_email)));
    if (!list.length) throw new Bad('Nobody marked Print statement owes on account for that month.', 404);
    const full = [];
    for (const st of list) full.push(await withInvoices(st));
    sendPdf(res, await pdf.statements(full, await setting('shop', {})), `Brenham-Repair-statements-${range.month}.pdf`);
  }));

  // Fillable card-on-file permission form, filled in with the customer's details
  r.get('/customers/:id/card-form.pdf', counter, wrap(async (req, res) => {
    const c = await db.one(`SELECT c.name, c.company, c.email, c.address, (SELECT p.phone FROM customer_phones p WHERE p.customer_id=c.id ORDER BY p.position LIMIT 1) AS phone FROM customers c WHERE c.id=$1`, [Number(req.params.id)]);
    if (!c) throw new Bad('Customer not found.', 404);
    const fp = p => (p && p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || '');
    const nm = c.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    sendPdf(res, await pdf.cardForm({ ...c, phone: fp(c.phone) }, await setting('shop', {})), `Card-on-file-${nm}.pdf`);
  }));

  r.get('/statements/:cid/statement.pdf', counter, wrap(async (req, res) => {
    const range = await monthRange(req.query.month);
    const [st] = await statementData(range, Number(req.params.cid));
    if (!st) throw new Bad('No account activity for this customer that month.', 404);
    const { invoices } = await withInvoices(st);
    const nm = st.customer.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    sendPdf(res, await pdf.statement(st, await setting('shop', {}), invoices), `Statement-${nm}-${range.month}.pdf`);
  }));

  return r;
};
