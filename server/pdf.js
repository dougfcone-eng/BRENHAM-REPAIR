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
  return make(`Receipt S-${s.number}`, doc => drawReceipt(doc, s, shop, signature));
}

// A sale charged to an account prints as an invoice
function drawReceipt(doc, s, shop, signature) {
    const charged = s.payments.some(p => p.method === 'account');
    const label = s.kind === 'estimate' ? 'Estimate' : s.kind === 'order' ? 'Sales order' : charged || s.wo_id ? 'Invoice' : 'Receipt';
    const pre = s.kind === 'estimate' ? 'E' : s.kind === 'order' ? 'O' : 'S';
    header(doc, shop, `${s.status === 'void' ? 'VOID · ' : ''}${label} ${pre}-${s.number}`, fmtWhen(s.paid_at || s.created_at));
    if (s.kind === 'estimate' && s.valid_until) { doc.font('Helvetica-Bold').fontSize(11).text(`Prices good until ${fmtDate(s.valid_until)} (90 days)`); doc.moveDown(0.4); }
    if (s.customer_id) {
      doc.font('Helvetica-Bold').fontSize(12).text(s.customer_name || '');
      doc.font('Helvetica').fontSize(11);
      if (s.customer_company) doc.text(s.customer_company);
      if (s.customer_phone) doc.text(fmtPhone(s.customer_phone));
      doc.moveDown(0.6);
    }
    const line = l => `${l.qty !== 1 ? l.qty + ' × ' : ''}${l.description}${l.part_no ? '  ' + l.part_no : ''}${l.serial ? '\nSerial ' + l.serial : ''}${l.qty !== 1 ? `\n${money(l.price)} each` : ''}`;
    const heading = t => { doc.moveDown(0.5); if (doc.y > 690) doc.addPage(); doc.font('Helvetica-Bold').fontSize(12).fillColor('#3b2412').text(t, 54); doc.fillColor('black').moveDown(0.2); };
    const w = s.repair;
    if (w) {
      heading(`Repair #${w.number} · tag ${s.wo_tag}`);
      const kv = (k, v) => { if (!v) return; doc.font('Helvetica-Bold').fontSize(10.5).text(k + ': ', 54, doc.y, { continued: true, width: 504 }).font('Helvetica').text(String(v)); };
      kv('Machine', [w.unit_brand && !String(w.unit_text).includes(w.unit_brand) ? w.unit_brand : '', w.unit_text].filter(Boolean).join(' '));
      kv('Serial number', w.serial);
      kv('Checked in', fmtWhen(w.created_at));
      kv('Technician', w.tech_name);
      kv('Customer said', w.problem);
      kv('Work done', w.work_done);
      doc.moveDown(0.3);
    }
    if (w) {
      // Group the charges so the customer sees the work and the parts installed
      const labor = s.lines.filter(l => ['labor', 'service'].includes(l.kind));
      const parts = s.lines.filter(l => ['part', 'accessory', 'equipment'].includes(l.kind));
      const other = s.lines.filter(l => !labor.includes(l) && !parts.includes(l));
      if (labor.length) { heading('Labor and service'); for (const l of labor) row(doc, line(l), money(l.qty * l.price)); }
      if (parts.length) { heading('Parts installed'); for (const l of parts) row(doc, line(l), money(l.qty * l.price)); }
      if (other.length) { heading('Other'); for (const l of other) row(doc, line(l), money(l.qty * l.price)); }
      if (s.warranty_lines && s.warranty_lines.length) {
        heading('Warranty work: no charge to you');
        const brands = [...new Set((s.warranty_claims || []).map(k => k.brand).filter(Boolean))];
        doc.font('Helvetica-Oblique').fontSize(10).text(`Covered under the ${brands.length ? brands.join(' / ') + ' ' : 'manufacturer\'s '}warranty.`, 54).moveDown(0.2);
        for (const l of s.warranty_lines) {
          const kind = l.kind === 'labor' ? 'Labor: ' : l.kind === 'service' ? 'Service: ' : 'Part: ';
          row(doc, `${l.qty !== 1 ? l.qty + ' × ' : ''}${kind}${l.description || (l.kind === 'labor' ? 'Labor' : '')}${l.part_no ? '  ' + l.part_no : ''}`, 'Warranty');
        }
      }
    } else {
      row(doc, 'Item', 'Amount', { bold: true });
      for (const l of s.lines) row(doc, line(l), money(l.qty * l.price));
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
      doc.image(signature, 54, doc.y + 2, { fit: [320, 100] });
      doc.y += 108;
      doc.text(`${s.signed_name} · ${fmtWhen(s.signed_at)}`);
      if (s.payments.some(p => p.method === 'account')) doc.text('I agree to pay the amount charged to my account.');
    }
    doc.moveDown(1.5).font('Helvetica').fontSize(11).text('Thank you for your business!', { align: 'center', width: 504 });
}

