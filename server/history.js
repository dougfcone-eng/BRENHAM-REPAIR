'use strict';
// Flyntlok history and inventory imports, and the old history on each customer's page.
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const fl = require('./flyntlok');

const pn = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

module.exports = function historyRoutes({ Bad, wrap, log }) {
  const r = express.Router();
  const manager = auth.requireRole('manager');
  const counter = auth.requireRole('counter');

  async function customerMatcher() {
    const byId = new Map((await db.all("SELECT id, flyntlok_id FROM customers WHERE flyntlok_id IS NOT NULL AND flyntlok_id <> ''")).map(c => [c.flyntlok_id, c.id]));
    const byPhone = new Map((await db.all('SELECT phone, customer_id FROM customer_phones')).map(p => [p.phone, p.customer_id]));
    const names = new Map();
    for (const c of await db.all('SELECT id, lower(name) AS n FROM customers')) names.set(c.n, names.has(c.n) ? null : c.id);
    return l => byId.get(l.customer_ref) || (l.phone && byPhone.get(l.phone)) || (l.customer_name && names.get(l.customer_name.toLowerCase())) || null;
  }

  r.post('/import/history', manager, wrap(async (req, res) => {
    const { csv, commit } = req.body || {};
    const parsed = fl.historyFrom(csv);
    if (!parsed.mapped.includes('doc_no')) throw new Bad('Could not find an invoice or repair order number column. The first row of the file should be the column names.');
    const match = await customerMatcher();
    const docs = new Set(), unmatched = new Set();
    for (const l of parsed.lines) { l.customer_id = match(l); docs.add(l.doc_type + ' ' + l.doc_no); if (!l.customer_id) unmatched.add(l.doc_no); }
    const result = { columns_found: parsed.mapped, headers: parsed.headers, rows: parsed.lines.length, documents: docs.size, problems: parsed.problems.slice(0, 200), added: 0, updated: 0, skipped: 0, sample: parsed.lines.slice(0, 6) };
    if (unmatched.size) result.problems.push({ line: '-', problem: `${unmatched.size} invoice/repair numbers have no matching customer (walk-ins, or bring in customers first). They are kept, without a customer.` });
    if (!commit) return res.json(result);
    await db.tx(async c => {
      const keys = [...docs].map(k => k.split(' '));
      for (let i = 0; i < keys.length; i += 1000) {
        const part = keys.slice(i, i + 1000);
        const d = await c.query('DELETE FROM old_history WHERE (doc_type, doc_no) IN (SELECT * FROM unnest($1::text[], $2::text[]))', [part.map(k => k[0]), part.map(k => k.slice(1).join(' '))]);
        result.updated += d.rowCount;
      }
      const n = {};
      const C = ['customer_id', 'doc_type', 'doc_no', 'doc_date', 'unit_text', 'serial', 'part_no', 'description', 'qty', 'price', 'line_total', 'doc_total', 'notes', 'tech', 'line_no'];
      const T = ['int', 'text', 'text', 'date', 'text', 'text', 'text', 'text', 'numeric', 'numeric', 'numeric', 'numeric', 'text', 'text', 'int'];
      for (let i = 0; i < parsed.lines.length; i += 1000) {
        const part = parsed.lines.slice(i, i + 1000).map(l => { const k = l.doc_type + l.doc_no; n[k] = (n[k] || 0) + 1; return { ...l, line_no: n[k] }; });
        await c.query(`INSERT INTO old_history(${C}) SELECT * FROM unnest(${C.map((_, j) => `$${j + 1}::${T[j]}[]`)})`, C.map(k => part.map(l => l[k] ?? null)));
      }
      result.added = parsed.lines.length;
    });
    await log(req.staff.id, 'import_history', `${result.documents} documents, ${result.added} lines`);
    res.json(result);
  }));

  r.post('/import/items', manager, wrap(async (req, res) => {
    const { csv, commit } = req.body || {};
    const parsed = fl.itemsFrom(csv);
    if (!parsed.mapped.includes('part_no') && !parsed.mapped.includes('description')) throw new Bad('Could not find a part number or description column.');
    const result = { columns_found: parsed.mapped, headers: parsed.headers, rows: parsed.items.length, problems: parsed.problems.slice(0, 200), added: 0, updated: 0, skipped: 0, sample: parsed.items.slice(0, 6) };
    if (!commit) return res.json(result);
    const have = new Map((await db.all("SELECT id, part_no, old_part_nos FROM items WHERE part_no <> ''")).map(i => [pn(i.part_no), i]));
    await db.tx(async c => {
      for (const it of parsed.items) {
        const cur = it.part_no && have.get(pn(it.part_no));
        const old = it.old_part_nos ? [...new Set([...(cur?.old_part_nos || '').split('\n'), ...it.old_part_nos.split(/[\n,;]+/)].map(x => x.trim().toUpperCase()).filter(Boolean))].join('\n') : cur?.old_part_nos || '';
        if (cur) {
          await c.query(`UPDATE items SET description=COALESCE(NULLIF($2,''),description), brand=COALESCE(NULLIF($3,''),brand), list_price=COALESCE($4,list_price),
            cost=COALESCE($5,cost), on_hand=COALESCE($6,on_hand), reorder_at=COALESCE($7,reorder_at), barcode=COALESCE(NULLIF($8,''),barcode), old_part_nos=$9, updated_at=now() WHERE id=$1`,
          [cur.id, it.description, it.brand, it.list_price, it.cost, it.on_hand, it.reorder_at, it.barcode, old]);
          result.updated++;
        } else {
          const row = (await c.query(`INSERT INTO items(part_no, description, brand, category, list_price, cost, on_hand, reorder_at, barcode, old_part_nos)
            VALUES ($1,$2,$3,$4,COALESCE($5::numeric,0),COALESCE($6::numeric,0),COALESCE($7::numeric,0),COALESCE($8::numeric,0),$9,$10) RETURNING id, part_no, old_part_nos`,
          [it.part_no, it.description, it.brand, it.category, it.list_price, it.cost, it.on_hand, it.reorder_at, it.barcode, old])).rows[0];
          if (row.part_no) have.set(pn(row.part_no), row);
          result.added++;
        }
      }
    });
    await log(req.staff.id, 'import_items', `${result.added} added, ${result.updated} updated`);
    res.json(result);
  }));

  // A customer's Flyntlok history, one entry per invoice or repair order
  r.get('/customers/:id/old-history', counter, wrap(async (req, res) => {
    const rows = await db.all('SELECT * FROM old_history WHERE customer_id=$1 ORDER BY doc_date DESC NULLS LAST, doc_no DESC, line_no LIMIT 3000', [Number(req.params.id)]);
    const docs = new Map();
    for (const l of rows) {
      const k = l.doc_type + ' ' + l.doc_no;
      if (!docs.has(k)) docs.set(k, { doc_type: l.doc_type, doc_no: l.doc_no, doc_date: l.doc_date, unit_text: '', serial: '', notes: [], tech: '', total: l.doc_total, sum: 0, lines: [] });
      const d = docs.get(k);
      d.unit_text = d.unit_text || l.unit_text; d.serial = d.serial || l.serial; d.tech = d.tech || l.tech;
      if (l.notes && !d.notes.includes(l.notes)) d.notes.push(l.notes);
      if (l.part_no || l.description) { d.lines.push({ part_no: l.part_no, description: l.description, qty: l.qty, price: l.price, line_total: l.line_total }); d.sum += Number(l.line_total); }
    }
    res.json([...docs.values()].map(d => ({ ...d, total: d.total ?? Math.round(d.sum * 100) / 100 })));
  }));

  return r;
};
