'use strict';
// Reads the first sheet of an Excel (.xlsx) file into CSV text, so the importers handle it like a CSV export.
const readXlsx = require('read-excel-file/node');

// Excel dates have no time zone: the reader gives them as midnight UTC, so read the UTC date (YYYY-MM-DD)
const day = d => d.toISOString().slice(0, 10);
const cell = v => {
  if (v == null) return '';
  const s = v instanceof Date ? day(v) : String(v).trim();
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// Every sheet of the workbook: [{ sheet, data: [[cell, ...], ...] }]
async function xlsxSheets(buf) {
  const fn = readXlsx.default || readXlsx;
  const out = await fn(buf);
  return Array.isArray(out) && out[0] && out[0].data ? out : [{ sheet: 'Sheet1', data: out }];
}

async function xlsxToCsv(buf) {
  const fn = readXlsx.default || readXlsx;
  const sheets = await fn(buf);
  const rows = Array.isArray(sheets) && sheets[0] && sheets[0].data ? sheets[0].data : sheets;
  return rows.map(r => r.map(cell).join(',')).join('\n');
}
module.exports = { xlsxToCsv, xlsxSheets, day };

// Row fill colors the staff set by hand, per sheet: { 'Tag #1': { 5: 'FFF2CC' } } (row numbers count from 1, as in Excel).
// A row gets a color when most of its colored cells share it; white and the stripe gray don't count.
function xlsxRowFills(buf) {
  const { unzipSync, strFromU8 } = require('fflate');
  let files;
  try { files = unzipSync(new Uint8Array(buf)); } catch { return {}; }
  const read = p => (files[p] ? strFromU8(files[p]) : '');
  const attr = (s, a) => { const m = s.match(new RegExp(`\\b${a}="([^"]*)"`)); return m ? m[1] : null; };
  const unxml = s => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'");
  const styles = read('xl/styles.xml');
  const fills = [...(styles.match(/<fills[^>]*>([\s\S]*?)<\/fills>/) || ['', ''])[1].matchAll(/<fill>([\s\S]*?)<\/fill>|<fill\/>/g)].map(m => {
    const f = m[1] || '';
    if (!/patternType="solid"/.test(f)) return null;
    const fg = f.match(/<fgColor[^>]*\brgb="([0-9A-Fa-f]{6,8})"/);
    return fg ? fg[1].slice(-6).toUpperCase() : null;
  });
  const xfs = [...(styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/) || ['', ''])[1].matchAll(/<xf\b[^>]*>/g)].map(m => fills[Number(attr(m[0], 'fillId'))] || null);
  const rels = Object.fromEntries([...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)].map(m => [attr(m[0], 'Id'), attr(m[0], 'Target')]));
  const out = {};
  for (const m of read('xl/workbook.xml').matchAll(/<sheet\b[^>]*>/g)) {
    const name = unxml(attr(m[0], 'name') || ''); const t = rels[attr(m[0], 'r:id')];
    if (!t) continue;
    const xml = read(t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''));
    const rows = {};
    for (const r of xml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
      const n = Number(attr(r[1], 'r')); const count = {};
      for (const c of r[2].matchAll(/<c\b([^>]*?)(?:\/>|>)/g)) {
        const col = (attr(c[1], 'r') || '').replace(/\d+/g, '');
        if (col.length > 1 || col > 'I') continue;
        const f = xfs[Number(attr(c[1], 's') || 0)];
        if (f && f !== 'FFFFFF' && f !== 'F6F8F9') count[f] = (count[f] || 0) + 1;
      }
      const best = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= 3) rows[n] = best[0];
    }
    out[name] = rows;
  }
  return out;
}
module.exports.xlsxRowFills = xlsxRowFills;
