'use strict';
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const fl = require('./flyntlok');

const r = express.Router();
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const log = (staffId, action, detail = '') =>
  db.q('INSERT INTO audit_log(staff_id, action, detail) VALUES ($1,$2,$3)', [staffId, action, String(detail).slice(0, 1000)]);

const repairStock = require('./repair-stock');

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const str = (v, max = 2000) => (v == null ? '' : String(v).trim().slice(0, max));
const dateOrNull = v => (v ? fl.isoDate(v) : null);
const numOrNull = v => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));

// Tag as people say it: 1234, or Y-1234
const TAG_LABEL = a => `(CASE WHEN ${a}.tag_prefix = '' THEN ${a}.tag::text ELSE ${a}.tag_prefix || '-' || ${a}.tag::text END)`;
const tagLabel = t => (t.prefix ? `${t.prefix}-${t.tag}` : String(t.tag));
// Reads "1234", "Y1234", "y-1234" or "Y 1234"
function parseTag(v) {
  const m = String(v ?? '').trim().match(/^([yY])?\s*-?\s*(\d{1,4})$/);
  if (!m) throw new Bad('Tags are 4 numbers (1234), or Y and 4 numbers (Y-1234).');
  return { prefix: m[1] ? 'Y' : '', tag: Number(m[2]) };
}
const STATUSES = ['checked_in', 'diagnosing', 'waiting_parts', 'in_repair', 'ready', 'picked_up', 'cancelled'];
const CONTACT = ['text', 'email', 'both', 'call'];
const ROLES = ['owner', 'manager', 'counter', 'tech'];
const COLORS = ['c-b', 'c-p', 'c-o', 'c-y', 'c-g', 'c-r', 'c-n'];
const CLAIM_STATUSES = ['draft', 'submitted', 'paid', 'denied'];

// ---------- Setup and sign-in ----------

r.get('/setup-status', wrap(async (_req, res) => {
  const n = await db.one('SELECT count(*)::int AS n FROM staff');
  res.json({
    needsSetup: n.n === 0, setupCodeRequired: !!process.env.SETUP_CODE, practice: db.SANDBOX,
    practicePins: db.SANDBOX ? require('./practice-seed').PRACTICE_STAFF.map(s => ({ name: s.name, pin: s.pin })) : undefined
  });
}));

// First run only: creates the owner account. Needs SETUP_CODE when one is set.
r.post('/setup', wrap(async (req, res) => {
  const { code, name, pin } = req.body || {};
  if (process.env.SETUP_CODE && String(code || '').trim() !== process.env.SETUP_CODE) throw new Bad('That setup code is not right.', 403);
  if (!str(name)) throw new Bad('Type your name.');
  if (!auth.validPin(pin)) throw new Bad('PIN must be 4 to 6 numbers.');
  const s = await db.tx(async c => {
    const n = (await c.query('SELECT count(*)::int AS n FROM staff')).rows[0].n;
    if (n > 0) throw new Bad('Setup is already done. Sign in instead.', 409);
    return (await c.query(
      "INSERT INTO staff(name, role, pin_hash, color) VALUES ($1,'owner',$2,'c-g') RETURNING id, name, role, color",
      [str(name, 60), auth.hashPin(pin)])).rows[0];
  });
  await auth.startSession(res, s.id, req.headers['user-agent']);
  await log(s.id, 'setup', 'Owner account created');
  res.json(s);
}));

r.get('/staff-list', wrap(async (_req, res) => {
  res.json(await db.all('SELECT id, name, color FROM staff WHERE active ORDER BY name'));
}));

r.post('/login', wrap(auth.login));
r.post('/logout', wrap(async (req, res) => { await auth.endSession(req, res); res.json({ ok: true }); }));
r.get('/me', (req, res) => res.json(req.staff || null));

// Everything below needs a signed-in person.
r.use(auth.requireRole('tech'));

// ---------- My own screen setup (everyone, for themselves only) ----------
const cleanCols = v => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k]) => /^[a-z_]{1,40}$/.test(k)).slice(0, 40)
  .map(([k, l]) => [k, (Array.isArray(l) ? l : []).slice(0, 60).filter(x => x && /^[a-z_]{1,30}$/.test(x.k)).map(x => ({ k: x.k, on: !!x.on }))]));
r.get('/my-prefs', wrap(async (req, res) => {
  const p = await db.one('SELECT value FROM staff_prefs WHERE staff_id=$1', [req.staff.id]);
  res.json(p ? p.value : {});
}));
r.put('/my-prefs', wrap(async (req, res) => {
  const b = req.body || {};
  // Column widths in pixels, per sheet: { rent_mowers: { tag: 80, unit: 240 } }
  const widths = Object.fromEntries(Object.entries(b.sheet_widths && typeof b.sheet_widths === 'object' ? b.sheet_widths : {}).filter(([k]) => /^[a-z_]{1,40}$/.test(k)).slice(0, 40)
    .map(([k, m]) => [k, Object.fromEntries(Object.entries(m && typeof m === 'object' ? m : {}).filter(([c, w]) => /^[a-z_]{1,30}$/.test(c) && Number(w) >= 40 && Number(w) <= 900).slice(0, 60).map(([c, w]) => [c, Math.round(Number(w))]))]));
  // Each person's own row colors for the roles: { r1: '#EA9999' }
  const rowColors = Object.fromEntries(Object.entries(b.row_colors && typeof b.row_colors === 'object' ? b.row_colors : {}).filter(([k, c]) => /^r\d{1,2}$/.test(k) && /^#[0-9A-Fa-f]{6}$/.test(String(c))).slice(0, 12));
  // Boxes or sheet, per screen: { board: 'sheet', sale: 'cards' }
  const views = Object.fromEntries(Object.entries(b.views && typeof b.views === 'object' ? b.views : {}).filter(([k, x]) => ['board', 'sale'].includes(k) && ['sheet', 'cards'].includes(x)));
  const v = { sheet_columns: cleanCols(b.sheet_columns), sheet_widths: widths, row_colors: rowColors, views };
  await db.q('INSERT INTO staff_prefs(staff_id, value) VALUES ($1,$2) ON CONFLICT (staff_id) DO UPDATE SET value = EXCLUDED.value', [req.staff.id, JSON.stringify(v)]);
  res.json(v);
}));

// ---------- Staff (owner and manager) ----------

r.get('/staff', auth.requireRole('manager'), wrap(async (_req, res) => {
  res.json(await db.all('SELECT id, name, role, color, active, locked_until, created_at FROM staff ORDER BY active DESC, name'));
}));

r.post('/staff', auth.requireRole('manager'), wrap(async (req, res) => {
  const { name, role, pin, color } = req.body || {};
  if (!str(name)) throw new Bad('Type a name.');
  if (!ROLES.includes(role)) throw new Bad('Pick a job.');
  if (role === 'owner' && req.staff.role !== 'owner') throw new Bad('Only the owner can add another owner.', 403);
  if (!auth.validPin(pin)) throw new Bad('PIN must be 4 to 6 numbers.');
  const s = await db.one(
    'INSERT INTO staff(name, role, pin_hash, color) VALUES ($1,$2,$3,$4) RETURNING id, name, role, color, active',
    [str(name, 60), role, auth.hashPin(pin), COLORS.includes(color) ? color : 'c-b']);
  await log(req.staff.id, 'staff_add', `${s.name} (${s.role})`);
  res.json(s);
}));

r.patch('/staff/:id', auth.requireRole('manager'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = await db.one('SELECT * FROM staff WHERE id = $1', [id]);
  if (!cur) throw new Bad('Not found.', 404);
  if (cur.role === 'owner' && req.staff.role !== 'owner') throw new Bad('Only the owner can change an owner.', 403);
  const b = req.body || {};
  const role = b.role ?? cur.role;
  if (!ROLES.includes(role)) throw new Bad('Pick a job.');
  if (role === 'owner' && cur.role !== 'owner' && req.staff.role !== 'owner') throw new Bad('Only the owner can make someone an owner.', 403);
  const active = b.active ?? cur.active;
  if ((!active || role !== 'owner') && cur.role === 'owner') {
    const owners = await db.one("SELECT count(*)::int AS n FROM staff WHERE role='owner' AND active AND id <> $1", [id]);
    if (owners.n === 0) throw new Bad('There must always be at least one owner.');
  }
  let pinHash = cur.pin_hash;
  if (b.pin) {
    if (!auth.validPin(b.pin)) throw new Bad('PIN must be 4 to 6 numbers.');
    pinHash = auth.hashPin(b.pin);
  }
  const s = await db.one(
    `UPDATE staff SET name=$2, role=$3, color=$4, active=$5, pin_hash=$6,
       failed_pins = CASE WHEN $7 THEN 0 ELSE failed_pins END,
       locked_until = CASE WHEN $7 THEN NULL ELSE locked_until END
     WHERE id=$1 RETURNING id, name, role, color, active, locked_until`,
    [id, str(b.name ?? cur.name, 60) || cur.name, role, COLORS.includes(b.color) ? b.color : cur.color, !!active, pinHash, !!(b.pin || b.unlock)]);
  if (!active || b.pin) await db.q('DELETE FROM sessions WHERE staff_id = $1', [id]);
  await log(req.staff.id, 'staff_edit', `${s.name}${b.pin ? ' (new PIN)' : ''}${!active ? ' (turned off)' : ''}`);
  res.json(s);
}));

// Anyone can change their own PIN
r.post('/my-pin', wrap(async (req, res) => {
  const { old_pin, pin } = req.body || {};
  const s = await db.one('SELECT pin_hash FROM staff WHERE id = $1', [req.staff.id]);
  if (!auth.checkPin(old_pin, s.pin_hash)) throw new Bad('Your current PIN is not right.');
  if (!auth.validPin(pin)) throw new Bad('PIN must be 4 to 6 numbers.');
  await db.q('UPDATE staff SET pin_hash = $2 WHERE id = $1', [req.staff.id, auth.hashPin(pin)]);
  await log(req.staff.id, 'pin_change');
  res.json({ ok: true });
}));

// ---------- Customers ----------

const agStatus = c => {
  if (!c.ag_number && !c.ag_expires) return 'none';
  if (!c.ag_expires) return 'nodate';
  const today = new Date().toISOString().slice(0, 10);
  if (c.ag_expires < today) return 'expired';
  const soon = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  return c.ag_expires <= soon ? 'soon' : 'valid';
};

const CUST_COLS = `c.id, c.name, c.company, c.email, c.address, c.contact_pref, c.notes, c.ag_number, c.ag_expires,
  c.stmt_print, c.stmt_text, c.stmt_email, c.rcpt_print, c.rcpt_text, c.rcpt_email,
  c.ag_doc_type, (c.ag_doc IS NOT NULL) AS has_ag_doc, c.flyntlok_id, c.created_at, c.updated_at, c.alert_note, c.credit_limit,
  c.cof_last4, c.cof_exp, c.cof_brand, c.cof_mode, c.cof_amount, c.cof_day, to_char(c.cof_signed_on, 'YYYY-MM-DD') AS cof_signed_on, c.cof_signed_by, c.cof_note,
  COALESCE((SELECT sum(p.amount) FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.customer_id = c.id AND p.method = 'account' AND p.status = 'pending'), 0) AS account_owed,
  COALESCE((SELECT json_agg(json_build_object('phone', p.phone, 'label', p.label) ORDER BY p.position)
            FROM customer_phones p WHERE p.customer_id = c.id), '[]') AS phones`;

const withAg = c => (c ? { ...c, ag_status: agStatus(c) } : c);

r.get('/customers', wrap(async (req, res) => {
  const qs = str(req.query.q, 100);
  const digits = qs.replace(/\D/g, '');
  let rows;
  if (!qs) {
    rows = await db.all(`SELECT ${CUST_COLS} FROM customers c ORDER BY c.updated_at DESC LIMIT 50`);
  } else {
    rows = await db.all(
      `SELECT ${CUST_COLS} FROM customers c
       WHERE c.name ILIKE $1 OR c.company ILIKE $1 OR c.email ILIKE $1
          OR ($2 <> '' AND length($2) >= 3 AND EXISTS (SELECT 1 FROM customer_phones p WHERE p.customer_id = c.id AND p.phone LIKE '%' || $2 || '%'))
          OR EXISTS (SELECT 1 FROM units u WHERE u.customer_id = c.id AND u.serial ILIKE $1)
       ORDER BY (c.name ILIKE $3) DESC, c.name LIMIT 50`,
      [`%${qs}%`, digits, `${qs}%`]);
  }
  res.json(rows.map(withAg));
}));

// Counter note: pops up whenever this customer is opened
r.put('/customers/:id/alert', auth.requireRole('counter'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const note = str((req.body || {}).alert_note, 1000);
  const c = await db.one('UPDATE customers SET alert_note=$2, updated_at=now() WHERE id=$1 RETURNING name', [id, note]);
  if (!c) throw new Bad('Customer not found.', 404);
  await log(req.staff.id, 'customer_alert', `${c.name}: counter note ${note ? 'set' : 'cleared'}`);
  res.json({ ok: true });
}));
// Credit limit for charging to account (blank = no limit). Manager or owner.
r.put('/customers/:id/credit-limit', auth.requireRole('manager'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const raw = (req.body || {}).credit_limit;
  const lim = raw === '' || raw === null || raw === undefined ? null : Number(raw);
  if (lim !== null && !(lim >= 0 && lim < 1e7)) throw new Bad('Type the credit limit in dollars, like 1500. Leave it blank for no limit.');
  const c = await db.one('UPDATE customers SET credit_limit=$2, updated_at=now() WHERE id=$1 RETURNING name', [id, lim === null ? null : Math.round(lim * 100) / 100]);
  if (!c) throw new Bad('Customer not found.', 404);
  await log(req.staff.id, 'credit_limit', `${c.name}: credit limit ${lim === null ? 'none' : lim.toFixed(2)}`);
  res.json({ ok: true });
}));

