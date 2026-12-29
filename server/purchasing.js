'use strict';
// Suppliers, the reorder list, purchase orders, and order files in each supplier's upload format
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const { findPart } = require('./repair-stock');

const cents = n => Math.round(Number(n || 0) * 100) / 100;
// Columns of each upload file. A heading row only when the supplier's template has one; Windows line endings; UTF-8 without a byte-order mark.
const FORMATS = {
  plain: { name: 'No upload: print or email the order', cols: null },
  item_qty_comment: { name: 'Item number, quantity, comment', cols: ['part', 'qty', 'comment'] },
  item_qty: { name: 'Item number, quantity', cols: ['part', 'qty'] },
  qty_item: { name: 'Quantity, item number', cols: ['qty', 'part'] }
};
const qtyText = q => String(Number(q)); // 2, not 2.00

module.exports = function purchasingRoutes({ Bad, wrap, str, log }) {
  const r = express.Router();
  const counter = auth.requireRole('counter');
  const manager = auth.requireRole('manager');

  // ---- Suppliers ----
  r.get('/suppliers', counter, wrap(async (req, res) => {
    res.json({ formats: Object.fromEntries(Object.entries(FORMATS).map(([k, f]) => [k, f.name])),
      suppliers: await db.all('SELECT s.*, (SELECT count(*)::int FROM items i WHERE i.supplier_id = s.id AND i.active) AS items FROM suppliers s ORDER BY active DESC, lower(name)') });
  }));
  const supFields = b => {
    const f = { name: str(b.name, 80), format: FORMATS[b.format] ? b.format : 'plain', max_lines: Number(b.max_lines) > 0 ? Math.floor(Number(b.max_lines)) : null,
      order_url: str(b.order_url, 300), how_to: str(b.how_to, 600), active: b.active === undefined ? true : !!b.active, header: str(b.header, 200).replace(/[\r\n]+/g, ' ') };
    if (!f.name) throw new Bad('Type the supplier name.');
    if (f.order_url && !/^https:\/\//i.test(f.order_url)) throw new Bad('The website must start with https://');
    return f;
  };
  r.post('/suppliers', manager, wrap(async (req, res) => {
    const f = supFields(req.body || {});
    const s = await db.one('INSERT INTO suppliers(name, format, max_lines, order_url, how_to, active, header) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (name) DO NOTHING RETURNING *', Object.values(f));
    if (!s) throw new Bad('There is already a supplier with that name.');
    await log(req.staff.id, 'supplier_add', f.name);
    res.json(s);
  }));
  r.patch('/suppliers/:id', manager, wrap(async (req, res) => {
    const f = supFields(req.body || {});
    const s = await db.one('UPDATE suppliers SET name=$2, format=$3, max_lines=$4, order_url=$5, how_to=$6, active=$7, header=$8 WHERE id=$1 RETURNING *', [Number(req.params.id), ...Object.values(f)]);
    if (!s) throw new Bad('Supplier not found.', 404);
    await log(req.staff.id, 'supplier_edit', f.name);
    res.json(s);
  }));

  // ---- Reorder list: parts at or below their reorder point, and what is already on order ----
  r.get('/reorder', counter, wrap(async (req, res) => {
    res.json(await db.all(`SELECT i.id, i.part_no, i.description, i.brand, i.on_hand, i.reorder_at, i.cost, i.supplier_id, s.name AS supplier_name,
        COALESCE((SELECT sum(l.qty - l.received_qty) FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id
          WHERE l.item_id = i.id AND p.status IN ('draft','ordered')), 0) AS on_order
      FROM items i LEFT JOIN suppliers s ON s.id = i.supplier_id
      WHERE i.active AND i.reorder_at > 0 AND i.on_hand <= i.reorder_at
      ORDER BY lower(COALESCE(s.name, 'zzz')), lower(i.part_no), lower(i.description) LIMIT 2000`));
  }));

  // ---- Purchase orders ----
  const PO_COLS = `p.*, s.name AS supplier_name, s.format, s.header, s.max_lines, s.order_url, s.how_to, st.name AS created_by_name,
    (SELECT count(*)::int FROM po_lines l WHERE l.po_id = p.id) AS line_count,
    (SELECT COALESCE(sum(round(l.qty * l.cost, 2)), 0) FROM po_lines l WHERE l.po_id = p.id) AS total`;
  const PO_FROM = 'FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id LEFT JOIN staff st ON st.id = p.created_by';
  r.get('/po', counter, wrap(async (req, res) => {
    const closed = req.query.which === 'closed';
    res.json(await db.all(`SELECT ${PO_COLS} ${PO_FROM} WHERE p.status ${closed ? "IN ('received','cancelled') AND p.created_at > now() - interval '1 year'" : "IN ('draft','ordered')"} ORDER BY p.id DESC LIMIT 300`));
  }));
  async function loadPo(id) {
    const p = await db.one(`SELECT ${PO_COLS} ${PO_FROM} WHERE p.id=$1`, [id]);
    if (!p) throw new Bad('Purchase order not found.', 404);
    p.lines = await db.all('SELECT l.*, i.on_hand, i.reorder_at FROM po_lines l LEFT JOIN items i ON i.id = l.item_id WHERE l.po_id=$1 ORDER BY l.id', [id]);
    p.format_name = FORMATS[p.format]?.name || FORMATS.plain.name;
    p.files = FORMATS[p.format]?.cols && p.lines.length ? Math.ceil(p.lines.length / (p.max_lines || 100000)) : 0;
    return p;
  }
  r.get('/po/:id', counter, wrap(async (req, res) => res.json(await loadPo(Number(req.params.id)))));

  async function addLine(c, poId, b) {
    let it = null;
    if (b.item_id) it = (await c.query('SELECT * FROM items WHERE id=$1', [Number(b.item_id)])).rows[0];
    else it = await findPart(c, str(b.part_no, 60));
    const part = str(b.part_no, 60) || it?.part_no || '';
    const desc = str(b.description, 200) || it?.description || '';
    if (!part) throw new Bad('Each line needs a part number to order.');
    const qty = Number(b.qty);
    if (!(qty > 0 && qty <= 100000)) throw new Bad('Type how many to order.');
    // Same part already on this order: add to it
    const same = (await c.query('SELECT id FROM po_lines WHERE po_id=$1 AND upper(part_no)=upper($2)', [poId, part])).rows[0];
    if (same) return (await c.query('UPDATE po_lines SET qty = qty + $2 WHERE id=$1 RETURNING *', [same.id, qty])).rows[0];
    return (await c.query('INSERT INTO po_lines(po_id, item_id, part_no, description, qty, cost, comment) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [poId, it?.id || null, part, desc, qty, b.cost !== undefined && b.cost !== '' ? cents(b.cost) : cents(it?.cost), str(b.comment, 60)])).rows[0];
  }
  const draftPo = async (id, c) => {
    const p = (await c.query('SELECT * FROM purchase_orders WHERE id=$1 FOR UPDATE', [id])).rows[0];
    if (!p) throw new Bad('Purchase order not found.', 404);
    if (p.status !== 'draft') throw new Bad('This order was already sent. Start a new one to order more.');
    return p;
  };

  // Start an order for a supplier (or add to its open draft) with the parts picked on the reorder list
  r.post('/po', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const sup = await db.one('SELECT id, name FROM suppliers WHERE id=$1', [Number(b.supplier_id)]);
    if (!sup) throw new Bad('Pick the supplier.');
    const out = await db.tx(async c => {
      let p = (await c.query("SELECT * FROM purchase_orders WHERE supplier_id=$1 AND status='draft' ORDER BY id DESC LIMIT 1", [sup.id])).rows[0];
      const added = !p;
      if (!p) p = (await c.query('INSERT INTO purchase_orders(supplier_id, created_by) VALUES ($1,$2) RETURNING *', [sup.id, req.staff.id])).rows[0];
      for (const l of (Array.isArray(b.lines) ? b.lines : []).slice(0, 2000)) await addLine(c, p.id, l);
      return { id: p.id, number: p.number, new: added };
    });
    if (out.new) await log(req.staff.id, 'po_start', `PO-${out.number} ${sup.name}`);
    res.json(out);
  }));
  r.post('/po/:id/lines', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    res.json(await db.tx(async c => { await draftPo(id, c); return addLine(c, id, req.body || {}); }));
  }));
  r.patch('/po-lines/:id', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const l = await db.one('SELECT * FROM po_lines WHERE id=$1', [Number(req.params.id)]);
    if (!l) throw new Bad('Line not found.', 404);
    await db.tx(c => draftPo(l.po_id, c));
    const qty = b.qty !== undefined ? Number(b.qty) : Number(l.qty);
    if (!(qty > 0 && qty <= 100000)) throw new Bad('Type how many to order.');
    res.json(await db.one('UPDATE po_lines SET qty=$2, comment=$3, cost=$4 WHERE id=$1 RETURNING *',
      [l.id, qty, b.comment !== undefined ? str(b.comment, 60) : l.comment, b.cost !== undefined && b.cost !== '' ? cents(b.cost) : l.cost]));
  }));
  r.delete('/po-lines/:id', counter, wrap(async (req, res) => {
    const l = await db.one('SELECT * FROM po_lines WHERE id=$1', [Number(req.params.id)]);
    if (l) { await db.tx(c => draftPo(l.po_id, c)); await db.q('DELETE FROM po_lines WHERE id=$1', [l.id]); }
    res.json({ ok: true });
  }));
  r.patch('/po/:id', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const p = await db.one('UPDATE purchase_orders SET note=$2 WHERE id=$1 RETURNING id', [Number(req.params.id), str(b.note, 500)]);
    if (!p) throw new Bad('Purchase order not found.', 404);
    res.json({ ok: true });
  }));
  r.post('/po/:id/ordered', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const p = await loadPo(id);
    if (p.status !== 'draft') throw new Bad('This order was already marked as sent.');
    if (!p.lines.length) throw new Bad('Add parts to the order first.');
    await db.q("UPDATE purchase_orders SET status='ordered', ordered_at=now() WHERE id=$1", [id]);
    await log(req.staff.id, 'po_ordered', `PO-${p.number} ${p.supplier_name}, ${p.lines.length} lines`);
    res.json({ ok: true });
  }));
  r.post('/po/:id/reopen', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const p = await loadPo(id);
    if (p.status !== 'ordered' || p.lines.some(l => Number(l.received_qty) > 0)) throw new Bad('Only an order with nothing received yet can go back to draft.');
    await db.q("UPDATE purchase_orders SET status='draft', ordered_at=NULL WHERE id=$1", [id]);
    res.json({ ok: true });
  }));
  r.post('/po/:id/cancel', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const p = await loadPo(id);
    if (['received', 'cancelled'].includes(p.status) || p.lines.some(l => Number(l.received_qty) > 0)) throw new Bad('Parts were already received on this order.');
    await db.q("UPDATE purchase_orders SET status='cancelled' WHERE id=$1", [id]);
    await log(req.staff.id, 'po_cancel', `PO-${p.number}`);
    res.json({ ok: true });
  }));

  // Receive parts: adds them to stock. Done when every line is in.
  r.post('/po/:id/receive', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const got = Array.isArray(req.body?.lines) ? req.body.lines : [];
    const p = await loadPo(id);
    if (p.status !== 'ordered') throw new Bad(p.status === 'draft' ? 'Mark the order as sent first.' : 'This order is closed.');
    let n = 0;
    await db.tx(async c => {
      for (const g of got) {
        const l = p.lines.find(x => x.id === Number(g.id));
        const q = Number(g.qty);
        if (!l || !(q > 0)) continue;
        if (q > 100000) throw new Bad('That quantity is too big.');
        await c.query('UPDATE po_lines SET received_qty = received_qty + $2 WHERE id=$1', [l.id, q]);
        if (l.item_id) await c.query('UPDATE items SET on_hand = on_hand + $2, updated_at = now() WHERE id=$1', [l.item_id, q]);
        n++;
      }
      const left = (await c.query('SELECT count(*)::int AS n FROM po_lines WHERE po_id=$1 AND received_qty < qty', [id])).rows[0].n;
      if (!left) await c.query("UPDATE purchase_orders SET status='received', received_at=now() WHERE id=$1", [id]);
    });
    if (n) await log(req.staff.id, 'po_receive', `PO-${p.number}: ${n} lines received`);
    res.json({ ok: true, lines: n });
  }));

  // The upload file, in this supplier's format. Split into parts when the supplier limits the lines.
  r.get('/po/:id/file', counter, wrap(async (req, res) => {
    const p = await loadPo(Number(req.params.id));
    const f = FORMATS[p.format];
    if (!f || !f.cols) throw new Bad(`${p.supplier_name} does not take a file upload. Print or email the order instead.`);
    const per = p.max_lines || p.lines.length || 1;
    const part = Math.max(1, Number(req.query.part) || 1);
    const lines = p.lines.slice((part - 1) * per, part * per);
    if (!lines.length) throw new Bad('No lines in that part.');
    const cell = v => { const s = String(v ?? '').replace(/[\r\n]+/g, ' '); return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const val = (l, k) => (k === 'part' ? l.part_no : k === 'qty' ? qtyText(l.qty) : l.comment || `PO-${p.number}`);
    const body = [...(p.header ? [p.header] : []), ...lines.map(l => f.cols.map(k => cell(val(l, k))).join(','))].join('\r\n') + '\r\n';
    const name = `PO-${p.number}-${p.supplier_name.replace(/[^A-Za-z0-9]+/g, '-')}${p.files > 1 ? '-part' + part : ''}.csv`;
    res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="${name}"`).send(body);
  }));

  return r;
};
