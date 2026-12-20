'use strict';
// PDFs of receipts and repair tickets, to email or text to the customer
// from the device's share menu.
const path = require('path');
const PDFDocument = require('pdfkit');

const LOGO = path.join(__dirname, 'logo-pdf.jpg');
const money = n => '$' + Number(n || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fmtPhone = p => (p && p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || '');
const fmtWhen = d => (d ? new Date(d).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const fmtDate = d => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric' }) : '');
const PAY = { cash: 'Cash', check: 'Check', card: 'Card', account: 'Charged to account', ach: 'ACH / bank transfer', finance: 'Lender financing' };

function make(title, draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'LETTER', margin: 54, info: { Title: title, Author: 'Brenham Repair Center' } });
    const parts = [];
    doc.on('data', b => parts.push(b));
    doc.on('end', () => resolve(Buffer.concat(parts)));
    doc.on('error', reject);
    try { draw(doc); doc.end(); } catch (e) { reject(e); }
  });
}

function header(doc, shop, title, sub) {
  doc.image(LOGO, 54, 44, { width: 150 });
  doc.font('Helvetica').fontSize(10).fillColor('#333')
    .text(shop.address || '', 300, 50, { width: 258, align: 'right' })
    .text(shop.phone || '', { width: 258, align: 'right' })
    .text(shop.hours || '', { width: 258, align: 'right' });
  doc.moveTo(54, 125).lineTo(558, 125).strokeColor('#bbb').stroke();
  doc.fillColor('#000').font('Helvetica-Bold').fontSize(20).text(title, 54, 140);
  if (sub) doc.font('Helvetica').fontSize(11).fillColor('#444').text(sub);
  doc.fillColor('#000').moveDown(0.8);
}

// Two columns: description on the left, amount on the right
function row(doc, left, right, opt = {}) {
  const y = doc.y;
  doc.font(opt.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opt.size || 11);
  const h = Math.max(doc.heightOfString(left, { width: 380 }), doc.heightOfString(right || ' ', { width: 120 }));
  if (y + h > 720) doc.addPage();
  const y2 = doc.y;
  if (opt.line) doc.moveTo(54, y2 - 3).lineTo(558, y2 - 3).strokeColor('#999').stroke();
  doc.text(left, 54, y2, { width: 380 });
  if (right) doc.text(right, 438, y2, { width: 120, align: 'right' });
  doc.y = y2 + h + 4;
  doc.x = 54;
}

function receipt(s, shop, signature) {
  return make(`Receipt S-${s.number}`, doc => {
    header(doc, shop, `${s.status === 'void' ? 'VOID · ' : ''}Receipt S-${s.number}`, fmtWhen(s.paid_at || s.created_at));
    if (s.customer_id) {
      doc.font('Helvetica-Bold').fontSize(12).text(s.customer_name || '');
      doc.font('Helvetica').fontSize(11);
      if (s.customer_company) doc.text(s.customer_company);
      if (s.customer_phone) doc.text(fmtPhone(s.customer_phone));
      doc.moveDown(0.6);
    }
    if (s.wo_id) { doc.font('Helvetica').fontSize(11).text(`Repair tag ${s.wo_tag} (repair #${s.wo_number})`); doc.moveDown(0.6); }
    row(doc, 'Item', 'Amount', { bold: true });
    for (const l of s.lines) {
      const d = `${l.qty !== 1 ? l.qty + ' × ' : ''}${l.description}${l.part_no ? '  ' + l.part_no : ''}${l.serial ? '\nSerial ' + l.serial : ''}${l.qty !== 1 ? `\n${money(l.price)} each` : ''}`;
      row(doc, d, money(l.qty * l.price));
    }
    doc.moveDown(0.3);
    row(doc, 'Subtotal', money(s.subtotal), { line: true });
    row(doc, s.tax_mode === 'tax' ? `Sales tax ${Number(s.tax_rate)}%` : s.tax_mode === 'ag' ? `No sales tax: Ag/Timber ${s.ag_number}` : `No sales tax: ${s.exempt_note}`, money(s.tax));
    row(doc, 'Total', money(s.total), { bold: true, size: 13, line: true });
    for (const p of s.payments) {
      row(doc, `${PAY[p.method]}${p.check_no ? ' #' + p.check_no : ''}${p.lender ? ' · ' + p.lender : ''}${p.method === 'account' ? ' (to pay later)' : ''}`, money(p.amount));
      if (p.method === 'cash' && p.tendered > p.amount) row(doc, `Cash handed ${money(p.tendered)} · change`, money(p.tendered - p.amount));
    }
    if (s.balance > 0) row(doc, 'Still owed', money(s.balance), { bold: true, line: true });
    if (signature) {
      doc.moveDown(1);
      if (doc.y > 600) doc.addPage();
      doc.font('Helvetica').fontSize(10).text('Signed:');
      doc.image(signature, 54, doc.y + 2, { width: 320 });
      doc.y += 108;
      doc.text(`${s.signed_name} · ${fmtWhen(s.signed_at)}`);
      if (s.payments.some(p => p.method === 'account')) doc.text('I agree to pay the amount charged to my account.');
    }
    doc.moveDown(1.5).font('Helvetica').fontSize(11).text('Thank you for your business!', { align: 'center', width: 504 });
  });
}

function ticket(w, shop) {
  return make(`Repair ticket tag ${w.tag}`, doc => {
    header(doc, shop, `Repair ticket · tag ${w.tag}`, `Repair #${w.number} · checked in ${fmtWhen(w.created_at)}`);
    const pairs = [['Customer', w.customer_name], ['Phone', fmtPhone(w.customer_phone)], ['Machine', w.unit_text], ['Serial', w.serial],
      ['Promised by', fmtDate(w.promised_on)], ['Estimate', w.estimate != null ? money(w.estimate) : '']].filter(p => p[1]);
    for (const [k, v] of pairs) {
      const y = doc.y;
      doc.font('Helvetica-Bold').fontSize(11).text(k, 54, y, { width: 110 });
      doc.font('Helvetica').text(v, 170, y, { width: 388 });
      doc.x = 54; doc.moveDown(0.25);
    }
    doc.moveDown(0.6).font('Helvetica-Bold').fontSize(13).text('Problem');
    doc.font('Helvetica').fontSize(11).text(w.problem || '', { width: 504 });
    if (w.lines && w.lines.length) {
      doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).text('Parts and labor');
      doc.moveDown(0.2);
      for (const l of w.lines) row(doc, `${l.kind === 'labor' ? 'Labor: ' : ''}${l.description}${l.part_no ? '  ' + l.part_no : ''}${l.qty !== 1 ? ` × ${l.qty}` : ''}${l.warranty ? '  (warranty)' : ''}`, l.warranty ? 'covered' : money(l.qty * l.price));
    }
    doc.moveDown(1.2).font('Helvetica').fontSize(10).fillColor('#444')
      .text(`Keep this ticket. Your machine is on tag ${w.tag}. Call ${shop.phone || 'us'} to check on it.`, { width: 504 });
  });
}

module.exports = { receipt, ticket };