// Card on file: Gravity keeps the card. We keep only the last 4, expiration, monthly plan and the signed permission.
r.put('/customers/:id/card-on-file', auth.requireRole('counter'), wrap(async (req, res) => {
  const id = Number(req.params.id), b = req.body || {};
  for (const v of Object.values(b)) if (String(v).replace(/\D/g, '').length >= 12) throw new Bad('That looks like a card number. Never type the card number here: it goes into the Gravity machine. Type only the last 4 digits.');
  if (b.remove) {
    const c = await db.one(`UPDATE customers SET cof_last4='', cof_exp='', cof_brand='', cof_mode='', cof_amount=NULL, cof_day=NULL, cof_signed_on=NULL, cof_signed_by='', cof_note='', updated_at=now() WHERE id=$1 RETURNING name`, [id]);
    if (!c) throw new Bad('Customer not found.', 404);
    await log(req.staff.id, 'card_on_file', `${c.name}: card on file removed`);
    return res.json({ ok: true });
  }
  const last4 = String(b.last4 || '').trim();
  if (!/^\d{4}$/.test(last4)) throw new Bad('Type the last 4 digits of the card.');
  const m = String(b.exp || '').trim().match(/^(\d{1,2})\s*\/\s*(\d{2}|\d{4})$/);
  if (!m || +m[1] < 1 || +m[1] > 12) throw new Bad('Type the expiration like 08/28.');
  const exp = `${m[1].padStart(2, '0')}/${m[2].slice(-2)}`;
  const mode = ['owed', 'fixed', ''].includes(b.mode) ? b.mode : '';
  let amount = null;
  if (mode === 'fixed') { amount = Number(b.amount); if (!(amount > 0 && amount < 1e6)) throw new Bad('Type the monthly amount, like 85.00.'); amount = Math.round(amount * 100) / 100; }
  let day = null;
  if (mode) { day = Number(b.day); if (!(day >= 1 && day <= 28)) throw new Bad('Pick the day of the month to charge (1 to 28).'); }
  const signed = String(b.signed_on || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(signed)) throw new Bad('Type the date the customer signed the card-on-file form. No signed form, no card on file.');
  const by = str(b.signed_by, 80);
  if (!by) throw new Bad('Type the name of the person who signed the form.');
  const c = await db.one(`UPDATE customers SET cof_last4=$2, cof_exp=$3, cof_brand=$4, cof_mode=$5, cof_amount=$6, cof_day=$7, cof_signed_on=$8, cof_signed_by=$9, cof_note=$10, updated_at=now() WHERE id=$1 RETURNING name`,
    [id, last4, exp, str(b.brand, 20), mode, amount, day, signed, by, str(b.note, 300)]);
  if (!c) throw new Bad('Customer not found.', 404);
  await log(req.staff.id, 'card_on_file', `${c.name}: card ending ${last4} exp ${exp}, signed ${signed} by ${by}, ${mode === 'fixed' ? '$' + amount.toFixed(2) + ' on day ' + day : mode === 'owed' ? 'account balance on day ' + day : 'no monthly charge'}`);
  res.json({ ok: true });
}));

// At a glance when a customer is looked up: open sales, parts in, parts on order, open repairs, past due
r.get('/customers/:id/glance', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const g = await db.one(`SELECT
    (SELECT count(*) FROM sales s WHERE s.customer_id = $1 AND s.status = 'open' AND s.kind = 'sale')::int AS open_sales,
    (SELECT count(*) FROM sales s WHERE s.customer_id = $1 AND s.status = 'open' AND s.kind = 'order')::int AS open_orders,
    (SELECT count(*) FROM sales s WHERE s.customer_id = $1 AND s.status = 'open' AND s.kind = 'estimate' AND (s.valid_until IS NULL OR s.valid_until >= CURRENT_DATE))::int AS open_estimates,
    (SELECT count(*) FROM sales s WHERE s.customer_id = $1 AND s.status = 'open' AND s.kind = 'order'
       AND EXISTS (SELECT 1 FROM sale_lines l WHERE l.sale_id = s.id AND l.item_id IS NOT NULL)
       AND NOT EXISTS (SELECT 1 FROM sale_lines l JOIN items i ON i.id = l.item_id WHERE l.sale_id = s.id AND i.category <> 'service' AND i.on_hand < l.qty))::int AS orders_fillable,
    (SELECT count(*) FROM special_orders o WHERE o.customer_id = $1 AND o.status = 'arrived')::int AS parts_in,
    (SELECT count(*) FROM special_orders o WHERE o.customer_id = $1 AND o.status = 'ordered')::int AS parts_ordered,
    (SELECT count(*) FROM work_orders w WHERE w.customer_id = $1 AND w.status NOT IN ('picked_up','cancelled'))::int AS repairs_open,
    (SELECT count(*) FROM work_orders w WHERE w.customer_id = $1 AND w.status = 'ready')::int AS repairs_ready,
    COALESCE((SELECT sum(p.amount) FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.customer_id = $1 AND p.method = 'account' AND p.status = 'pending' AND s.status <> 'void'), 0)::float AS owed,
    COALESCE((SELECT sum(p.amount) FROM payments p JOIN sales s ON s.id = p.sale_id WHERE s.customer_id = $1 AND p.method = 'account' AND p.status = 'pending' AND s.status <> 'void'
      AND p.created_at < now() - interval '30 days'), 0)::float AS past_due,
    (SELECT credit_limit FROM customers WHERE id = $1)::float AS credit_limit`, [id]);
  res.json(g);
}));

// Everything a customer bought, line by line (paid sales), for the "What they bought" report
r.get('/customers/:id/bought', wrap(async (req, res) => {
  const from = dateOrNull(req.query.from), to = dateOrNull(req.query.to);
  res.json(await db.all(`SELECT s.id AS sale_id, s.number, (COALESCE(s.paid_at, s.created_at) AT TIME ZONE 'America/Chicago')::date AS day,
      l.kind, l.part_no, l.description, l.serial, l.qty::float, l.price::float, round(l.qty * l.price, 2)::float AS amount, i.brand
    FROM sales s JOIN sale_lines l ON l.sale_id = s.id LEFT JOIN items i ON i.id = l.item_id
    WHERE s.customer_id = $1 AND s.status = 'paid' AND s.kind IN ('sale','return') AND l.kind <> 'fee'
      AND ($2::date IS NULL OR (COALESCE(s.paid_at, s.created_at) AT TIME ZONE 'America/Chicago')::date >= $2)
      AND ($3::date IS NULL OR (COALESCE(s.paid_at, s.created_at) AT TIME ZONE 'America/Chicago')::date <= $3)
    ORDER BY day DESC, s.number DESC, l.id LIMIT 5000`, [Number(req.params.id), from, to]));
}));

