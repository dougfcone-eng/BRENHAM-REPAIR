'use strict';
// Inventory adjustments (damaged, lost, found, used in the shop, count fixes) and the yearly physical count.
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const REASONS = { damaged: 'Damaged', lost: 'Lost or missing', found: 'Found', shop_use: 'Used in the shop', supplier_return: 'Sent back to the supplier', correction: 'Count was wrong', other: 'Other', count: 'Physical count', item_edit: 'Changed on the item', warranty_repair: 'Used on a warranty repair', used_unit: 'Put into a used machine' };
const num = v => Math.round(Number(v) * 100) / 100;

module.exports = ({ Bad, wrap, str, log }) => {
  const r = express.Router();
  const counter = auth.requireRole('counter');
  const manager = auth.requireRole('manager');

  async function adjust(c, itemId, to, reason, note, staffId, countId = null) {
    const it = (await c.query('SELECT id, on_hand, cost, part_no, description FROM items WHERE id=$1 FOR UPDATE', [itemId])).rows[0];
    if (!it) throw new Bad('Item not found.', 404);
    const from = Number(it.on_hand);
    if (num(from) === num(to)) return null;
    await c.query('UPDATE items SET on_hand=$2, updated_at=now() WHERE id=$1', [itemId, to]);
    await c.query('INSERT INTO inv_adjustments(item_id, from_qty, to_qty, reason, note, cost, count_id, staff_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
      [itemId, from, to, reason, note, it.cost, countId, staffId]);
    return { it, from, to };
  }

  // ---------- Adjust one item during the year ----------
  r.post('/items/:id/adjust', counter, wrap(async (req, res) => {
    const b = req.body || {};
    const reason = b.reason;
    if (!REASONS[reason] || ['count', 'item_edit', 'warranty_repair', 'used_unit'].includes(reason)) throw new Bad('Pick why the count is changing.');
    const note = str(b.note, 200);
    if (reason === 'other' && !note) throw new Bad('Type what happened.');
    let out;
    await db.tx(async c => {
      const cur = (await c.query('SELECT on_hand FROM items WHERE id=$1', [Number(req.params.id)])).rows[0];
      if (!cur) throw new Bad('Item not found.', 404);
      let to;
      if (b.set !== undefined && b.set !== '') to = num(b.set);
      else if (b.change !== undefined && b.change !== '') to = num(Number(cur.on_hand) + Number(b.change));
      else throw new Bad('Type the new count, or how many to add or take off.');
      if (!Number.isFinite(to) || to < 0 || to > 1000000) throw new Bad('The count on hand cannot be below zero.');
      out = await adjust(c, Number(req.params.id), to, reason, note, req.staff.id);
    });
    if (out) await log(req.staff.id, 'item_adjust', `${out.it.part_no || out.it.description}: ${out.from} → ${out.to} (${REASONS[reason]}${note ? ': ' + note : ''})`);
    res.json(await db.one('SELECT * FROM items WHERE id=$1', [Number(req.params.id)]));
  }));

  // Adjustments list (managers see the dollar value at cost)
  r.get('/inv-adjustments', counter, wrap(async (req, res) => {
    const from = req.query.from || '1900-01-01', to = req.query.to || '2999-12-31';
    const rows = await db.all(`SELECT a.*, i.part_no, i.description, i.brand, s.name AS staff_name FROM inv_adjustments a JOIN items i ON i.id = a.item_id
      LEFT JOIN staff s ON s.id = a.staff_id WHERE (a.at AT TIME ZONE 'America/Chicago')::date BETWEEN $1 AND $2 ${req.query.item_id ? 'AND a.item_id = $3' : ''}
      ORDER BY a.at DESC LIMIT 1000`, req.query.item_id ? [from, to, Number(req.query.item_id)] : [from, to]);
    const mgr = ['manager', 'owner'].includes(req.staff.role);
    res.json({ reasons: REASONS, rows: rows.map(x => ({ ...x, cost: mgr ? x.cost : undefined, reason_name: REASONS[x.reason] || x.reason })) });
  }));

  // ---------- The yearly physical count ----------
  async function countState(id) {
    const ct = await db.one(`SELECT c.*, s.name AS started_by_name, p.name AS posted_by_name FROM inv_counts c LEFT JOIN staff s ON s.id = c.started_by
      LEFT JOIN staff p ON p.id = c.posted_by WHERE c.id=$1`, [id]);
    if (!ct) return null;
    ct.lines = await db.all(`SELECT l.*, i.part_no, i.barcode, i.description, i.brand, i.on_hand, i.cost, s.name AS counted_by_name,
        (l.counted + (i.on_hand - l.on_hand_at)) AS will_be
      FROM inv_count_lines l JOIN items i ON i.id = l.item_id LEFT JOIN staff s ON s.id = l.counted_by WHERE l.count_id=$1 ORDER BY l.counted_at DESC`, [id]);
    const u = await db.one(`SELECT count(*)::int AS n, COALESCE(sum(on_hand), 0)::float AS qty, COALESCE(sum(on_hand * cost), 0)::float AS value FROM items
      WHERE active AND category <> 'service' AND on_hand <> 0 AND id NOT IN (SELECT item_id FROM inv_count_lines WHERE count_id=$1)`, [id]);
    ct.uncounted = u;
    return ct;
  }
  r.get('/inv-counts', counter, wrap(async (_req, res) => {
    const list = await db.all(`SELECT c.*, s.name AS started_by_name, (SELECT count(*)::int FROM inv_count_lines WHERE count_id = c.id) AS lines
      FROM inv_counts c LEFT JOIN staff s ON s.id = c.started_by ORDER BY c.id DESC LIMIT 20`);
    const open = list.find(c => c.status === 'open');
    res.json({ list, open: open ? await countState(open.id) : null });
  }));
  r.get('/inv-counts/:id', counter, wrap(async (req, res) => {
    const ct = await countState(Number(req.params.id));
    if (!ct) throw new Bad('Count not found.', 404);
    res.json(ct);
  }));
  r.post('/inv-counts', manager, wrap(async (req, res) => {
    const name = str((req.body || {}).name, 80) || `Inventory count ${new Date().getFullYear()}`;
    if (await db.one("SELECT id FROM inv_counts WHERE status='open'")) throw new Bad('A count is already going. Finish or cancel it first.');
    const ct = await db.one('INSERT INTO inv_counts(name, started_by) VALUES ($1,$2) RETURNING id', [name, req.staff.id]);
    await log(req.staff.id, 'count_start', name);
    res.json(await countState(ct.id));
  }));
  // Count an item: add what's on this shelf to the count (an item can sit in more than one place), or set the total.
  // Setting the total is a fresh count, so on_hand_at starts over too; otherwise earlier sales would be taken off twice.
  r.post('/inv-counts/:id/count', counter, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const b = req.body || {};
    const qty = num(b.qty);
    if (!Number.isFinite(qty) || qty < 0 || qty > 100000) throw new Bad('Type how many you counted.');
    await db.tx(async c => {
      const ct = (await c.query("SELECT * FROM inv_counts WHERE id=$1 AND status='open'", [id])).rows[0];
      if (!ct) throw new Bad('This count is finished. Start a new one.');
      const it = (await c.query('SELECT id, on_hand FROM items WHERE id=$1', [Number(b.item_id)])).rows[0];
      if (!it) throw new Bad('Item not found.', 404);
      await c.query(`INSERT INTO inv_count_lines(count_id, item_id, counted, on_hand_at, counted_by) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (count_id, item_id) DO UPDATE SET counted = CASE WHEN $6 THEN inv_count_lines.counted + EXCLUDED.counted ELSE EXCLUDED.counted END,
          on_hand_at = CASE WHEN $6 THEN inv_count_lines.on_hand_at ELSE EXCLUDED.on_hand_at END,
          counted_by = EXCLUDED.counted_by, counted_at = now()`, [id, it.id, qty, it.on_hand, req.staff.id, b.mode === 'add']);
    });
    res.json(await countState(id));
  }));
  r.delete('/inv-counts/:id/lines/:item', counter, wrap(async (req, res) => {
    await db.q("DELETE FROM inv_count_lines l USING inv_counts c WHERE c.id = l.count_id AND c.status='open' AND l.count_id=$1 AND l.item_id=$2", [Number(req.params.id), Number(req.params.item)]);
    res.json(await countState(Number(req.params.id)));
  }));
  // Post it: every counted item gets its counted number (plus or minus what sold or came in since it was counted)
  r.post('/inv-counts/:id/post', manager, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const zero = !!(req.body || {}).zero_uncounted;
    let changed = 0;
    await db.tx(async c => {
      const ct = (await c.query("SELECT * FROM inv_counts WHERE id=$1 AND status='open' FOR UPDATE", [id])).rows[0];
      if (!ct) throw new Bad('This count was already posted.');
      const lines = (await c.query('SELECT * FROM inv_count_lines WHERE count_id=$1', [id])).rows;
      if (!lines.length) throw new Bad('Nothing has been counted yet.');
      for (const l of lines) {
        const it = (await c.query('SELECT on_hand FROM items WHERE id=$1', [l.item_id])).rows[0];
        const to = Math.max(0, num(Number(l.counted) + Number(it.on_hand) - Number(l.on_hand_at)));
        if (await adjust(c, l.item_id, to, 'count', ct.name, req.staff.id, id)) changed++;
      }
      if (zero) {
        const rest = (await c.query(`SELECT id FROM items WHERE active AND category <> 'service' AND on_hand <> 0 AND id NOT IN (SELECT item_id FROM inv_count_lines WHERE count_id=$1)`, [id])).rows;
        for (const it of rest) if (await adjust(c, it.id, 0, 'count', ct.name + ' (not found on the shelves)', req.staff.id, id)) changed++;
      }
      await c.query("UPDATE inv_counts SET status='posted', posted_by=$2, posted_at=now(), zero_uncounted=$3 WHERE id=$1", [id, req.staff.id, zero]);
    });
    await log(req.staff.id, 'count_post', `Count ${id}: ${changed} items changed${zero ? ', uncounted set to 0' : ''}`);
    res.json(await countState(id));
  }));
  r.get('/inv-counts/:id/uncounted', counter, wrap(async (req, res) => {
    res.json(await db.all(`SELECT id, part_no, description, brand, on_hand, cost FROM items WHERE active AND category <> 'service' AND on_hand <> 0
      AND id NOT IN (SELECT item_id FROM inv_count_lines WHERE count_id=$1) ORDER BY brand, part_no, description LIMIT 3000`, [Number(req.params.id)]));
  }));
  r.post('/inv-counts/:id/cancel', manager, wrap(async (req, res) => {
    await db.q("UPDATE inv_counts SET status='cancelled' WHERE id=$1 AND status='open'", [Number(req.params.id)]);
    await log(req.staff.id, 'count_cancel', `Count ${req.params.id}`);
    res.json({ ok: true });
  }));
  return r;
};
