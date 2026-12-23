'use strict';
// Demo and rental units: the board, checking a unit out and back in, its trip log, the wait list,
// and bringing in the shop's demo-mower workbook (a summary sheet plus one "Tag #N" sheet per unit).
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const RETURN = { good: 'Good', service: 'Service Needed', repair: 'Repair Needed', other: 'Other' };
const BILLING = { paid: 'Paid', unpaid: 'Un-paid', no_charge: 'No Charge' };
const REPAIR = { awaiting: 'Awaiting Start', progress: 'In-Progress', complete: 'Complete' };
// Roles for trip rows. The four colors staff used by hand in the demo workbook come in as Role 1 to Role 4.
const DEFAULT_ROLES = [
  { k: 'r1', name: 'Role 1', color: '#EA9999' }, { k: 'r2', name: 'Role 2', color: '#F4CCCC' },
  { k: 'r3', name: 'Role 3', color: '#FFF2CC' }, { k: 'r4', name: 'Role 4', color: '#D9EAD3' }];
const FILL_ROLE = { EA9999: 'r1', F4CCCC: 'r2', FFF2CC: 'r3', D9EAD3: 'r4' };
const HEX = /^#[0-9A-Fa-f]{6}$/;
const STATUS = { available: 'Available', reserved: 'Reserved', out: 'Out', shop: 'REPAIR' };