r.get('/customers/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const c = await db.one(`SELECT ${CUST_COLS} FROM customers c WHERE c.id = $1`, [id]);
  if (!c) throw new Bad('Customer not found.', 404);
  const units = await db.all(`SELECT u.*,
      (SELECT json_agg(json_build_object('on', t.transferred_on, 'from', fc.name, 'from_id', t.from_customer, 'to', tc.name, 'note', t.note) ORDER BY t.id)
         FROM unit_transfers t LEFT JOIN customers fc ON fc.id = t.from_customer LEFT JOIN customers tc ON tc.id = t.to_customer WHERE t.unit_id = u.id) AS transfers,
      (SELECT json_agg(json_build_object('id', w.id, 'number', w.number, 'at', w.created_at, 'problem', w.problem) ORDER BY w.created_at DESC)
         FROM work_orders w WHERE w.unit_id = u.id AND w.customer_id <> u.customer_id) AS earlier_repairs
    FROM units u WHERE u.customer_id = $1 ORDER BY u.created_at DESC`, [id]);
  // Machines this customer sold to someone else
  const sold_units = await db.all(`SELECT u.id, u.brand, u.model, u.description, u.serial, t.transferred_on, tc.name AS to_name, t.to_customer
    FROM unit_transfers t JOIN units u ON u.id = t.unit_id LEFT JOIN customers tc ON tc.id = t.to_customer
    WHERE t.from_customer = $1 ORDER BY t.id DESC LIMIT 50`, [id]);
  const repairs = await db.all(
    `SELECT w.id, w.number, w.tag, ${TAG_LABEL('w')} AS tag_label, w.status, w.unit_text, w.problem, w.created_at, w.closed_at
     FROM work_orders w WHERE w.customer_id = $1 ORDER BY w.created_at DESC LIMIT 100`, [id]);
  const claims = await db.all(
    'SELECT id, number, brand, model, status, amount, created_at FROM warranty_claims WHERE customer_id = $1 ORDER BY created_at DESC', [id]);
  res.json({ ...withAg(c), units, sold_units, repairs, claims });
}));

function cleanPhones(list) {
  const out = [];
  for (const p of Array.isArray(list) ? list : []) {
    const phone = fl.phone10(p && p.phone);
    if (!phone) { if (p && str(p.phone)) throw new Bad(`"${str(p.phone)}" is not a 10-digit phone number.`); continue; }
    if (out.some(x => x.phone === phone)) continue;
    out.push({ phone, label: str(p.label, 20) || 'Cell' });
  }
  if (out.length > 3) throw new Bad('Up to 3 phone numbers per customer.');
  return out;
}

async function savePhones(c, customerId, phones) {
  for (const p of phones) {
    const taken = (await c.query(
      `SELECT cu.id, cu.name FROM customer_phones p JOIN customers cu ON cu.id = p.customer_id
       WHERE p.phone = $1 AND p.customer_id <> $2`, [p.phone, customerId])).rows[0];
    if (taken) throw new Bad(`${fmtPhone(p.phone)} already belongs to ${taken.name}. One number can only be on one customer.`, 409);
  }
  await c.query('DELETE FROM customer_phones WHERE customer_id = $1', [customerId]);
  for (const [i, p] of phones.entries()) {
    await c.query('INSERT INTO customer_phones(customer_id, phone, label, position) VALUES ($1,$2,$3,$4)', [customerId, p.phone, p.label, i + 1]);
  }
}
const fmtPhone = p => `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}`;

function custFields(b, cur = {}) {
  const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : cur[k] ?? '');
  const contact = b.contact_pref ?? cur.contact_pref ?? 'text';
  if (!CONTACT.includes(contact)) throw new Bad('Pick how they want to hear from us.');
  const f = {
    name: pick('name', 120), company: pick('company', 120), email: pick('email', 200),
    address: pick('address', 300), notes: pick('notes', 4000), contact_pref: contact,
    ag_number: pick('ag_number', 60),
    ag_expires: b.ag_expires !== undefined ? dateOrNull(b.ag_expires) : cur.ag_expires ?? null,
    stmt_print: b.stmt_print !== undefined ? !!b.stmt_print : cur.stmt_print ?? true,
    stmt_text: b.stmt_text !== undefined ? !!b.stmt_text : cur.stmt_text ?? false,
    stmt_email: b.stmt_email !== undefined ? !!b.stmt_email : cur.stmt_email ?? false,
    rcpt_print: b.rcpt_print !== undefined ? !!b.rcpt_print : cur.rcpt_print ?? true,
    rcpt_text: b.rcpt_text !== undefined ? !!b.rcpt_text : cur.rcpt_text ?? false,
    rcpt_email: b.rcpt_email !== undefined ? !!b.rcpt_email : cur.rcpt_email ?? false
  };
  if (!f.name) throw new Bad('Type the customer name.');
  if (f.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email)) throw new Bad('That email address does not look right.');
  if ((contact === 'email' || contact === 'both') && !f.email) throw new Bad('Add an email address, or pick text or call.');
  if (f.stmt_email && !f.email) throw new Bad('Add an email address to email their statement, or untick Email statement.');
  if (f.rcpt_email && !f.email) throw new Bad('Add an email address to email their receipts, or untick Email receipts.');
  return f;
}

