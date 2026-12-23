'use strict';
// Part labels, 2.25 in wide by 1.25 in tall (one label per page, for a label printer):
// brand, part number, description and a Code 128 barcode of the item's barcode or part number.
const PDFDocument = require('pdfkit');

// Code 128 bar widths for codes 0-106 (each is 6 alternating bar/space widths; 106 is the stop with 7)
const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

// Code set B (printable ASCII 32-126); returns the list of module widths, bar first
function code128(text) {
  const s = String(text).replace(/[^\x20-\x7e]/g, '');
  const codes = [104, ...[...s].map(ch => ch.charCodeAt(0) - 32)];
  const check = codes.reduce((t, c, i) => t + c * (i || 1), 0) % 103;
  return [...codes, check, 106].map(c => C128[c]).join('').split('').map(Number);
}

function labels(items) {
  return new Promise((resolve, reject) => {
    const W = 162, H = 90; // 2.25 x 1.25 inches
    const doc = new PDFDocument({ size: [W, H], margin: 0, autoFirstPage: false, info: { Title: 'Part labels', Author: 'Brenham Repair Center' } });
    const parts = [];
    doc.on('data', b => parts.push(b)); doc.on('end', () => resolve(Buffer.concat(parts))); doc.on('error', reject);
    for (const it of items) {
      for (let n = 0; n < it.qty; n++) {
        doc.addPage({ size: [W, H], margin: 0 });
        const pad = 6;
        doc.fillColor('black').font('Helvetica-Bold').fontSize(8).text((it.brand || '').toUpperCase(), pad, 5, { width: W - pad * 2, lineBreak: false, ellipsis: true });
        doc.font('Helvetica-Bold').fontSize(11).text(it.part_no || '', pad, 14, { width: W - pad * 2, lineBreak: false, ellipsis: true });
        doc.font('Helvetica').fontSize(7.5).text(it.description || '', pad, 27, { width: W - pad * 2, height: 18, ellipsis: true });
        const code = it.barcode || it.part_no;
        if (code) {
          const mods = code128(code);
          const total = mods.reduce((t, m) => t + m, 0);
          const quiet = 6;
          const mw = Math.min(1.4, (W - quiet * 2) / total);
          let x = (W - total * mw) / 2;
          const y = 47, bh = 30;
          mods.forEach((m, i) => { if (i % 2 === 0) doc.rect(x, y, m * mw, bh).fill('black'); x += m * mw; });
          doc.font('Helvetica').fontSize(6.5).fillColor('black').text(code, 0, y + bh + 2, { width: W, align: 'center', lineBreak: false });
        }
      }
    }
    if (!items.length) doc.addPage({ size: [W, H], margin: 0 });
    doc.end();
  });
}
module.exports = { labels, code128 };