// Monthly statement: balance forward, charges and payments for the month,
// what is owed now with its age, then a copy of every unpaid invoice.
function statement(st, shop, invoices) {
  return make(`Statement ${st.customer.name} ${st.month}`, doc => drawStatement(doc, st, shop, invoices));
}
function statements(list, shop) {
  return make('Statements', doc => list.forEach((x, i) => { if (i) doc.addPage(); drawStatement(doc, x.st, shop, x.invoices); }));
}
function drawStatement(doc, st, shop, invoices) {
  const c = st.customer;
  header(doc, shop, 'Statement', `${fmtDate(st.start)} to ${fmtDate(st.end)}`);
  const y0 = doc.y;
  doc.font('Helvetica-Bold').fontSize(12).text(c.name, 54, y0);
  doc.font('Helvetica').fontSize(11);
  if (c.company) doc.text(c.company);
  if (c.address) doc.text(c.address, { width: 260 });
  if (c.phone) doc.text(fmtPhone(c.phone));
  const yL = doc.y;
  doc.roundedRect(370, y0 - 4, 188, 58, 6).fillAndStroke('#f1f1f1', '#999').fillColor('#000');
  doc.font('Helvetica').fontSize(10).text('Amount due', 380, y0 + 2, { width: 168 });
  doc.font('Helvetica-Bold').fontSize(20).text(money(st.closing), 380, y0 + 16, { width: 168 });
  doc.y = Math.max(yL, y0 + 62) + 10; doc.x = 54;
  row(doc, 'Date', 'Amount', { bold: true });
  row(doc, `Balance on ${fmtDate(st.start)}`, money(st.opening));
  for (const e of st.activity) {
    row(doc, `${fmtDate(e.date)}   ${e.kind === 'charge' ? `Invoice S-${e.sale_number}` : `Payment, thank you (${e.how}${e.ref ? ' ' + e.ref : ''}) on S-${e.sale_number}`}`,
      (e.kind === 'charge' ? '' : '−') + money(e.amount));
  }
  if (!st.activity.length) row(doc, 'No charges or payments this month', '');
  row(doc, `Balance on ${fmtDate(st.end)}`, money(st.closing), { bold: true, size: 13, line: true });
  doc.moveDown(0.8);
  const a = st.aging;
  doc.font('Helvetica-Bold').fontSize(11).text('How old the balance is', 54);
  doc.moveDown(0.2);
  const cols = [['Current', a.current], ['31–60 days', a.d30], ['61–90 days', a.d60], ['Over 90 days', a.d90]];
  const yA = doc.y;
  cols.forEach(([k, v], i) => {
    doc.font('Helvetica').fontSize(10).text(k, 54 + i * 126, yA, { width: 120 });
    doc.font('Helvetica-Bold').fontSize(12).text(money(v), 54 + i * 126, yA + 14, { width: 120 });
  });
  doc.y = yA + 40; doc.x = 54;
  if (st.unpaid.length) {
    doc.moveDown(0.6).font('Helvetica-Bold').fontSize(11).text('Unpaid invoices (copies attached)');
    for (const u of st.unpaid) row(doc, `${fmtDate(u.date)}   Invoice S-${u.sale_number}`, money(u.amount));
  }
  doc.moveDown(1).font('Helvetica').fontSize(10).fillColor('#333')
    .text(`Please pay by mail or at the counter. Questions? Call ${shop.phone || 'us'}. Please write the invoice numbers on your check.`, 54, doc.y, { width: 504 })
    .fillColor('#000');
  for (const inv of invoices) { doc.addPage(); drawReceipt(doc, inv.sale, shop, inv.signature); }
}

function ticket(w, shop) {
  return make(`Repair ticket tag ${w.tag_label}`, doc => {
    header(doc, shop, `Repair ticket · tag ${w.tag_label}`, `Repair #${w.number} · checked in ${fmtWhen(w.created_at)}`);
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
      .text(`Keep this ticket. Your machine is on tag ${w.tag_label}. Call ${shop.phone || 'us'} to check on it.`, { width: 504 });
  });
}

module.exports = { receipt, ticket, statement, statements };