r.post('/customers', auth.requireRole('counter'), wrap(async (req, res) => {
  const b = req.body || {};
  // Statement boxes not sent: use the shop's defaults (Settings, Shop)
  const sd = (await db.one("SELECT value FROM settings WHERE key='statement_defaults'"))?.value || { print: true };
  for (const k of ['print', 'text', 'email']) if (b['stmt_' + k] === undefined) b['stmt_' + k] = !!sd[k] && (k !== 'email' || !!str(b.email));
  const rd = (await db.one("SELECT value FROM settings WHERE key='receipt_defaults'"))?.value || { print: true };
  for (const k of ['print', 'text', 'email']) if (b['rcpt_' + k] === undefined) b['rcpt_' + k] = !!rd[k] && (k !== 'email' || !!str(b.email));
  const f = custFields(b);
  const phones = cleanPhones(b.phones);
  if (!phones.length) throw new Bad('Add at least one phone number. It is the account number.');
  if ((f.contact_pref === 'text' || f.contact_pref === 'both' || f.contact_pref === 'call') && !phones.length) throw new Bad('Add a phone number.');
  const id = await db.tx(async c => {
    const row = (await c.query(
      `INSERT INTO customers(name, company, email, address, notes, contact_pref, ag_number, ag_expires, stmt_print, stmt_text, stmt_email, rcpt_print, rcpt_text, rcpt_email)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [f.name, f.company, f.email, f.address, f.notes, f.contact_pref, f.ag_number, f.ag_expires, f.stmt_print, f.stmt_text, f.stmt_email, f.rcpt_print, f.rcpt_text, f.rcpt_email])).rows[0];
    await savePhones(c, row.id, phones);
    return row.id;
  });
  await log(req.staff.id, 'customer_add', `${id} ${f.name}`);
  res.json(withAg(await db.one(`SELECT ${CUST_COLS} FROM customers c WHERE c.id = $1`, [id])));
}));

r.patch('/customers/:id', auth.requireRole('counter'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = await db.one('SELECT * FROM customers WHERE id = $1', [id]);
  if (!cur) throw new Bad('Customer not found.', 404);
  const b = req.body || {};
  const f = custFields(b, cur);
  await db.tx(async c => {
    await c.query(
      `UPDATE customers SET name=$2, company=$3, email=$4, address=$5, notes=$6, contact_pref=$7,
         ag_number=$8, ag_expires=$9, stmt_print=$10, stmt_text=$11, stmt_email=$12, rcpt_print=$13, rcpt_text=$14, rcpt_email=$15, updated_at=now() WHERE id=$1`,
      [id, f.name, f.company, f.email, f.address, f.notes, f.contact_pref, f.ag_number, f.ag_expires, f.stmt_print, f.stmt_text, f.stmt_email, f.rcpt_print, f.rcpt_text, f.rcpt_email]);
    if (b.phones !== undefined) {
      const phones = cleanPhones(b.phones);
      if (!phones.length) throw new Bad('Keep at least one phone number. It is the account number.');
      await savePhones(c, id, phones);
    }
  });
  await log(req.staff.id, 'customer_edit', `${id} ${f.name}`);
  res.json(withAg(await db.one(`SELECT ${CUST_COLS} FROM customers c WHERE c.id = $1`, [id])));
}));

// Ag/Timber card picture or PDF. Body: { data: base64, type: 'image/jpeg' | 'image/png' | 'application/pdf' }
const DOC_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
r.put('/customers/:id/ag-doc', auth.requireRole('counter'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const { data, type } = req.body || {};
  if (!DOC_TYPES.includes(type)) throw new Bad('Use a photo (JPEG or PNG) or a PDF.');
  const buf = Buffer.from(String(data || ''), 'base64');
  if (!buf.length) throw new Bad('The file was empty.');
  if (buf.length > 5 * 1024 * 1024) throw new Bad('That file is over 5 MB. Take the photo again or use a smaller PDF.');
  const ok = await db.one('UPDATE customers SET ag_doc=$2, ag_doc_type=$3, updated_at=now() WHERE id=$1 RETURNING id', [id, buf, type]);
  if (!ok) throw new Bad('Customer not found.', 404);
  await log(req.staff.id, 'ag_doc', String(id));
  res.json({ ok: true });
}));

r.delete('/customers/:id/ag-doc', auth.requireRole('counter'), wrap(async (req, res) => {
  await db.q("UPDATE customers SET ag_doc=NULL, ag_doc_type='', updated_at=now() WHERE id=$1", [Number(req.params.id)]);
  res.json({ ok: true });
}));

r.get('/customers/:id/ag-doc', wrap(async (req, res) => {
  const c = await db.one('SELECT ag_doc, ag_doc_type, name FROM customers WHERE id = $1', [Number(req.params.id)]);
  if (!c || !c.ag_doc) throw new Bad('No card on file.', 404);
  res.setHeader('Content-Type', c.ag_doc_type);
  res.setHeader('Cache-Control', 'private, no-store');
  const ext = c.ag_doc_type === 'application/pdf' ? 'pdf' : c.ag_doc_type.split('/')[1];
  const disp = req.query.download ? 'attachment' : 'inline';
  res.setHeader('Content-Disposition', `${disp}; filename="ag-timber-${String(c.name).replace(/[^a-z0-9]+/gi, '-')}.${ext}"`);
  res.send(c.ag_doc);
}));

// ---------- Equipment (units) ----------

function unitFields(b, cur = {}) {
  const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : cur[k] ?? '');
  return {
    brand: pick('brand', 60), model: pick('model', 120), description: pick('description', 200),
    serial: pick('serial', 80), notes: pick('notes', 2000),
    purchased_on: b.purchased_on !== undefined ? dateOrNull(b.purchased_on) : cur.purchased_on ?? null,
    warranty_until: b.warranty_until !== undefined ? dateOrNull(b.warranty_until) : cur.warranty_until ?? null
  };
}

r.post('/units', auth.requireRole('tech'), wrap(async (req, res) => {
  const b = req.body || {};
  const cid = Number(b.customer_id);
  if (!(await db.one('SELECT id FROM customers WHERE id=$1', [cid]))) throw new Bad('Pick a customer.');
  const f = unitFields(b);
  if (!f.model && !f.description && !f.serial) throw new Bad('Type the model, a description or the serial number.');
  const u = await db.one(
    `INSERT INTO units(customer_id, brand, model, description, serial, purchased_on, warranty_until, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [cid, f.brand, f.model, f.description, f.serial, f.purchased_on, f.warranty_until, f.notes]);
  await log(req.staff.id, 'unit_add', `${u.id} ${f.serial}`);
  res.json(u);
}));

r.patch('/units/:id', auth.requireRole('tech'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = await db.one('SELECT * FROM units WHERE id=$1', [id]);
  if (!cur) throw new Bad('Not found.', 404);
  const f = unitFields(req.body || {}, cur);
  const u = await db.one(
    `UPDATE units SET brand=$2, model=$3, description=$4, serial=$5, purchased_on=$6, warranty_until=$7, notes=$8
     WHERE id=$1 RETURNING *`,
    [id, f.brand, f.model, f.description, f.serial, f.purchased_on, f.warranty_until, f.notes]);
  await log(req.staff.id, 'unit_edit', String(id));
  res.json(u);
}));

// Move a machine to another customer (one customer sold it to another)
r.post('/units/:id/transfer', auth.requireRole('counter'), wrap(async (req, res) => {
  const id = Number(req.params.id), b = req.body || {};
  const u = await db.one('SELECT * FROM units WHERE id=$1', [id]);
  if (!u) throw new Bad('Not found.', 404);
  const to = await db.one('SELECT id, name FROM customers WHERE id=$1', [Number(b.customer_id)]);
  if (!to) throw new Bad('Pick the new owner.');
  if (to.id === u.customer_id) throw new Bad('That customer already owns this machine.');
  const open = await db.one("SELECT number FROM work_orders WHERE unit_id=$1 AND status NOT IN ('picked_up','cancelled') LIMIT 1", [id]);
  if (open) throw new Bad(`This machine is in the shop on repair #${open.number}. Finish or close that repair first.`);
  const from = u.customer_id ? await db.one('SELECT name FROM customers WHERE id=$1', [u.customer_id]) : null;
  await db.tx(async c => {
    await c.query('INSERT INTO unit_transfers(unit_id, from_customer, to_customer, transferred_on, note, staff_id) VALUES ($1,$2,$3,COALESCE($4,CURRENT_DATE),$5,$6)',
      [id, u.customer_id, to.id, dateOrNull(b.transferred_on), str(b.note, 300), req.staff.id]);
    await c.query('UPDATE units SET customer_id=$2 WHERE id=$1', [id, to.id]);
  });
  await log(req.staff.id, 'unit_transfer', `${[u.brand, u.model].filter(Boolean).join(' ')} ${u.serial}: ${from ? from.name : 'no owner'} → ${to.name}`);
  res.json({ ok: true, to });
}));

// ---------- Repairs (work orders) ----------

const WO_COLS = `w.*, ${TAG_LABEL('w')} AS tag_label, c.name AS customer_name, c.contact_pref, c.email AS customer_email,
  (SELECT p.phone FROM customer_phones p WHERE p.customer_id = c.id ORDER BY p.position LIMIT 1) AS customer_phone,
  t.name AS tech_name, t.color AS tech_color, (SELECT x.name FROM staff x WHERE x.id = w.salesperson_id) AS salesperson_name,
  u.brand AS unit_brand, u.model AS unit_model, u.warranty_until,
  (SELECT count(*)::int FROM warranty_claims k WHERE k.wo_id = w.id) AS claim_count`;
const WO_FROM = `FROM work_orders w JOIN customers c ON c.id = w.customer_id
  LEFT JOIN staff t ON t.id = w.tech_id LEFT JOIN units u ON u.id = w.unit_id`;

r.get('/work-orders', wrap(async (req, res) => {
  const which = req.query.which || 'open';
  let where = "w.status NOT IN ('picked_up','cancelled')";
  if (which === 'closed') where = "w.status IN ('picked_up','cancelled') AND w.closed_at > now() - interval '60 days'";
  if (which === 'tag') where = 'w.tag = ' + (Number(req.query.tag) || -1);
  if (which === 'search') {
    // Tag number, phone number, customer name or company, serial or machine
    const qs = str(req.query.q, 100);
    const digits = qs.replace(/\D/g, '');
    if (!qs) return res.json([]);
    // "1234" finds 1234 and Y-1234; "Y12" finds Y tags starting with 12
    const ym = qs.match(/^[yY]\s*-?\s*(\d{0,4})$/);
    const tq = ym ? ym[1] : /^\d{1,4}$/.test(qs) ? qs : '';
    const tag = tq ? Number(tq) : -1;
    const onlyY = !!ym;
    return res.json(await db.all(
      `SELECT ${WO_COLS} ${WO_FROM}
       WHERE (($1 >= 0 OR $5) AND (NOT $5 OR w.tag_prefix = 'Y') AND (w.tag = $1 OR w.tag::text LIKE $4 || '%'))
          OR (length($2) >= 3 AND EXISTS (SELECT 1 FROM customer_phones p WHERE p.customer_id = c.id AND p.phone LIKE '%' || $2 || '%'))
          OR c.name ILIKE $3 OR c.company ILIKE $3 OR w.serial ILIKE $3 OR w.unit_text ILIKE $3
       ORDER BY (w.status IN ('picked_up','cancelled')), (w.tag = $1) DESC, (w.tag_prefix = '') DESC, w.created_at DESC LIMIT 50`,
      [tag, ym ? '' : digits, `%${qs}%`, tq, onlyY]));
  }
  res.json(await db.all(`SELECT ${WO_COLS} ${WO_FROM} WHERE ${where} ORDER BY w.created_at ${which === 'open' ? 'ASC' : 'DESC'} LIMIT 500`));
}));

r.get('/work-orders/:id', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const w = await db.one(`SELECT ${WO_COLS} ${WO_FROM} WHERE w.id = $1`, [id]);
  if (!w) throw new Bad('Repair not found.', 404);
  w.lines = await db.all(`SELECT l.*, EXISTS (SELECT 1 FROM labor_timers x WHERE x.line_id = l.id) AS from_timer,
      (SELECT sum(x.hours)::float FROM labor_timers x WHERE x.line_id = l.id) AS clock_hours FROM wo_lines l WHERE l.wo_id = $1 ORDER BY l.id`, [id]);
  // Actual time on the clock, per mechanic (billed time is the labor lines)
  w.clock = await db.all(`SELECT s.name, sum(x.hours)::float AS hours, bool_or(x.stopped_at IS NULL) AS running FROM labor_timers x JOIN staff s ON s.id = x.staff_id
    WHERE x.wo_id = $1 GROUP BY s.name ORDER BY s.name`, [id]);
  w.events = await db.all(
    `SELECT e.*, s.name AS staff_name FROM wo_events e LEFT JOIN staff s ON s.id = e.staff_id
     WHERE e.wo_id = $1 ORDER BY e.created_at DESC, e.id DESC`, [id]);
  w.claims = await db.all('SELECT id, number, status FROM warranty_claims WHERE wo_id = $1', [id]);
  res.json(w);
}));

// Repair ticket as a PDF, to email or text
r.get('/work-orders/:id/ticket.pdf', wrap(async (req, res) => {
  const id = Number(req.params.id);
  const w = await db.one(`SELECT ${WO_COLS} ${WO_FROM} WHERE w.id = $1`, [id]);
  if (!w) throw new Bad('Repair not found.', 404);
  w.lines = await db.all('SELECT * FROM wo_lines WHERE wo_id = $1 ORDER BY id', [id]);
  const shop = (await db.one("SELECT value FROM settings WHERE key='shop'"))?.value || {};
  const buf = await require('./pdf').ticket(w, shop);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="Brenham-Repair-tag-${w.tag_label}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(buf);
}));

async function tagRange() {
  const s = await db.one("SELECT value FROM settings WHERE key='tags'");
  return s ? s.value : { min: 1000, max: 9999 };
}

// Suggests the lowest tag number that isn't on an open repair
r.get('/tags/free', wrap(async (_req, res) => {
  const { min, max } = await tagRange();
  const row = await db.one(
    `SELECT g AS tag FROM generate_series($1::int, $2::int) g
     WHERE NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.tag = g AND w.tag_prefix = '' AND w.status NOT IN ('picked_up','cancelled'))
     ORDER BY g LIMIT 1`, [min, max]);
  const open = await db.one("SELECT count(*)::int AS n FROM work_orders WHERE status NOT IN ('picked_up','cancelled')");
  res.json({ tag: row ? row.tag : null, min, max, in_use: open.n });
}));

r.get('/tags/:tag', wrap(async (req, res) => {
  const t = parseTag(req.params.tag);
  const w = await db.one(
    `SELECT w.id, w.number, c.name AS customer_name FROM work_orders w JOIN customers c ON c.id = w.customer_id
     WHERE w.tag = $1 AND w.tag_prefix = $2 AND w.status NOT IN ('picked_up','cancelled')`, [t.tag, t.prefix]);
  res.json({ free: !w, repair: w, label: tagLabel(t) });
}));

async function checkTag(t, exceptId = 0) {
  const { min, max } = await tagRange();
  if (!Number.isInteger(t.tag) || t.tag < min || t.tag > max) throw new Bad(`Tag number must be ${min} to ${max}${t.prefix ? ` (after the ${t.prefix})` : ''}.`);
  const w = await db.one(
    `SELECT w.number, c.name FROM work_orders w JOIN customers c ON c.id = w.customer_id
     WHERE w.tag = $1 AND w.tag_prefix = $2 AND w.status NOT IN ('picked_up','cancelled') AND w.id <> $3`, [t.tag, t.prefix, exceptId]);
  if (w) throw new Bad(`Tag ${tagLabel(t)} is already on ${w.name}'s repair #${w.number}. Use another tag.`, 409);
}

const STATUS_NAMES = {
  checked_in: 'Checked in', diagnosing: 'Diagnosing', waiting_parts: 'Waiting on parts',
  in_repair: 'In repair', ready: 'Ready for pickup', picked_up: 'Picked up', cancelled: 'Cancelled'
};

// Chainsaw bar, batteries, hour meter and use: kept on the repair and the machine
const machineExtras = (b, cur = {}) => {
  const pick = (k, n) => (b[k] !== undefined ? str(b[k], n) : cur[k] || '');
  const power = b.power !== undefined ? (['gas', 'electric', 'battery'].includes(b.power) ? b.power : '') : cur.power || '';
  const use = b.use_type !== undefined ? (['home', 'commercial'].includes(b.use_type) ? b.use_type : '') : cur.use_type || '';
  const batt = b.battery_serials !== undefined ? String(b.battery_serials || '').split(/[\n,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean).slice(0, 12).join('\n').slice(0, 600) : cur.battery_serials || '';
  const bp = b.bar_pitch !== undefined ? (['1/4', '3/8LP', '.325', '3/8', '.404'].includes(b.bar_pitch) ? b.bar_pitch : '') : cur.bar_pitch || '';
  const bg = b.bar_gauge !== undefined ? (['.043', '.050', '.058', '.063'].includes(b.bar_gauge) ? b.bar_gauge : '') : cur.bar_gauge || '';
  return { bar_pitch: bp, bar_gauge: bg, power, use_type: use, bar_size: pick('bar_size', 20), bar_serial: pick('bar_serial', 60).toUpperCase(), battery_serials: batt, hours: pick('hours', 20) };
};

// Serial number checks at check-in: owned by another customer, already on this customer's file, or on another open repair
const NO_SERIAL = /^(n\/?a|none|no serial)$/i;
async function serialCheck(serial, customerId, unitId, woId) {
  const s = String(serial || '').trim();
  if (!s || NO_SERIAL.test(s)) return { others: [], mine: [], open: [] };
  const key = s.replace(/[\s-]/g, '').toLowerCase();
  const units = await db.all(`SELECT u.id, u.customer_id, u.brand, u.model, u.description, c.name AS customer_name FROM units u JOIN customers c ON c.id = u.customer_id
    WHERE regexp_replace(lower(u.serial), '[\s-]', '', 'g') = $1 LIMIT 20`, [key]);
  const open = await db.all(`SELECT w.id, w.number, ${TAG_LABEL('w')} AS tag_label, w.customer_id, c.name AS customer_name, w.status FROM work_orders w JOIN customers c ON c.id = w.customer_id
    WHERE regexp_replace(lower(w.serial), '[\s-]', '', 'g') = $1 AND w.status NOT IN ('picked_up','cancelled') AND ($2::int IS NULL OR w.id <> $2) LIMIT 20`, [key, woId || null]);
  return {
    others: units.filter(u => u.customer_id !== customerId),
    mine: units.filter(u => u.customer_id === customerId && u.id !== unitId),
    open
  };
}
r.get('/serial-check', wrap(async (req, res) => {
  res.json(await serialCheck(req.query.serial, Number(req.query.customer_id) || null, Number(req.query.unit_id) || null, Number(req.query.wo_id) || null));
}));

r.post('/work-orders', auth.requireRole('tech'), wrap(async (req, res) => {
  const b = req.body || {};
  const cid = Number(b.customer_id);
  if (!(await db.one('SELECT id FROM customers WHERE id=$1', [cid]))) throw new Bad('Pick a customer.');
  const t = parseTag(b.tag);
  await checkTag(t);
  let unitId = b.unit_id ? Number(b.unit_id) : null;
  let unitText = str(b.unit_text, 200);
  let serial = str(b.serial, 80);
  if (unitId) {
    const u = await db.one('SELECT * FROM units WHERE id=$1 AND customer_id=$2', [unitId, cid]);
    if (!u) throw new Bad('That machine is not on this customer.');
    unitText = unitText || [u.brand, u.model || u.description].filter(Boolean).join(' ');
    serial = serial || u.serial;
    for (const k of ['power', 'bar_size', 'bar_serial', 'bar_pitch', 'bar_gauge', 'battery_serials', 'use_type']) if (b[k] === undefined || b[k] === '') b[k] = u[k];
  } else if (b.save_unit && (unitText || serial)) {
    const x0 = machineExtras(b);
    const u = await db.one('INSERT INTO units(customer_id, brand, model, serial, power, bar_size, bar_serial, battery_serials, use_type) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [cid, str(b.brand, 60), unitText, serial, x0.power, x0.bar_size, x0.bar_serial, x0.battery_serials, x0.use_type]);
    unitId = u.id;
  }
  if (!unitText && !serial) throw new Bad('What machine is it? Type the model or pick one.');
  if (!serial) throw new Bad('Type the serial number. If the machine has none, type NA.');
  if (NO_SERIAL.test(serial)) serial = 'NA';
  const sc = await serialCheck(serial, cid, unitId, null);
  if (sc.open.length && !b.serial_ok) throw new Bad(`Serial ${serial} is already on open repair #${sc.open[0].number} (tag ${sc.open[0].tag_label}, ${sc.open[0].customer_name}). Check the serial, or tick "I checked the serial number" to go ahead anyway.`, 409);
  if (sc.others.length && !b.serial_ok) throw new Bad(`Serial ${serial} is on file for ${sc.others[0].customer_name}. If it was sold, move the machine to this customer first, or tick "I checked the serial number" to go ahead anyway.`, 409);
  const PICKUP = ['', 'pickup', 'deliver', 'both'];
  const techId = b.tech_id ? Number(b.tech_id) : null;
  let w;
  try {
    w = await db.one(
      `INSERT INTO work_orders(tag, tag_prefix, customer_id, unit_id, unit_text, serial, problem, tech_id, promised_on, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, number, tag, ${TAG_LABEL('work_orders')} AS tag_label`,
      [t.tag, t.prefix, cid, unitId, unitText, serial, str(b.problem, 4000), techId, dateOrNull(b.promised_on), req.staff.id]);
    await db.q('UPDATE work_orders SET po_number=$2, pickup=$3, pickup_note=$4, estimate_first=$5, estimate=$6, salesperson_id=$7 WHERE id=$1',
      [w.id, str(b.po_number, 60), PICKUP.includes(b.pickup) ? b.pickup : '', str(b.pickup_note, 300), !!b.estimate_first, numOrNull(b.estimate), b.salesperson_id ? Number(b.salesperson_id) : req.staff.id]);
  } catch (e) {
    if (e.code === '23505') throw new Bad(`Tag ${tagLabel(t)} was just used on another repair. Pick another tag.`, 409);
    throw e;
  }
  const x = machineExtras(b);
  await db.q('UPDATE work_orders SET power=$2, bar_size=$3, bar_serial=$4, battery_serials=$5, hours=$6, use_type=$7, bar_pitch=$8, bar_gauge=$9 WHERE id=$1', [w.id, x.power, x.bar_size, x.bar_serial, x.battery_serials, x.hours, x.use_type, x.bar_pitch, x.bar_gauge]);
  if (unitId) await db.q('UPDATE units SET power=$2, bar_size=$3, bar_serial=$4, battery_serials=$5, use_type=$6, bar_pitch=$7, bar_gauge=$8 WHERE id=$1', [unitId, x.power, x.bar_size, x.bar_serial, x.battery_serials, x.use_type, x.bar_pitch, x.bar_gauge]);
  await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'status','Checked in')", [w.id, req.staff.id]);
  await log(req.staff.id, 'wo_add', `#${w.number} tag ${w.tag_label}`);
  res.json(w);
}));

r.patch('/work-orders/:id', auth.requireRole('tech'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = await db.one('SELECT * FROM work_orders WHERE id=$1', [id]);
  if (!cur) throw new Bad('Repair not found.', 404);
  const b = req.body || {};
  const status = b.status ?? cur.status;
  if (!STATUSES.includes(status)) throw new Bad('Unknown status.');
  const closed = ['picked_up', 'cancelled'];
  if (closed.includes(cur.status) && !closed.includes(status)) {
    // Reopening: the tag may be on another repair by now
    await checkTag({ tag: cur.tag, prefix: cur.tag_prefix }, id);
  }
  if (status === 'cancelled' && cur.status !== 'cancelled' && !['manager', 'owner', 'counter'].includes(req.staff.role)) {
    throw new Bad('Ask the counter or a manager to cancel a repair.', 403);
  }
  const t = b.tag !== undefined ? parseTag(b.tag) : { tag: cur.tag, prefix: cur.tag_prefix };
  if ((t.tag !== cur.tag || t.prefix !== cur.tag_prefix) && !closed.includes(status)) await checkTag(t, id);
  const curLabel = tagLabel({ tag: cur.tag, prefix: cur.tag_prefix });
  const f = {
    tag: t.tag, tag_prefix: t.prefix,
    unit_text: b.unit_text !== undefined ? str(b.unit_text, 200) : cur.unit_text,
    serial: b.serial !== undefined ? str(b.serial, 80) : cur.serial,
    problem: b.problem !== undefined ? str(b.problem, 4000) : cur.problem,
    work_done: b.work_done !== undefined ? str(b.work_done, 4000) : cur.work_done,
    tech_id: b.tech_id !== undefined ? (b.tech_id ? Number(b.tech_id) : null) : cur.tech_id,
    promised_on: b.promised_on !== undefined ? dateOrNull(b.promised_on) : cur.promised_on,
    estimate: b.estimate !== undefined ? numOrNull(b.estimate) : cur.estimate,
    labor_hours: b.labor_hours !== undefined ? Number(b.labor_hours) || 0 : cur.labor_hours
  };
  await db.q('UPDATE work_orders SET po_number=$2, pickup=$3, pickup_note=$4, estimate_first=$5, salesperson_id=$6 WHERE id=$1', [id,
    b.po_number !== undefined ? str(b.po_number, 60) : cur.po_number, b.pickup !== undefined && ['', 'pickup', 'deliver', 'both'].includes(b.pickup) ? b.pickup : cur.pickup,
    b.pickup_note !== undefined ? str(b.pickup_note, 300) : cur.pickup_note, b.estimate_first !== undefined ? !!b.estimate_first : cur.estimate_first,
    b.salesperson_id !== undefined ? (b.salesperson_id ? Number(b.salesperson_id) : null) : cur.salesperson_id]);
  let w;
  try {
    w = await db.one(
      `UPDATE work_orders SET status=$2, tag=$3, unit_text=$4, serial=$5, problem=$6, tech_id=$7, promised_on=$8,
         estimate=$9, labor_hours=$10, tag_prefix=$11, work_done=$12, updated_at=now(),
         closed_at = CASE WHEN $2 IN ('picked_up','cancelled') THEN COALESCE(closed_at, now()) ELSE NULL END
       WHERE id=$1 RETURNING id, number, status, tag, ${TAG_LABEL('work_orders')} AS tag_label`,
      [id, status, f.tag, f.unit_text, f.serial, f.problem, f.tech_id, f.promised_on, f.estimate, f.labor_hours, f.tag_prefix, f.work_done]);
  } catch (e) {
    if (e.code === '23505') throw new Bad(`Tag ${tagLabel(t)} is on another open repair.`, 409);
    throw e;
  }
  const x = machineExtras(b, cur);
  await db.q('UPDATE work_orders SET power=$2, bar_size=$3, bar_serial=$4, battery_serials=$5, hours=$6, use_type=$7, bar_pitch=$8, bar_gauge=$9 WHERE id=$1', [id, x.power, x.bar_size, x.bar_serial, x.battery_serials, x.hours, x.use_type, x.bar_pitch, x.bar_gauge]);
  if (cur.unit_id) await db.q('UPDATE units SET power=$2, bar_size=$3, bar_serial=$4, battery_serials=$5, use_type=$6, bar_pitch=$7, bar_gauge=$8 WHERE id=$1', [cur.unit_id, x.power, x.bar_size, x.bar_serial, x.battery_serials, x.use_type, x.bar_pitch, x.bar_gauge]);
  {
    // Other changes go in the repair's history too (what it was and what it is now)
    const now = await db.one('SELECT * FROM work_orders WHERE id=$1', [id]);
    const sv = v => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null || v === '' ? '(blank)' : String(v).replace(/\.0+$/, ''));
    const NAMES = { unit_text: 'Machine', serial: 'Serial', problem: 'Problem', work_done: 'Work done', promised_on: 'Promised date', estimate: 'Estimate', po_number: 'PO number', pickup: 'Pickup/delivery', pickup_note: 'Pickup note' };
    for (const [k, label] of Object.entries(NAMES)) {
      if (sv(cur[k]) !== sv(now[k])) await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'edit',$3)", [id, req.staff.id, `${label} changed from "${sv(cur[k]).slice(0, 200)}" to "${sv(now[k]).slice(0, 200)}"`]);
    }
    if ((cur.salesperson_id || null) !== (now.salesperson_id || null)) {
      const sp = now.salesperson_id ? await db.one('SELECT name FROM staff WHERE id=$1', [now.salesperson_id]) : null;
      await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'edit',$3)", [id, req.staff.id, sp ? `Salesperson: ${sp.name}` : 'Salesperson removed']);
    }
  }
  if (status !== cur.status) {
    await db.tx(c => repairStock.settleWarranty(c, id, req.staff.id));
    await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'status',$3)",
      [id, req.staff.id, STATUS_NAMES[status] + (status === 'picked_up' ? ` (tag ${curLabel} is free again)` : '')]);
  }
  if (f.tech_id !== cur.tech_id) {
    const t = f.tech_id ? await db.one('SELECT name FROM staff WHERE id=$1', [f.tech_id]) : null;
    await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'tech',$3)",
      [id, req.staff.id, t ? `Assigned to ${t.name}` : 'Tech removed']);
  }
  res.json(w);
}));

