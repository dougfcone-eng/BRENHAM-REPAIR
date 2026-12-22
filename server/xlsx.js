'use strict';
// Reads the first sheet of an Excel (.xlsx) file into CSV text, so the importers handle it like a CSV export.
const readXlsx = require('read-excel-file/node');

const day = d => d.toLocaleDateString('en-CA', { timeZone: 'America/Chicago' }); // YYYY-MM-DD, shop time
const cell = v => {
  if (v == null) return '';
  const s = v instanceof Date ? day(v) : String(v).trim();
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

async function xlsxToCsv(buf) {
  const fn = readXlsx.default || readXlsx;
  const sheets = await fn(buf);
  const rows = Array.isArray(sheets) && sheets[0] && sheets[0].data ? sheets[0].data : sheets;
  return rows.map(r => r.map(cell).join(',')).join('\n');
}
module.exports = { xlsxToCsv };
