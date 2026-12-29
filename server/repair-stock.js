'use strict';
// Ties the parts on a repair to inventory, so they come out of stock.
// Parts the customer pays for come out when the sale is paid (sales.js). Warranty parts never
// go on a sale, so they come out here, when the repair is picked up.
const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const SQL_NORM = col => `regexp_replace(upper(${col}), '[^A-Z0-9]', '', 'g')`;

// The one inventory part with this part number or barcode. Nothing when it isn't there, or when two could match.
async function findPart(c, partNo) {
  const n = norm(partNo);
  if (!n) return null;
  const hits = (await c.query(`SELECT * FROM items WHERE active AND category IN ('part','accessory')
    AND (${SQL_NORM('part_no')} = $1 OR ${SQL_NORM('barcode')} = $1)`, [n])).rows;
  if (hits.length < 2) return hits[0] || null;
  const typed = String(partNo).trim().toUpperCase();
  const exact = hits.filter(i => i.part_no.toUpperCase() === typed || i.barcode.toUpperCase() === typed);
  return exact.length === 1 ? exact[0] : null;
}

// Parts typed on the repair before they were tied to inventory
async function linkParts(c, woId) {
  const lines = (await c.query("SELECT id, part_no FROM wo_lines WHERE wo_id=$1 AND kind='part' AND item_id IS NULL AND part_no <> ''", [woId])).rows;
  for (const l of lines) {
    const it = await findPart(c, l.part_no);
    if (it) await c.query('UPDATE wo_lines SET item_id=$2 WHERE id=$1', [l.id, it.id]);
  }
}

// Set how many of one warranty line are out of stock, and note it under Adjustments
async function takeOut(c, line, qty, note, staffId) {
  const diff = Number(qty) - Number(line.stock_out);
  if (!diff || !line.item_id) return;
  const it = (await c.query('UPDATE items SET on_hand = on_hand - $2, updated_at=now() WHERE id=$1 RETURNING on_hand, cost', [line.item_id, diff])).rows[0];
  if (!it) return;
  await c.query("INSERT INTO inv_adjustments(item_id, from_qty, to_qty, reason, note, cost, staff_id) VALUES ($1,$2,$3,'warranty_repair',$4,$5,$6)",
    [line.item_id, Number(it.on_hand) + diff, it.on_hand, note, it.cost, staffId]);
  await c.query('UPDATE wo_lines SET stock_out=$2 WHERE id=$1', [line.id, qty]);
}

// After a repair's status changes: picked up takes its warranty parts out, reopening puts them back.
// Safe to run twice: each line remembers how many it already took.
async function settleWarranty(c, woId, staffId) {
  const w = (await c.query('SELECT number, status FROM work_orders WHERE id=$1 FOR UPDATE', [woId])).rows[0];
  if (!w) return;
  const out = w.status === 'picked_up';
  if (out) await linkParts(c, woId);
  const lines = (await c.query("SELECT * FROM wo_lines WHERE wo_id=$1 AND kind='part' AND item_id IS NOT NULL ORDER BY id FOR UPDATE", [woId])).rows;
  for (const l of lines) await takeOut(c, l, out && l.warranty ? l.qty : 0, `Repair #${w.number}${out ? '' : ' reopened'}`, staffId);
}

module.exports = { findPart, linkParts, takeOut, settleWarranty };