r.post('/work-orders/:id/notes', auth.requireRole('tech'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const text = str((req.body || {}).text, 4000);
  if (!text) throw new Bad('Type a note.');
  if (!(await db.one('SELECT id FROM work_orders WHERE id=$1', [id]))) throw new Bad('Repair not found.', 404);
  await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [id, req.staff.id, text]);
  await db.q('UPDATE work_orders SET updated_at=now() WHERE id=$1', [id]);
  res.json({ ok: true });
}));

r.post('/work-orders/:id/lines', auth.requireRole('tech'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const b = req.body || {};
  if (!(await db.one('SELECT id FROM work_orders WHERE id=$1', [id]))) throw new Bad('Repair not found.', 404);
  const kind = ['part', 'labor', 'service'].includes(b.kind) ? b.kind : 'part';
  const desc = str(b.description, 300);
  const pn = str(b.part_no, 60);
  if (!desc && !pn) throw new Bad('Type the part number or a description.');
  // A part we stock: its description and list price fill in when they are left blank, and it comes out of stock later
  let it = null;
  if (kind === 'part') {
    if (Number(b.item_id)) it = await db.one("SELECT * FROM items WHERE id=$1 AND active AND category IN ('part','accessory')", [Number(b.item_id)]);
    if (!it && pn) it = await repairStock.findPart({ query: db.q }, pn);
    if (!it && !desc) throw new Bad(`"${pn}" isn't in inventory. Type a description and price to add it anyway.`);
  }
  const blankPrice = b.price === undefined || b.price === null || String(b.price).trim() === '';
  const l = await db.one(
    `INSERT INTO wo_lines(wo_id, kind, part_no, description, qty, price, warranty, item_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [id, kind, it?.part_no || pn, desc || (it ? [it.brand, it.description].filter(Boolean).join(' ').slice(0, 300) : ''), Number(b.qty) || 1,
      it && blankPrice ? it.list_price : Number(b.price) || 0, !!b.warranty, it?.id || null]);
  await db.q('UPDATE work_orders SET updated_at=now() WHERE id=$1', [id]);
  res.json(l);
}));

// Labor from the timer: only a manager can change its hours or price, or remove it
async function timerLineGuard(req, lineId, changingTime) {
  if (!changingTime || ['manager', 'owner'].includes(req.staff.role)) return;
  if (await db.one('SELECT 1 FROM labor_timers WHERE line_id=$1 LIMIT 1', [lineId])) throw new Bad('This labor came from the timer. Only a manager can change it.', 403);
}
r.patch('/lines/:id', auth.requireRole('tech'), wrap(async (req, res) => {
  const b = req.body || {};
  await timerLineGuard(req, Number(req.params.id), b.qty !== undefined || b.price !== undefined);
  if (['manager', 'owner'].includes(req.staff.role) && b.qty !== undefined && (await db.one('SELECT 1 FROM labor_timers WHERE line_id=$1 LIMIT 1', [Number(req.params.id)]))) {
    await log(req.staff.id, 'timer_hours_changed', `labor line ${req.params.id} hours set to ${b.qty}`);
  }
  const l = await db.one(
    'UPDATE wo_lines SET warranty = COALESCE($2, warranty), qty = COALESCE($3, qty), price = COALESCE($4, price) WHERE id=$1 RETURNING *',
    [Number(req.params.id), b.warranty === undefined ? null : !!b.warranty, numOrNull(b.qty), numOrNull(b.price)]);
  if (!l) throw new Bad('Not found.', 404);
  // A warranty part already out of stock: keep the stock right when its line changes
  if (Number(l.stock_out)) await db.tx(c => repairStock.settleWarranty(c, l.wo_id, req.staff.id));
  res.json(l);
}));

// Billed hours on a labor line can differ from the time on the clock (flat rate). Counter and managers set it; the clock time stays as it ran.
r.post('/lines/:id/billed', wrap(async (req, res) => {
  if (!['counter', 'manager', 'owner'].includes(req.staff.role)) throw new Bad('Ask the counter or a manager to change the billed hours.', 403);
  const l = await db.one("SELECT l.*, w.number FROM wo_lines l JOIN work_orders w ON w.id = l.wo_id WHERE l.id=$1 AND l.kind='labor'", [Number(req.params.id)]);
  if (!l) throw new Bad('Labor line not found.', 404);
  const h = Number((req.body || {}).qty);
  if (!(h >= 0 && h <= 200)) throw new Bad('Type the hours to bill, like 1.5.');
  await db.q('UPDATE wo_lines SET qty=$2 WHERE id=$1', [l.id, Math.round(h * 100) / 100]);
  await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [l.wo_id, req.staff.id, `Billed hours on "${l.description}": ${Number(l.qty)} → ${h}`]);
  await log(req.staff.id, 'labor_billed', `#${l.number} ${l.description}: ${Number(l.qty)} → ${h} h`);
  res.json({ ok: true });
}));