// ---------- Reading the workbook (no database here, so it can be tested on its own) ----------
const clean = v => (v == null ? '' : String(v).replace(/\s+/g, ' ').trim());
const low = v => clean(v).toLowerCase();
function dateOf(v) {
  if (v instanceof Date && !isNaN(v)) return v.toISOString().slice(0, 10);
  const s = clean(v);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m && +m[3] >= 2000 && +m[3] <= 2100 && +m[1] <= 12 && +m[2] <= 31) return `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null; // "NA", "0p", "6/3/0225" and the like: left blank rather than guessed
}
function hoursOf(v) {
  if (typeof v === 'number') return isFinite(v) && v >= 0 && v < 100000 ? Math.round(v * 10) / 10 : null;
  const m = clean(v).match(/^\d+(\.\d+)?$/);
  return m ? Math.round(Number(m[0]) * 10) / 10 : null;
}
function returnOf(v) {
  const s = low(v);
  if (!s) return null;
  if (s.startsWith('good')) return 'good';
  if (s.includes('service')) return 'service';
  if (s.includes('repair')) return 'repair';
  return 'other';
}
function billingOf(v) {
  const s = low(v);
  if (/no\s*charge|n\/c|free/.test(s)) return 'no_charge';
  if (/un-?\s*paid|owe|charge|bill/.test(s)) return 'unpaid';
  if (/paid|invoic/.test(s)) return 'paid';
  return 'no_charge';
}
function repairOf(v) {
  const s = low(v);
  if (/await|start/.test(s)) return 'awaiting';
  if (/progress/.test(s)) return 'progress';
  if (/complete|done/.test(s)) return 'complete';
  return '';
}
const col = (hdr, ...names) => hdr.findIndex(h => names.some(n => low(h).startsWith(n)));

function parseDemoWorkbook(sheets, fills = {}) {
  const units = new Map();
  const problems = [];
  const unit = tag => {
    if (!units.has(tag)) units.set(tag, { tag, kind: 'mower', description: '', model_no: '', serial: '', owner: 'demo', status: 'available', repair_status: '', hours: null, swap_at: null, notes: [], current: null, waits: [], trips: [] });
    return units.get(tag);
  };

  for (const { sheet, data } of sheets) {
    const rows = (data || []).map(r => (r || []).map(c => (c instanceof Date ? c : c == null ? null : typeof c === 'number' ? c : String(c))));
    const tagSheet = clean(sheet).match(/^tag\s*#?\s*(\d+)/i);
    if (tagSheet) {
      // One unit's trip log. Above the headings: model, serial and notes.
      const u = unit('#' + tagSheet[1]);
      const h = rows.findIndex(r => r.some(c => low(c) === 'name') && r.some(c => low(c).startsWith('date out')));
      if (h < 0) { problems.push(`${sheet}: could not find the NAME / DATE OUT headings.`); continue; }
      const top = rows.slice(0, h).flat().map(clean).filter(Boolean);
      for (const t of top) {
        const swap = t.match(/swap.*?(\d+)\s*h/i);
        if (swap) { u.swap_at = Number(swap[1]); u.notes.push(t); continue; }
        if (/owned|rental/i.test(t)) { u.owner = /rental/i.test(t) ? 'rental' : u.owner; u.notes.push(t); continue; }
        if (!u.model_no && !/^\(/.test(t)) { u.model_no = t; continue; }
        if (!u.serial && !/^\(/.test(t) && !/\s{2,}/.test(t)) { u.serial = t.replace(/^s\s*#\s*/i, ''); continue; }
        u.notes.push(t);
      }
      const hdr = rows[h];
      const c = { name: col(hdr, 'name'), ret: col(hdr, 'return status'), out: col(hdr, 'date out'), in: col(hdr, 'date in'), hout: col(hdr, 'hours out'), hin: col(hdr, 'hours in'), inv: col(hdr, 'inoice', 'invoice'), notes: col(hdr, 'notes'), swapped: col(hdr, 'unit model') };
      const g = (r, k) => (c[k] >= 0 ? r[c[k]] : null);
      const sheetFills = fills[sheet] || {};
      for (const [i, r] of rows.slice(h + 1).entries()) {
        const t = { role: FILL_ROLE[sheetFills[h + 2 + i]] || '', renter_name: clean(g(r, 'name')), return_status: returnOf(g(r, 'ret')), out_on: dateOf(g(r, 'out')), in_on: dateOf(g(r, 'in')),
          hours_out: hoursOf(g(r, 'hout')), hours_in: hoursOf(g(r, 'hin')), invoice_no: clean(g(r, 'inv')).replace(/\.0$/, ''),
          notes: clean(g(r, 'notes')), end_unit: clean(g(r, 'swapped')) };
        if (!t.renter_name && !t.out_on && !t.in_on && t.hours_out == null && t.hours_in == null && !t.notes && !t.end_unit) continue;
        u.trips.push(t);
      }
      continue;
    }
    // A summary sheet: one row per unit, "#1" in the first column, and a Status column
    const h = rows.findIndex(r => r.some(c => low(c) === 'status') && r.some(c => low(c).startsWith('renter')));
    if (h < 0) continue;
    const hdr = rows[h];
    const c = { model: col(hdr, 'model'), serial: col(hdr, 'serial'), status: col(hdr, 'status'), renter: col(hdr, 'renter'), out: col(hdr, 'date out'), in: col(hdr, 'date in'),
      hours: col(hdr, 'hours'), billing: col(hdr, 'billing'), repair: col(hdr, 'repair'), wait: col(hdr, 'wait') };
    const g = (r, k) => (c[k] >= 0 ? r[c[k]] : null);
    const handheld = c.model >= 0; // e.g. "DEMO 2-STROKE": MODEL and Serial# columns, no tag numbers
    let n = 0;
    for (const r of rows.slice(h + 1)) {
      if (!r.some(x => clean(x))) continue;
      n++;
      let u;
      if (handheld) {
        if (!clean(g(r, 'model')) && !clean(g(r, 'serial'))) continue;
        u = unit(`${clean(sheet).replace(/^demo\s*/i, '') || 'Handheld'} ${n}`);
        u.kind = 'handheld'; u.model_no = clean(g(r, 'model')); u.serial = clean(g(r, 'serial'));
        u.description = clean(g(r, 'model'));
      } else {
        const tag = clean(r[0]).match(/^#?\s*(\d+)$/);
        if (!tag) continue;
        u = unit('#' + tag[1]);
        u.description = clean(r[1]);
        if (/\(brc\)/i.test(u.description)) u.owner = 'rental';
      }
      const st = low(g(r, 'status'));
      u.status = st.startsWith('out') ? 'out' : st.startsWith('reserv') ? 'reserved' : /shop|repair|service/.test(st) ? 'shop' : 'available';
      if (hoursOf(g(r, 'hours')) != null) u.hours = hoursOf(g(r, 'hours'));
      if (clean(g(r, 'repair'))) { u.repair_status = repairOf(g(r, 'repair')); if (!u.repair_status) u.notes.push('Repair status: ' + clean(g(r, 'repair'))); }
      if (u.status === 'out') u.current = { renter_name: clean(g(r, 'renter')), out_on: dateOf(g(r, 'out')), hours_out: hoursOf(g(r, 'hours')), billing: billingOf(g(r, 'billing')) };
      for (const w of clean(g(r, 'wait')).split(/\s*[,;]\s*/).filter(Boolean)) u.waits.push(w);
    }
  }

  for (const u of units.values()) {
    if (u.hours == null) { const hs = u.trips.map(t => t.hours_in ?? t.hours_out).filter(x => x != null); if (hs.length) u.hours = hs[hs.length - 1]; }
    u.notes = [...new Set(u.notes)].join(' · ');
    // Out now: the last trip that never came back is the open one; otherwise start one from the summary
    if (u.status === 'out') {
      const last = u.trips[u.trips.length - 1];
      if (last && !last.in_on) { last.open = true; if (u.current?.billing) last.billing = u.current.billing; if (!last.renter_name && u.current?.renter_name) last.renter_name = u.current.renter_name; }
      else u.trips.push({ ...(u.current || {}), open: true, renter_name: u.current?.renter_name || '', notes: '' });
    }
    delete u.current;
  }
  return { units: [...units.values()].sort((a, b) => a.tag.localeCompare(b.tag, 'en', { numeric: true })), problems };
}

// ---------- Routes ----------
module.exports = function rentalRoutes({ Bad, wrap, str, log, dateOrNull }) {
  const r = express.Router();
  const counter = auth.requireRole('counter');
  const manager = auth.requireRole('manager');
  const hrs = (v, label) => {
    if (v === '' || v == null) return null;
    const n = Number(v);
    if (!isFinite(n) || n < 0 || n > 99999) throw new Bad(`${label} must be a number of hours.`);
    return Math.round(n * 10) / 10;
  };
  const UNIT_LIST = `SELECT u.*, t.id AS trip_id, t.renter_name, t.customer_id, c.name AS customer_name, t.out_on, t.hours_out, t.billing,
      (SELECT count(*)::int FROM rental_waits w WHERE w.unit_id = u.id) AS waits,
      (SELECT string_agg(COALESCE(wc.name, w.renter_name), ', ' ORDER BY w.id) FROM rental_waits w LEFT JOIN customers wc ON wc.id = w.customer_id WHERE w.unit_id = u.id) AS wait_names,
      (SELECT row_to_json(l) FROM (SELECT x.return_status, x.notes, x.in_on, x.hours_in FROM rental_trips x WHERE x.unit_id = u.id AND NOT x.open ORDER BY x.id DESC LIMIT 1) l) AS last_trip,
      (SELECT count(*)::int FROM rental_trips x WHERE x.unit_id = u.id AND NOT x.open) AS trips
    FROM rental_units u LEFT JOIN rental_trips t ON t.unit_id = u.id AND t.open LEFT JOIN customers c ON c.id = t.customer_id`;

  r.get('/rentals', counter, wrap(async (req, res) => {
    res.json({
      units: await db.all(`${UNIT_LIST} WHERE u.status <> 'retired' OR $1 ORDER BY u.status = 'retired', u.kind = 'handheld', length(u.tag), u.tag`, [req.query.all === '1']),
      waits: await db.all('SELECT w.*, c.name AS customer_name, u.tag FROM rental_waits w LEFT JOIN customers c ON c.id = w.customer_id LEFT JOIN rental_units u ON u.id = w.unit_id ORDER BY w.id'),
      labels: { RETURN, BILLING, REPAIR, STATUS },
      roles: await rolesOf()
    });
  }));
  // Every trip from every Tag sheet, in one list
  r.get('/rental-trips', counter, wrap(async (req, res) => {
    res.json(await db.all(`SELECT t.*, u.tag, u.kind, u.color, c.name AS customer_name FROM rental_trips t JOIN rental_units u ON u.id = t.unit_id
      LEFT JOIN customers c ON c.id = t.customer_id WHERE u.status <> 'retired' ORDER BY u.kind = 'handheld', length(u.tag), u.tag, t.open, t.id LIMIT 5000`));
  }));
  r.get('/rentals/:id', counter, wrap(async (req, res) => {
    const u = await db.one(`${UNIT_LIST} WHERE u.id = $1`, [Number(req.params.id)]);
    if (!u) throw new Bad('Unit not found.', 404);
    u.history = await db.all(`SELECT t.*, c.name AS customer_name, s.name AS created_by_name FROM rental_trips t LEFT JOIN customers c ON c.id = t.customer_id
      LEFT JOIN staff s ON s.id = t.created_by WHERE t.unit_id = $1 ORDER BY t.open, t.id`, [u.id]);
    u.changes = await db.all(`SELECT h.*, s.name AS staff_name, t.renter_name FROM rental_changes h LEFT JOIN staff s ON s.id = h.staff_id
      LEFT JOIN rental_trips t ON t.id = h.trip_id WHERE h.unit_id = $1 ORDER BY h.at DESC, h.id DESC LIMIT 2000`, [u.id]);
    u.wait_list = await db.all('SELECT w.*, c.name AS customer_name FROM rental_waits w LEFT JOIN customers c ON c.id = w.customer_id WHERE w.unit_id = $1 OR w.unit_id IS NULL ORDER BY w.id', [u.id]);
    res.json(u);
  }));

  // Change history: every change to a unit or its trips is kept for good on that unit's Tag sheet
  const showV = v => (v == null || v === '' ? '' : v instanceof Date ? v.toISOString().slice(0, 10) : /^-?\d+\.\d+$/.test(String(v)) ? String(Number(v)) : String(v));
  const hist = (staffId, unitId, tripId, what, from, to, c) => {
    if (showV(from) === showV(to)) return null;
    const sql = 'INSERT INTO rental_changes(unit_id, trip_id, staff_id, what, from_v, to_v) VALUES ($1,$2,$3,$4,$5,$6)';
    const args = [unitId, tripId || null, staffId, what, showV(from).slice(0, 500), showV(to).slice(0, 500)];
    return c ? c.query(sql, args) : db.q(sql, args);
  };
  const UNIT_NAMES = { tag: 'Tag', kind: 'Kind', description: 'Unit', model_no: 'Model #', serial: 'Serial #', owner: 'Demo or rental', hours: 'Hours', swap_at: 'Swap at hours', notes: 'Unit notes', status: 'Status' };
  const TRIP_NAMES = { renter_name: "Renter's name", out_on: 'Date out', in_on: 'Date in', hours_out: 'Hours out', hours_in: 'Hours in', invoice_no: 'Invoice number', notes: 'Notes', end_unit: 'Unit model # & serial # (end of term)', billing: 'Billing status', return_status: 'Return status' };
  const tripShown = (k, v) => (k === 'billing' ? BILLING[v] : k === 'return_status' ? RETURN[v] : v);
  const unitFields = b => {
    const f = { tag: str(b.tag, 20), kind: b.kind === 'handheld' ? 'handheld' : 'mower', description: str(b.description, 200), model_no: str(b.model_no, 80), serial: str(b.serial, 80),
      owner: b.owner === 'rental' ? 'rental' : 'demo', hours: hrs(b.hours, 'Hours'), swap_at: hrs(b.swap_at, 'Swap at'), notes: str(b.notes, 1000) };
    if (!f.tag) throw new Bad('Type the tag number, like #9.');
    if (!f.description && !f.model_no) throw new Bad('Type what the machine is.');
    return f;
  };
  r.post('/rentals', manager, wrap(async (req, res) => {
    const f = unitFields(req.body || {});
    const u = await db.one(`INSERT INTO rental_units(tag, kind, description, model_no, serial, owner, hours, swap_at, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (tag) DO NOTHING RETURNING *`, Object.values(f));
    if (!u) throw new Bad('There is already a unit with that tag.');
    await hist(req.staff.id, u.id, null, 'Unit added', '', `${f.tag} ${f.description || f.model_no}`);
    await log(req.staff.id, 'rental_add', `${f.tag} ${f.description || f.model_no}`);
    res.json(u);
  }));
  r.patch('/rentals/:id', manager, wrap(async (req, res) => {
    const b = req.body || {};
    const f = unitFields(b);
    const retire = b.retired === undefined ? null : !!b.retired;
    const before = await db.one('SELECT * FROM rental_units WHERE id=$1', [Number(req.params.id)]);
    const u = await db.one(`UPDATE rental_units SET tag=$2, kind=$3, description=$4, model_no=$5, serial=$6, owner=$7, hours=$8, swap_at=$9, notes=$10,
        status = CASE WHEN $11::boolean IS TRUE AND status <> 'out' THEN 'retired' WHEN $11::boolean IS FALSE AND status = 'retired' THEN 'available' ELSE status END
      WHERE id=$1 RETURNING *`, [Number(req.params.id), ...Object.values(f), retire]);
    if (!u) throw new Bad('Unit not found.', 404);
    for (const k of Object.keys(UNIT_NAMES)) await hist(req.staff.id, u.id, null, UNIT_NAMES[k], k === 'status' ? STATUS[before[k]] || before[k] : before[k], k === 'status' ? STATUS[u[k]] || u[k] : u[k]);
    await log(req.staff.id, 'rental_edit', `${f.tag} ${f.description || f.model_no}`);
    res.json(u);
  }));

  async function renter(c, b) {
    if (b.customer_id) {
      const cu = (await c.query('SELECT id, name FROM customers WHERE id=$1', [Number(b.customer_id)])).rows[0];
      if (!cu) throw new Bad('Customer not found.');
      return { customer_id: cu.id, renter_name: cu.name };
    }
    const name = str(b.renter_name, 120);
    if (!name) throw new Bad('Pick the customer, or type who is taking it.');
    return { customer_id: null, renter_name: name };
  }

  // Check out
  r.post('/rentals/:id/out', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const id = Number(req.params.id);
    const out = await db.tx(async c => {
      const u = (await c.query('SELECT * FROM rental_units WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!u) throw new Bad('Unit not found.', 404);
      if (u.status === 'out') throw new Bad(`${u.tag} is already out. Check it in first.`);
      if (u.status === 'retired') throw new Bad(`${u.tag} is no longer in the fleet.`);
      if (u.status === 'shop') throw new Bad(`${u.tag} is in for repair. Change its Status to Available first.`);
      const who = await renter(c, b);
      const h = hrs(b.hours_out, 'Hours out');
      if (h == null) throw new Bad('Read the hour meter and type the hours going out.');
      const billing = BILLING[b.billing] ? b.billing : 'no_charge';
      const t = (await c.query(`INSERT INTO rental_trips(unit_id, customer_id, renter_name, out_on, hours_out, billing, notes, open, created_by)
        VALUES ($1,$2,$3,COALESCE($4::date, CURRENT_DATE),$5,$6,$7,true,$8) RETURNING *`,
        [u.id, who.customer_id, who.renter_name, dateOrNull(b.out_on), h, billing, str(b.notes, 500), req.staff.id])).rows[0];
      await c.query("UPDATE rental_units SET status='out', hours=$2, repair_status='' WHERE id=$1", [u.id, h]);
      // Taken off the wait list when they get it
      if (who.customer_id) await c.query('DELETE FROM rental_waits WHERE customer_id=$1 AND (unit_id=$2 OR unit_id IS NULL)', [who.customer_id, u.id]);
      await hist(req.staff.id, u.id, t.id, 'Checked out', STATUS[u.status], `Out to ${t.renter_name}, ${Number(h)} hrs, ${BILLING[billing]}`, c);
      return { u, t };
    });
    await log(req.staff.id, 'rental_out', `${out.u.tag} to ${out.t.renter_name}, ${out.t.hours_out} hrs`);
    res.json(out.t);
  }));

  // Check in
  r.post('/rentals/:id/in', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const id = Number(req.params.id);
    const out = await db.tx(async c => {
      const u = (await c.query('SELECT * FROM rental_units WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!u) throw new Bad('Unit not found.', 404);
      const t = (await c.query('SELECT * FROM rental_trips WHERE unit_id=$1 AND open', [id])).rows[0];
      if (!t) throw new Bad(`${u.tag} is not checked out.`);
      const h = hrs(b.hours_in, 'Hours in');
      if (h == null) throw new Bad('Read the hour meter and type the hours coming back.');
      if (t.hours_out != null && h < Number(t.hours_out)) throw new Bad(`Hours in (${h}) can't be less than hours out (${Number(t.hours_out)}). Check the meter.`);
      const ret = RETURN[b.return_status] ? b.return_status : null;
      if (!ret) throw new Bad('Pick how the machine came back.');
      const billing = BILLING[b.billing] ? b.billing : t.billing;
      const notes = [t.notes, str(b.notes, 500)].filter(Boolean).join(' · ');
      await c.query(`UPDATE rental_trips SET open=false, in_on=COALESCE($2::date, CURRENT_DATE), hours_in=$3, return_status=$4, invoice_no=$5, billing=$6, notes=$7 WHERE id=$1`,
        [t.id, dateOrNull(b.in_on), h, ret, str(b.invoice_no, 40), billing, notes]);
      const status = ret === 'service' || ret === 'repair' ? 'shop' : 'available';
      await c.query("UPDATE rental_units SET status=$2, hours=$3, repair_status = CASE WHEN $2 = 'shop' THEN 'awaiting' ELSE '' END WHERE id=$1", [u.id, status, h]);
      await hist(req.staff.id, u.id, t.id, 'Checked in', `Out to ${t.renter_name}`, `${STATUS[status]}: ${Number(h)} hrs, ${RETURN[ret]}${b.invoice_no ? ', invoice ' + str(b.invoice_no, 40) : ''}`, c);
      return { u, t, h, status, ret };
    });
    await log(req.staff.id, 'rental_in', `${out.u.tag} from ${out.t.renter_name}, ${out.h} hrs, ${RETURN[out.ret]}`);
    res.json({ ok: true, status: out.status });
  }));

  // Change Status between Available, Reserved and REPAIR. Out and back are check-out and check-in, so the trip log has the hours.
  async function setStatus(req, id, to) {
    if (!['available', 'reserved', 'shop'].includes(to)) throw new Bad('Pick Available, Reserved or REPAIR.');
    const u = await db.one('SELECT * FROM rental_units WHERE id=$1', [id]);
    if (!u) throw new Bad('Unit not found.', 404);
    if (u.status === 'out') throw new Bad(`${u.tag} is out. Check it in first.`);
    if (u.status === 'retired') throw new Bad(`${u.tag} is no longer in the fleet.`);
    await db.q(`UPDATE rental_units SET status=$2, repair_status = CASE WHEN $2 = 'shop' THEN COALESCE(NULLIF(repair_status,''), 'awaiting')
      WHEN status = 'shop' THEN 'complete' ELSE repair_status END WHERE id=$1`, [id, to]);
    await hist(req.staff.id, u.id, null, 'Status', STATUS[u.status], STATUS[to]);
    await log(req.staff.id, 'rental_status', `${u.tag}: ${STATUS[u.status] || u.status} → ${STATUS[to]}`);
  }
  r.post('/rentals/:id/status', counter, wrap(async (req, res) => { await setStatus(req, Number(req.params.id), (req.body || {}).status); res.json({ ok: true }); }));
  r.post('/rentals/:id/ready', counter, wrap(async (req, res) => { await setStatus(req, Number(req.params.id), 'available'); res.json({ ok: true }); }));
  r.post('/rentals/:id/repair', counter, wrap(async (req, res) => {
    const v = (req.body || {}).repair_status;
    if (v !== '' && !REPAIR[v]) throw new Bad('Pick Awaiting Start, In-Progress or Complete.');
    const old = await db.one('SELECT repair_status FROM rental_units WHERE id=$1', [Number(req.params.id)]);
    const u = await db.one('UPDATE rental_units SET repair_status=$2 WHERE id=$1 RETURNING id, tag', [Number(req.params.id), v]);
    if (!u) throw new Bad('Unit not found.', 404);
    await hist(req.staff.id, u.id, null, 'Repair status', REPAIR[old.repair_status] || '', REPAIR[v] || '');
    await log(req.staff.id, 'rental_repair', `${u.tag}: ${REPAIR[v] || 'blank'}`);
    res.json({ ok: true });
  }));

  // Typing straight into a sheet cell. Text cells are open to the counter; hours and dates on a finished trip,
  // and the unit's own details, are manager-only. Every change goes in Activity.
  const TRIP_CELLS = { renter_name: 'text', out_on: 'date', in_on: 'date', hours_out: 'hours', hours_in: 'hours', invoice_no: 'text', notes: 'text', end_unit: 'text' };
  const UNIT_CELLS = { description: 'text', model_no: 'text', serial: 'text', notes: 'text', hours: 'hours' };
  const isMgr = req => ['manager', 'owner'].includes(req.staff.role);
  const cellVal = (type, v, label) => {
    if (type === 'hours') return hrs(v, label);
    if (type === 'date') { if (v === '' || v == null) return null; const d = dateOrNull(v); if (!d) throw new Bad('Type the date like 12/23/2026.'); return d; }
    return str(v, type === 'text' ? 500 : 200);
  };
  r.post('/rental-trips/:id/cell', counter, wrap(async (req, res) => {
    const { f, v } = req.body || {};
    if (!TRIP_CELLS[f]) throw new Bad('That cell cannot be changed here.');
    const t = await db.one('SELECT t.*, u.tag FROM rental_trips t JOIN rental_units u ON u.id = t.unit_id WHERE t.id=$1', [Number(req.params.id)]);
    if (!t) throw new Bad('Trip not found.', 404);
    const timeCell = ['out_on', 'in_on', 'hours_out', 'hours_in'].includes(f);
    if (timeCell && !t.open && !isMgr(req)) throw new Bad('Only a manager can change hours or dates on a finished trip.');
    if ((f === 'in_on' || f === 'hours_in') && t.open) throw new Bad('Check the unit in to fill in the date and hours back.');
    const val = cellVal(TRIP_CELLS[f], v, f === 'hours_out' ? 'Hours out' : 'Hours in');
    const ho = f === 'hours_out' ? val : t.hours_out, hi = f === 'hours_in' ? val : t.hours_in;
    if ((f === 'hours_out' || f === 'hours_in') && ho != null && hi != null && Number(hi) < Number(ho)) throw new Bad(`Hours in (${Number(hi)}) can't be less than hours out (${Number(ho)}).`);
    let cid = t.customer_id;
    if (f === 'renter_name') {
      // A name that matches exactly one customer links to them
      const m = val ? await db.all('SELECT id FROM customers WHERE lower(name) = lower($1) LIMIT 2', [val]) : [];
      cid = m.length === 1 ? m[0].id : null;
    }
    await db.q(`UPDATE rental_trips SET ${f} = $2, customer_id = $3 WHERE id = $1`, [t.id, val, cid]);
    if (f === 'hours_out' && t.open) await db.q('UPDATE rental_units SET hours = $2 WHERE id = $1', [t.unit_id, val]);
    const shown = x => (x == null ? 'blank' : x instanceof Date ? x.toISOString().slice(0, 10) : String(x));
    await hist(req.staff.id, t.unit_id, t.id, TRIP_NAMES[f], t[f], val);
    await log(req.staff.id, 'rental_cell', `${t.tag} trip ${t.id} ${f}: ${shown(t[f])} → ${shown(val)}`);
    res.json({ ok: true });
  }));
  r.post('/rentals/:id/cell', manager, wrap(async (req, res) => {
    const { f, v } = req.body || {};
    if (!UNIT_CELLS[f]) throw new Bad('That cell cannot be changed here.');
    const u = await db.one('SELECT * FROM rental_units WHERE id=$1', [Number(req.params.id)]);
    if (!u) throw new Bad('Unit not found.', 404);
    const val = cellVal(UNIT_CELLS[f], v, 'Hours');
    if (f === 'description' && !val && !u.model_no) throw new Bad('Type what the machine is.');
    await db.q(`UPDATE rental_units SET ${f} = $2 WHERE id = $1`, [u.id, f === 'hours' ? val : val || '']);
    await hist(req.staff.id, u.id, null, UNIT_NAMES[f], u[f], val);
    await log(req.staff.id, 'rental_cell', `${u.tag} ${f}: ${u[f] ?? 'blank'} → ${val ?? 'blank'}`);
    res.json({ ok: true });
  }));

  // The shop's role list (names and starting colors). Managers rename, add or remove roles; each person can pick their own colors.
  async function rolesOf() {
    const r = await db.one("SELECT value FROM settings WHERE key = 'rent_roles'");
    const v = r && Array.isArray(r.value) ? r.value : null;
    return v && v.length ? v : DEFAULT_ROLES;
  }
  r.put('/rental-roles', manager, wrap(async (req, res) => {
    const list = Array.isArray((req.body || {}).roles) ? req.body.roles : [];
    if (!list.length || list.length > 12) throw new Bad('Keep 1 to 12 roles.');
    const seen = new Set();
    const roles = list.map((x, i) => {
      const k = /^r\d{1,2}$/.test(String(x.k)) ? String(x.k) : null;
      const name = str(x.name, 40);
      if (!k || seen.has(k)) throw new Bad('Something is wrong with the role list. Tap Refresh and try again.');
      if (!name) throw new Bad(`Type a name for role ${i + 1}.`);
      if (!HEX.test(String(x.color))) throw new Bad(`Pick a color for ${name}.`);
      seen.add(k);
      return { k, name, color: String(x.color).toUpperCase() };
    });
    const before = await rolesOf();
    await db.q("INSERT INTO settings(key, value) VALUES ('rent_roles', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", [JSON.stringify(roles)]);
    await log(req.staff.id, 'rental_roles', `Roles: ${before.map(x => x.name).join(', ')} → ${roles.map(x => x.name).join(', ')}`);
    res.json(roles);
  }));

  // Pulldowns anyone at the counter can change on a trip: Billing Status and Return Status (hours and dates stay manager-only)
  r.post('/rental-trips/:id/pick', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const t = await db.one('SELECT t.*, u.tag FROM rental_trips t JOIN rental_units u ON u.id = t.unit_id WHERE t.id=$1', [Number(req.params.id)]);
    if (!t) throw new Bad('Trip not found.', 404);
    if (b.role !== undefined) {
      const roles = await rolesOf();
      const role = roles.find(x => x.k === b.role);
      if (b.role !== '' && !role) throw new Bad('Pick a role from the list.');
      await db.q('UPDATE rental_trips SET role=$2 WHERE id=$1', [t.id, b.role]);
      const old = roles.find(x => x.k === t.role);
      await hist(req.staff.id, t.unit_id, t.id, 'Role', old ? old.name : '', role ? role.name : '');
      await log(req.staff.id, 'rental_role', `${t.tag} ${t.renter_name}: ${old ? old.name : 'no role'} → ${role ? role.name : 'no role'}`);
    }
    if (b.billing !== undefined) {
      if (!BILLING[b.billing]) throw new Bad('Pick Paid, Un-paid or No Charge.');
      await db.q('UPDATE rental_trips SET billing=$2 WHERE id=$1', [t.id, b.billing]);
      await hist(req.staff.id, t.unit_id, t.id, 'Billing status', BILLING[t.billing] || '', BILLING[b.billing]);
      await log(req.staff.id, 'rental_billing', `${t.tag} ${t.renter_name}: ${BILLING[t.billing] || ''} → ${BILLING[b.billing]}`);
    }
    if (b.return_status !== undefined) {
      if (t.open) throw new Bad('Check the unit in to set how it came back.');
      if (b.return_status !== '' && !RETURN[b.return_status]) throw new Bad('Pick Good, Service Needed, Repair Needed or Other.');
      await db.q('UPDATE rental_trips SET return_status=$2 WHERE id=$1', [t.id, b.return_status || null]);
      await hist(req.staff.id, t.unit_id, t.id, 'Return status', RETURN[t.return_status] || '', RETURN[b.return_status] || '');
      await log(req.staff.id, 'rental_return', `${t.tag} ${t.renter_name}: ${RETURN[t.return_status] || 'blank'} → ${RETURN[b.return_status] || 'blank'}`);
    }
    res.json({ ok: true });
  }));

  // Fix a trip (manager): wrong hours, date or renter
  r.patch('/rental-trips/:id', manager, wrap(async (req, res) => {
    const b = req.body || {};
    const t = await db.one('SELECT * FROM rental_trips WHERE id=$1', [Number(req.params.id)]);
    if (!t) throw new Bad('Trip not found.', 404);
    const f = { renter_name: b.renter_name !== undefined ? str(b.renter_name, 120) : t.renter_name, out_on: b.out_on !== undefined ? dateOrNull(b.out_on) : t.out_on,
      in_on: b.in_on !== undefined ? dateOrNull(b.in_on) : t.in_on, hours_out: b.hours_out !== undefined ? hrs(b.hours_out, 'Hours out') : t.hours_out,
      hours_in: b.hours_in !== undefined ? hrs(b.hours_in, 'Hours in') : t.hours_in, invoice_no: b.invoice_no !== undefined ? str(b.invoice_no, 40) : t.invoice_no,
      notes: b.notes !== undefined ? str(b.notes, 1000) : t.notes, end_unit: b.end_unit !== undefined ? str(b.end_unit, 200) : t.end_unit, billing: BILLING[b.billing] ? b.billing : t.billing,
      return_status: b.return_status !== undefined ? (RETURN[b.return_status] ? b.return_status : null) : t.return_status };
    await db.q(`UPDATE rental_trips SET renter_name=$2, out_on=$3, in_on=$4, hours_out=$5, hours_in=$6, invoice_no=$7, notes=$8, end_unit=$9, billing=$10, return_status=$11 WHERE id=$1`,
      [t.id, ...Object.values(f)]);
    for (const k of Object.keys(f)) await hist(req.staff.id, t.unit_id, t.id, TRIP_NAMES[k], tripShown(k, t[k]), tripShown(k, f[k]));
    await log(req.staff.id, 'rental_trip_edit', `trip ${t.id}: ${t.hours_out ?? ''}-${t.hours_in ?? ''} → ${f.hours_out ?? ''}-${f.hours_in ?? ''}`);
    res.json({ ok: true });
  }));

  // Wait list (for one unit, or for the first one available)
  r.post('/rental-waits', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const w = await db.tx(async c => {
      const who = await renter(c, b);
      return (await c.query('INSERT INTO rental_waits(unit_id, customer_id, renter_name, note) VALUES ($1,$2,$3,$4) RETURNING *',
        [Number(b.unit_id) || null, who.customer_id, who.renter_name, str(b.note, 300)])).rows[0];
    });
    if (w.unit_id) await hist(req.staff.id, w.unit_id, null, 'Wait list', '', `Added ${w.renter_name}`);
    await log(req.staff.id, 'rental_wait', `Wait list: added ${w.renter_name}`);
    res.json(w);
  }));
  r.delete('/rental-waits/:id', counter, wrap(async (req, res) => {
    const w = await db.one('DELETE FROM rental_waits WHERE id=$1 RETURNING *', [Number(req.params.id)]);
    if (w && w.unit_id) await hist(req.staff.id, w.unit_id, null, 'Wait list', w.renter_name, `Taken off: ${w.renter_name}`);
    if (w) await log(req.staff.id, 'rental_wait', `Wait list: took off ${w.renter_name}`);
    res.json({ ok: true });
  }));

  // Bring in the demo-mower workbook (manager). Units are matched by tag; a unit that already has trips keeps its log.
  r.post('/rentals/import', manager, wrap(async (req, res) => {
    const b = req.body || {};
    if (!b.xlsx) throw new Bad('Pick the Excel file.');
    let sheets;
    try { sheets = await require('./xlsx').xlsxSheets(Buffer.from(String(b.xlsx), 'base64')); }
    catch { throw new Bad('Could not read that Excel file.'); }
    let fills = {};
    try { fills = require('./xlsx').xlsxRowFills(Buffer.from(String(b.xlsx), 'base64')); } catch { /* colors are optional */ }
    const { units, problems } = parseDemoWorkbook(sheets, fills);
    if (!units.length) throw new Bad('No demo units found. The file needs a summary sheet with #1, #2… and Status, or sheets named "Tag #1", "Tag #2"…');
    const preview = !b.go;
    const result = { units: units.length, trips: units.reduce((n, u) => n + u.trips.length, 0), added: 0, updated: 0, trips_added: 0, kept: [], matched: 0, problems,
      list: units.map(u => ({ tag: u.tag, what: u.description || u.model_no, serial: u.serial, status: u.status, hours: u.hours, trips: u.trips.length })) };
    if (preview) return res.json(result);
    const names = new Map();
    for (const c of await db.all('SELECT id, lower(name) AS n FROM customers')) names.set(c.n, names.has(c.n) ? null : c.id);
    await db.tx(async c => {
      for (const u of units) {
        let row = (await c.query('SELECT * FROM rental_units WHERE tag=$1', [u.tag])).rows[0];
        if (!row) {
          row = (await c.query(`INSERT INTO rental_units(tag, kind, description, model_no, serial, owner, status, hours, swap_at, notes, repair_status) VALUES ($1,$2,$3,$4,$5,$6,'available',$7,$8,$9,$10) RETURNING *`,
            [u.tag, u.kind, u.description, u.model_no, u.serial, u.owner, u.hours, u.swap_at, u.notes, u.repair_status])).rows[0];
          result.added++;
        } else {
          await c.query(`UPDATE rental_units SET description=COALESCE(NULLIF(description,''),$2), model_no=COALESCE(NULLIF(model_no,''),$3), serial=COALESCE(NULLIF(serial,''),$4),
            swap_at=COALESCE(swap_at,$5), notes=COALESCE(NULLIF(notes,''),$6) WHERE id=$1`, [row.id, u.description, u.model_no, u.serial, u.swap_at, u.notes]);
          result.updated++;
        }
        const has = (await c.query('SELECT count(*)::int AS n FROM rental_trips WHERE unit_id=$1', [row.id])).rows[0].n;
        if (has) { result.kept.push(u.tag); continue; }
        for (const t of u.trips) {
          const cid = t.renter_name ? names.get(t.renter_name.toLowerCase()) || null : null;
          if (cid) result.matched++;
          await c.query(`INSERT INTO rental_trips(unit_id, customer_id, renter_name, out_on, hours_out, billing, in_on, hours_in, return_status, invoice_no, notes, open, src, created_by, end_unit, role)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'import',$13,$14,$15)`,
            [row.id, cid, t.renter_name || '', t.out_on, t.hours_out, t.billing || 'no_charge', t.in_on || null, t.hours_in ?? null, t.return_status || null, t.invoice_no || '', t.notes || '', !!t.open, req.staff.id, t.end_unit || '', t.role || '']);
          result.trips_added++;
        }
        await c.query('UPDATE rental_units SET status=$2, hours=COALESCE($3, hours) WHERE id=$1', [row.id, u.trips.some(t => t.open) ? 'out' : u.status === 'out' ? 'available' : u.status, u.hours]);
        for (const w of u.waits) await c.query('INSERT INTO rental_waits(unit_id, customer_id, renter_name) VALUES ($1,$2,$3)', [row.id, names.get(w.toLowerCase()) || null, w]);
      }
    });
    await log(req.staff.id, 'rental_import', `${result.added} units added, ${result.trips_added} trips`);
    res.json(result);
  }));

  return r;
};
module.exports.parseDemoWorkbook = parseDemoWorkbook;
