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