r.delete('/lines/:id', auth.requireRole('tech'), wrap(async (req, res) => {
  await timerLineGuard(req, Number(req.params.id), true);
  await db.tx(async c => {
    const l = (await c.query('SELECT * FROM wo_lines WHERE id=$1 FOR UPDATE', [Number(req.params.id)])).rows[0];
    if (!l) return;
    await repairStock.takeOut(c, l, 0, 'Taken off the repair', req.staff.id);
    await c.query('DELETE FROM wo_lines WHERE id=$1', [l.id]);
  });
  res.json({ ok: true });
}));

// ---------- Warranty claims ----------

const CLAIM_COLS = `k.*, c.name AS customer_name, w.number AS wo_number, ${TAG_LABEL('w')} AS wo_tag`;
const CLAIM_FROM = `FROM warranty_claims k LEFT JOIN customers c ON c.id = k.customer_id LEFT JOIN work_orders w ON w.id = k.wo_id`;

r.get('/claims', wrap(async (req, res) => {
  const st = req.query.status;
  const rows = CLAIM_STATUSES.includes(st)
    ? await db.all(`SELECT ${CLAIM_COLS} ${CLAIM_FROM} WHERE k.status = $1 ORDER BY k.created_at DESC LIMIT 500`, [st])
    : await db.all(`SELECT ${CLAIM_COLS} ${CLAIM_FROM} ORDER BY (k.status IN ('draft','submitted')) DESC, k.created_at DESC LIMIT 500`);
  res.json(rows);
}));

r.get('/claims/:id', wrap(async (req, res) => {
  const k = await db.one(`SELECT ${CLAIM_COLS} ${CLAIM_FROM} WHERE k.id = $1`, [Number(req.params.id)]);
  if (!k) throw new Bad('Claim not found.', 404);
  res.json(k);
}));

