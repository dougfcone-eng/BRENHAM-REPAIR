'use strict';
// Parts by machine model: blades, belts, filters, plugs.
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const KINDS = ['blade', 'deck belt', 'drive belt', 'air filter', 'oil filter', 'hydro filter', 'fuel filter', 'spark plug', 'service kit', 'other'];

// Does this row fit "Toro TimeCutter SS5000 50 in"? Model names must appear; deck must match when both are known.
function fits(row, text) {
  const t = norm(text);
  const models = row.models.split(',').map(norm).filter(Boolean);
  const brandOk = !row.brand || t.includes(norm(row.brand)) || models.some(m => t.includes(m));
  const hits = models.filter(m => m.length >= 3 && t.includes(m));
  if (!brandOk || !hits.length) return null;
  const code = hits.some(m => /\d/.test(m)); // an exact model code (SS4200, LM2100) beats a family name (TimeCutter)
  const decks = [...String(text).matchAll(/(?:^|[^\dA-Za-z])(\d{2})(?!\d)/g)].map(m => m[1]).filter(d => +d >= 18 && +d <= 80);
  if (row.deck && decks.length && !decks.includes(row.deck)) return null;
  const best = hits.sort((a, b) => b.length - a.length)[0];
  return { best, code, score: (code ? 20 : 1) + (row.deck && decks.includes(row.deck) ? 10 : 0), deckKnown: !!decks.length };
}

module.exports = function modelParts({ Bad, wrap, str, log }) {
  const r = express.Router();
  const manager = auth.requireRole('manager');

  r.get('/model-parts', wrap(async (req, res) => {
    const q = str(req.query.q, 120);
    const rows = await db.all(`SELECT m.*, i.id AS item_id, i.list_price, i.on_hand FROM model_parts m
      LEFT JOIN LATERAL (SELECT id, list_price, on_hand FROM items WHERE active AND m.part_no <> ''
        AND regexp_replace(upper(part_no), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(m.part_no), '[^A-Z0-9]', '', 'g') LIMIT 1) i ON true
      ORDER BY m.brand, m.models, m.deck, m.kind, m.part_no`);
    if (!q) return res.json(rows);
    // A part number typed in (new or old) finds its row too
    const qn = norm(q);
    const out = [];
    for (const m of rows) {
      const old = m.old_part_nos.split('\n').find(o => o && norm(o) === qn);
      if (qn.length >= 5 && (norm(m.part_no) === qn || old)) { out.push({ ...m, score: 100, via_old: old || '' }); continue; }
      const f = fits(m, q);
      if (f) out.push({ ...m, score: f.score, code: f.code, best: f.best });
    }
    // If the model code matched for a kind of part, drop the family-name-only guesses for that kind
    const coded = new Set(out.filter(m => m.code).map(m => m.kind));
    // "Super Recycler" beats "Recycler" for the same kind of part
    for (let i = out.length - 1; i >= 0; i--) if (out[i].best && out.some(o => o !== out[i] && o.kind === out[i].kind && o.best && o.best.length > out[i].best.length && o.best.includes(out[i].best))) out.splice(i, 1);
    for (let i = out.length - 1; i >= 0; i--) if (!out[i].code && !out[i].via_old && out[i].score < 100 && coded.has(out[i].kind)) out.splice(i, 1);
    out.sort((a, b) => b.score - a.score || a.kind.localeCompare(b.kind));
    res.json(out.slice(0, 40).map(({ best, code, score, ...m }) => m));
  }));

  const fields = b => {
    const f = {
      brand: str(b.brand, 40), models: str(b.models, 300), deck: str(b.deck, 4).replace(/\D/g, ''),
      kind: KINDS.includes(b.kind) ? b.kind : 'other', part_no: str(b.part_no, 60).toUpperCase(),
      old_part_nos: [...new Set(String(b.old_part_nos || '').split(/[\n,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean))].join('\n').slice(0, 600),
      description: str(b.description, 200), qty: Math.max(1, Math.min(99, Number(b.qty) || 1)), note: str(b.note, 300)
    };
    if (!f.models) throw new Bad('Type the model names it fits, like TimeCutter, SS4200.');
    if (!f.part_no && !f.description) throw new Bad('Type the part number or what the part is.');
    return f;
  };
  const COLS = ['brand', 'models', 'deck', 'kind', 'part_no', 'old_part_nos', 'description', 'qty', 'note'];

  r.post('/model-parts', manager, wrap(async (req, res) => {
    const f = fields(req.body || {});
    const m = await db.one(`INSERT INTO model_parts(${COLS}) VALUES (${COLS.map((_, i) => '$' + (i + 1))}) RETURNING *`, COLS.map(k => f[k]));
    await log(req.staff.id, 'model_part_add', `${m.brand} ${m.models} ${m.deck}: ${m.kind} ${m.part_no}`);
    res.json(m);
  }));
  r.patch('/model-parts/:id', manager, wrap(async (req, res) => {
    const id = Number(req.params.id);
    const cur = await db.one('SELECT * FROM model_parts WHERE id=$1', [id]);
    if (!cur) throw new Bad('Not found.', 404);
    const f = fields({ ...cur, ...req.body });
    // Renumbered: keep the old number
    if (cur.part_no && norm(cur.part_no) !== norm(f.part_no)) f.old_part_nos = [...new Set([cur.part_no, ...f.old_part_nos.split('\n')].filter(x => x && norm(x) !== norm(f.part_no)))].join('\n');
    const m = await db.one(`UPDATE model_parts SET ${COLS.map((k, i) => `${k}=$${i + 2}`)}, updated_at=now() WHERE id=$1 RETURNING *`, [id, ...COLS.map(k => f[k])]);
    await log(req.staff.id, 'model_part_edit', `${m.brand} ${m.models}: ${cur.part_no} → ${m.part_no}`);
    res.json(m);
  }));
  r.delete('/model-parts/:id', manager, wrap(async (req, res) => {
    const m = await db.one('DELETE FROM model_parts WHERE id=$1 RETURNING *', [Number(req.params.id)]);
    if (m) await log(req.staff.id, 'model_part_delete', `${m.brand} ${m.models}: ${m.kind} ${m.part_no}`);
    res.json({ ok: true });
  }));
  return r;
};
module.exports.fits = fits;