function claimFields(b, cur = {}) {
  const pick = (k, max) => (b[k] !== undefined ? str(b[k], max) : cur[k] ?? '');
  const d = k => (b[k] !== undefined ? dateOrNull(b[k]) : cur[k] ?? null);
  const n = (k, dflt) => (b[k] !== undefined ? numOrNull(b[k]) ?? dflt : cur[k] ?? dflt);
  const status = b.status ?? cur.status ?? 'draft';
  if (!CLAIM_STATUSES.includes(status)) throw new Bad('Unknown claim status.');
  return {
    brand: pick('brand', 60), model: pick('model', 120), serial: pick('serial', 80),
    purchased_on: d('purchased_on'), failed_on: d('failed_on'),
    complaint: pick('complaint', 4000), cause: pick('cause', 4000), correction: pick('correction', 4000),
    parts: pick('parts', 4000), labor_hours: n('labor_hours', 0), amount: n('amount', 0),
    status, claim_ref: pick('claim_ref', 80), submitted_on: d('submitted_on'), paid_on: d('paid_on'),
    paid_amount: b.paid_amount !== undefined ? numOrNull(b.paid_amount) : cur.paid_amount ?? null,
    notes: pick('notes', 4000)
  };
}

// Start a claim, filled in from a repair when wo_id is given
r.post('/claims', auth.requireRole('tech'), wrap(async (req, res) => {
  const b = req.body || {};
  let pre = {};
  let woId = null, custId = b.customer_id ? Number(b.customer_id) : null, unitId = null;
  if (b.wo_id) {
    const w = await db.one(`SELECT ${WO_COLS} ${WO_FROM} WHERE w.id=$1`, [Number(b.wo_id)]);
    if (!w) throw new Bad('Repair not found.', 404);
    woId = w.id; custId = w.customer_id; unitId = w.unit_id;
    const u = w.unit_id ? await db.one('SELECT * FROM units WHERE id=$1', [w.unit_id]) : null;
    const lines = await db.all("SELECT * FROM wo_lines WHERE wo_id=$1 AND warranty ORDER BY id", [w.id]);
    const parts = lines.filter(l => l.kind === 'part');
    const rate = (await db.one("SELECT value FROM settings WHERE key='warranty_labor_rate'"))?.value || 0;
    const hours = lines.filter(l => l.kind === 'labor').reduce((s, l) => s + Number(l.qty), 0);
    pre = {
      brand: u?.brand || '', model: u?.model || w.unit_text, serial: w.serial || u?.serial || '',
      purchased_on: u?.purchased_on || null, complaint: w.problem,
      notes: [w.hours && `Hour meter: ${w.hours}`, w.use_type && `Use: ${w.use_type === 'commercial' ? 'Commercial' : 'Homeowner'}`,
        w.power && `Power: ${w.power}`, w.bar_size && `Bar: ${w.bar_size} in${w.bar_pitch ? ', ' + w.bar_pitch.replace('LP', ' low profile') + ' pitch' : ''}${w.bar_gauge ? ', ' + w.bar_gauge + ' gauge' : ''}${w.bar_serial ? ', serial ' + w.bar_serial : ''}`,
        w.battery_serials && `Battery serials: ${w.battery_serials.split('\n').join(', ')}`].filter(Boolean).join('\n'),
      parts: parts.map(l => `${l.part_no ? l.part_no + ' ' : ''}${l.description} x${l.qty}`).join('\n'),
      labor_hours: hours,
      amount: Math.round((parts.reduce((s, l) => s + l.qty * l.price, 0) + hours * Number(rate)) * 100) / 100
    };
  }
  const f = claimFields({ ...pre, ...b });
  const k = await db.one(
    `INSERT INTO warranty_claims(wo_id, customer_id, unit_id, brand, model, serial, purchased_on, failed_on, complaint, cause,
       correction, parts, labor_hours, amount, status, claim_ref, submitted_on, paid_on, paid_amount, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id, number`,
    [woId, custId, unitId, f.brand, f.model, f.serial, f.purchased_on, f.failed_on, f.complaint, f.cause, f.correction,
      f.parts, f.labor_hours, f.amount, f.status, f.claim_ref, f.submitted_on, f.paid_on, f.paid_amount, f.notes, req.staff.id]);
  if (woId) await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [woId, req.staff.id, `Warranty claim W-${k.number} started`]);
  await log(req.staff.id, 'claim_add', `W-${k.number}`);
  res.json(k);
}));

r.patch('/claims/:id', auth.requireRole('tech'), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const cur = await db.one('SELECT * FROM warranty_claims WHERE id=$1', [id]);
  if (!cur) throw new Bad('Claim not found.', 404);
  const b = { ...(req.body || {}) };
  const today = new Date().toISOString().slice(0, 10);
  if (b.status === 'submitted' && !cur.submitted_on && b.submitted_on === undefined) b.submitted_on = today;
  if (b.status === 'paid' && !cur.paid_on && b.paid_on === undefined) b.paid_on = today;
  const f = claimFields(b, cur);
  const k = await db.one(
    `UPDATE warranty_claims SET brand=$2, model=$3, serial=$4, purchased_on=$5, failed_on=$6, complaint=$7, cause=$8,
       correction=$9, parts=$10, labor_hours=$11, amount=$12, status=$13, claim_ref=$14, submitted_on=$15, paid_on=$16,
       paid_amount=$17, notes=$18, updated_at=now() WHERE id=$1 RETURNING id, number, status`,
    [id, f.brand, f.model, f.serial, f.purchased_on, f.failed_on, f.complaint, f.cause, f.correction, f.parts,
      f.labor_hours, f.amount, f.status, f.claim_ref, f.submitted_on, f.paid_on, f.paid_amount, f.notes]);
  if (f.status !== cur.status && cur.wo_id) {
    await db.q("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)",
      [cur.wo_id, req.staff.id, `Warranty claim W-${k.number}: ${{ draft: 'to submit', submitted: 'submitted', paid: 'paid', denied: 'denied' }[f.status]}`]);
  }
  await log(req.staff.id, 'claim_edit', `W-${k.number} ${f.status}`);
  res.json(k);
}));

// ---------- Settings ----------

r.get('/settings', wrap(async (_req, res) => {
  const rows = await db.all('SELECT key, value FROM settings');
  res.json(Object.fromEntries(rows.map(x => [x.key, x.value])));
}));

const SETTING_KEYS = ['shop', 'tags', 'warranty_sites', 'warranty_labor_rate', 'report_emails', 'idle_lock_minutes', 'sales_tax_rate', 'drawer_float', 'lenders', 'card_processor', 'statement_defaults', 'receipt_defaults', 'card_fee_percent', 'card_fee_over', 'used_labor_rate', 'shop_labor_rate'];
r.put('/settings', auth.requireRole('manager'), wrap(async (req, res) => {
  const b = req.body || {};
  for (const key of Object.keys(b)) {
    if (!SETTING_KEYS.includes(key)) throw new Bad(`Unknown setting ${key}.`);
    let v = b[key];
    if (key === 'tags') {
      const min = Number(v.min), max = Number(v.max);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > 9999 || min >= max) throw new Bad('Tag numbers must be 0 to 9999, lowest first.');
      v = { min, max };
    }
    if (key === 'report_emails') {
      v = (Array.isArray(v) ? v : []).map(e => str(e, 200)).filter(Boolean);
      if (v.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) throw new Bad('One of the email addresses does not look right.');
    }
    if (key === 'warranty_sites') {
      v = Object.fromEntries(Object.entries(v || {}).map(([k2, u]) => [str(k2, 40), str(u, 300)]).filter(([k2]) => k2));
      for (const u of Object.values(v)) if (u && !/^https:\/\//i.test(u)) throw new Bad('Website addresses must start with https://');
    }
    if (key === 'warranty_labor_rate' || key === 'used_labor_rate' || key === 'shop_labor_rate' || key === 'idle_lock_minutes' || key === 'drawer_float') v = Math.max(0, Number(v) || 0);
    if (key === 'sales_tax_rate') { v = Number(v); if (!(v >= 0 && v < 20)) throw new Bad('Sales tax rate looks wrong. Type it as a percent, like 8.25.'); }
    if (key === 'card_processor') v = str(v, 40);
    if (key === 'card_fee_percent') { v = Number(v); if (!(v >= 0 && v <= 4)) throw new Bad('Card fee must be between 0 and 4 percent.'); }
    if (key === 'card_fee_over') v = Math.max(0, Number(v) || 0);
    if (key === 'statement_defaults' || key === 'receipt_defaults') v = { print: !!(v && v.print), text: !!(v && v.text), email: !!(v && v.email) };
    if (key === 'lenders') v = (Array.isArray(v) ? v : []).map(x => str(x, 80)).filter(Boolean);
    await db.q('INSERT INTO settings(key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(v)]);
  }
  await log(req.staff.id, 'settings', Object.keys(b).join(', '));
  const rows = await db.all('SELECT key, value FROM settings');
  res.json(Object.fromEntries(rows.map(x => [x.key, x.value])));
}));

// ---------- Flyntlok import (owner and manager) ----------

// Excel files on the Flyntlok import page are read as if they were CSV
r.use('/import', async (req, res, next) => {
  if (req.method !== 'POST' || !req.body || !req.body.xlsx) return next();
  try { req.body.csv = await require('./xlsx').xlsxToCsv(Buffer.from(String(req.body.xlsx), 'base64')); next(); }
  catch { res.status(400).json({ error: 'Could not read that Excel file. Save it as CSV and try again.' }); }
});


r.post('/import/customers', auth.requireRole('manager'), express.json({ limit: '30mb' }), wrap(async (req, res) => {
  const { csv, commit } = req.body || {};
  const parsed = fl.customersFrom(csv);
  if (!parsed.mapped.includes('name') && !parsed.mapped.includes('first') && !parsed.mapped.includes('company')) {
    throw new Bad('Could not find a name column. The first row of the file should be the column names.');
  }
  const result = { columns_found: parsed.mapped, headers: parsed.headers, rows: parsed.customers.length, problems: parsed.problems.slice(0, 200), added: 0, updated: 0, skipped: 0 };
  // Look for phone numbers that would land on two customers
  const seen = new Map();
  for (const c of parsed.customers) {
    c.phones = c.phones.filter(p => {
      if (seen.has(p)) { result.problems.push({ line: c.line, problem: `${fmtPhone(p)} is also on line ${seen.get(p)}; left off this one` }); return false; }
      seen.set(p, c.line); return true;
    }).slice(0, 3);
  }
  result.sample = parsed.customers.slice(0, 5);
  if (!commit) return res.json(result);
  await db.tx(async c => {
    for (const cu of parsed.customers) {
      let id = null;
      if (cu.flyntlok_id) id = (await c.query('SELECT id FROM customers WHERE flyntlok_id=$1', [cu.flyntlok_id])).rows[0]?.id;
      if (!id && cu.phones.length) id = (await c.query('SELECT customer_id AS id FROM customer_phones WHERE phone = ANY($1) LIMIT 1', [cu.phones])).rows[0]?.id;
      const contact = cu.phones.length ? 'text' : cu.email ? 'email' : 'call';
      if (id) {
        await c.query(
          `UPDATE customers SET name=$2, company=COALESCE(NULLIF($3,''),company), email=COALESCE(NULLIF($4,''),email),
             address=COALESCE(NULLIF($5,''),address), ag_number=COALESCE(NULLIF($6,''),ag_number), ag_expires=COALESCE($7,ag_expires),
             flyntlok_id=COALESCE(flyntlok_id,$8), updated_at=now() WHERE id=$1`,
          [id, cu.name, cu.company, cu.email, cu.address, cu.ag_number, cu.ag_expires, cu.flyntlok_id]);
        result.updated++;
      } else {
        id = (await c.query(
          `INSERT INTO customers(name, company, email, address, notes, contact_pref, ag_number, ag_expires, flyntlok_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
          [cu.name, cu.company, cu.email, cu.address, cu.notes, contact, cu.ag_number, cu.ag_expires, cu.flyntlok_id])).rows[0].id;
        result.added++;
      }
      const have = (await c.query('SELECT phone, customer_id FROM customer_phones WHERE phone = ANY($1)', [cu.phones])).rows;
      let count = Number((await c.query('SELECT count(*) FROM customer_phones WHERE customer_id=$1', [id])).rows[0].count);
      for (const p of cu.phones) {
        const h = have.find(x => x.phone === p);
        if (h) { if (h.customer_id !== id) result.problems.push({ line: cu.line, problem: `${fmtPhone(p)} is already on another customer; left off` }); continue; }
        if (count >= 3) break;
        await c.query('INSERT INTO customer_phones(customer_id, phone, label, position) VALUES ($1,$2,$3,$4)', [id, p, count === 0 ? 'Cell' : 'Other', count + 1]);
        count++;
      }
    }
  });
  await log(req.staff.id, 'import_customers', `${result.added} added, ${result.updated} updated`);
  res.json(result);
}));

const unitExtra = u => [u.received_on, u.source, u.year, u.cost, u.sold_price, u.counter_person, u.invoice_no, u.classification, u.condition, u.notes];
r.post('/import/units', auth.requireRole('manager'), express.json({ limit: '30mb' }), wrap(async (req, res) => {
  const { csv, commit } = req.body || {};
  const parsed = fl.unitsFrom(csv);
  const result = { columns_found: parsed.mapped, headers: parsed.headers, rows: parsed.units.length, problems: parsed.problems.slice(0, 200), added: 0, updated: 0, skipped: 0, sample: parsed.units.slice(0, 5) };
  if (!parsed.mapped.includes('customer_id') && !parsed.mapped.includes('phone') && !parsed.mapped.includes('customer_name')) {
    throw new Bad('Could not find a customer number, phone or customer name column to match each machine to its owner.');
  }
  if (!commit) return res.json(result);
  const byName = new Map();
  for (const x of await db.all('SELECT id, lower(name) AS n FROM customers')) byName.set(x.n, byName.has(x.n) ? null : x.id);
  await db.tx(async c => {
    for (const u of parsed.units) {
      let cid = null;
      if (u.customer_ref) cid = (await c.query('SELECT id FROM customers WHERE flyntlok_id=$1', [u.customer_ref])).rows[0]?.id;
      if (!cid && u.phone) cid = (await c.query('SELECT customer_id AS id FROM customer_phones WHERE phone=$1', [u.phone])).rows[0]?.id;
      if (!cid && u.customer_name) {
        cid = byName.get(u.customer_name.toLowerCase()) || null;
        if (byName.get(u.customer_name.toLowerCase()) === null) { result.skipped++; result.problems.push({ line: u.line, problem: `Two customers are named ${u.customer_name}; add a customer number or phone to the file` }); continue; }
      }
      if (!cid) { result.skipped++; result.problems.push({ line: u.line, problem: `No matching customer${u.customer_name ? ' named ' + u.customer_name : ''}; import customers first` }); continue; }
      let id = null;
      if (u.flyntlok_id) id = (await c.query('SELECT id FROM units WHERE flyntlok_id=$1', [u.flyntlok_id])).rows[0]?.id;
      if (!id && u.serial) id = (await c.query('SELECT id FROM units WHERE customer_id=$1 AND lower(serial)=lower($2)', [cid, u.serial])).rows[0]?.id;
      if (!id && u.serial && (await c.query('SELECT 1 FROM units x WHERE lower(x.serial)=lower($1) AND EXISTS (SELECT 1 FROM unit_transfers t WHERE t.unit_id=x.id)', [u.serial])).rows.length) {
        result.skipped++; result.problems.push({ line: u.line, problem: `Serial ${u.serial} was moved to a new owner here; left as is` }); continue;
      }
      if (id) {
        await c.query(
          `UPDATE units SET customer_id=CASE WHEN EXISTS (SELECT 1 FROM unit_transfers t WHERE t.unit_id=$1) THEN customer_id ELSE $2 END, brand=COALESCE(NULLIF($3,''),brand), model=COALESCE(NULLIF($4,''),model),
             description=COALESCE(NULLIF($5,''),description), serial=COALESCE(NULLIF($6,''),serial),
             purchased_on=COALESCE($7,purchased_on), warranty_until=COALESCE($8,warranty_until), flyntlok_id=COALESCE(flyntlok_id,$9),
             received_on=COALESCE($10,received_on), source=COALESCE(NULLIF($11,''),source), year=COALESCE(NULLIF($12,''),year),
             cost=COALESCE($13,cost), sold_price=COALESCE($14,sold_price), counter_person=COALESCE(NULLIF($15,''),counter_person),
             invoice_no=COALESCE(NULLIF($16,''),invoice_no), classification=COALESCE(NULLIF($17,''),classification), condition=$18,
             notes=CASE WHEN notes = '' THEN $19 ELSE notes END
           WHERE id=$1`,
          [id, cid, u.brand, u.model, u.description, u.serial, u.purchased_on, u.warranty_until, u.flyntlok_id, ...unitExtra(u)]);
        result.updated++;
      } else {
        await c.query(
          `INSERT INTO units(customer_id, brand, model, description, serial, purchased_on, warranty_until, flyntlok_id,
             received_on, source, year, cost, sold_price, counter_person, invoice_no, classification, condition, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
          [cid, u.brand, u.model, u.description, u.serial, u.purchased_on, u.warranty_until, u.flyntlok_id, ...unitExtra(u)]);
        result.added++;
      }
    }
  });
  result.problems = result.problems.slice(0, 300);
  await log(req.staff.id, 'import_units', `${result.added} added, ${result.updated} updated, ${result.skipped} skipped`);
  res.json(result);
}));

// ---------- Owner: full download of the data (a backup you keep) ----------

r.get('/export', auth.requireRole('owner'), wrap(async (req, res) => {
  const out = {
    exported_at: new Date().toISOString(),
    customers: await db.all('SELECT id, name, company, email, address, contact_pref, notes, ag_number, ag_expires, flyntlok_id, created_at FROM customers ORDER BY id'),
    phones: await db.all('SELECT customer_id, phone, label, position FROM customer_phones ORDER BY customer_id, position'),
    units: await db.all('SELECT * FROM units ORDER BY id'),
    work_orders: await db.all('SELECT * FROM work_orders ORDER BY id'),
    wo_lines: await db.all('SELECT * FROM wo_lines ORDER BY id'),
    wo_events: await db.all('SELECT * FROM wo_events ORDER BY id'),
    warranty_claims: await db.all('SELECT * FROM warranty_claims ORDER BY id'),
    items: await db.all('SELECT * FROM items ORDER BY id'),
    sales: await db.all('SELECT id, number, customer_id, wo_id, status, tax_mode, tax_rate, ag_number, ag_expired_ok, exempt_note, notes, subtotal, taxable_sub, tax, total, created_by, created_at, paid_at, voided_at, void_reason, signed_name, signed_at FROM sales ORDER BY id'),
    sale_lines: await db.all('SELECT * FROM sale_lines ORDER BY id'),
    payments: await db.all('SELECT * FROM payments ORDER BY id'),
    day_closes: await db.all('SELECT * FROM day_closes ORDER BY id'),
    deposits: await db.all('SELECT * FROM deposits ORDER BY id'),
    special_orders: await db.all('SELECT * FROM special_orders ORDER BY id'),
    special_order_events: await db.all('SELECT * FROM special_order_events ORDER BY id'),
    settings: await db.all('SELECT * FROM settings')
  };
  await log(req.staff.id, 'export');
  res.setHeader('Content-Disposition', `attachment; filename="brenham-repair-backup-${out.exported_at.slice(0, 10)}.json"`);
  res.json(out);
}));

// Practice copy only: anyone signed in can wipe it back to the sample data
r.post('/practice/reset', wrap(async (req, res) => {
  if (!db.SANDBOX) throw new Bad('This is the real shop system. It cannot be reset.', 403);
  await db.resetPractice();
  res.setHeader('Set-Cookie', 'br_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
  res.json({ ok: true });
}));

r.get('/audit', auth.requireRole('manager'), wrap(async (_req, res) => {
  res.json(await db.all(
    `SELECT a.*, s.name AS staff_name FROM audit_log a LEFT JOIN staff s ON s.id = a.staff_id ORDER BY a.at DESC LIMIT 300`));
}));

r.use(require('./orders')({ Bad, wrap, str, log, dateOrNull }));
r.use(require('./modelparts')({ Bad, wrap, str, log }));
r.use(require('./used')({ Bad, wrap, str, log, dateOrNull }));
r.use(require('./history')({ Bad, wrap, log }));
r.use(require('./timers')({ Bad, wrap, str, log }));
r.use(require('./reports')({ Bad, wrap, dateOrNull }));
r.use(require('./rentals')({ Bad, wrap, str, log, dateOrNull }));
r.use(require('./purchasing')({ Bad, wrap, str, log }));
r.use(require('./inventory')({ Bad, wrap, str, log }));
r.use(require('./sales')({ Bad, wrap, str, log, numOrNull, dateOrNull }));

// Errors: friendly message for expected problems, plain "something went wrong" otherwise
r.use((err, _req, res, _next) => {
  if (err instanceof Bad) return res.status(err.status).json({ error: err.message });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That file is too big.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Try again; if it keeps happening, tell the manager.' });
});

module.exports = r;
