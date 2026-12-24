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
const PAY = { cash: 'Cash', check: 'Check', card: 'Card', account: 'Charged to account', ach: 'ACH / bank transfer', finance: 'Lender financing', shopcheck: 'Shop check', checkhold: 'Refund after your check clears' };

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
    const label = s.kind === 'return' ? 'Return receipt' : s.kind === 'estimate' ? 'Estimate' : s.kind === 'order' ? 'Sales order' : charged || s.wo_id ? 'Invoice' : 'Receipt';
    const pre = s.kind === 'return' ? 'R' : s.kind === 'estimate' ? 'E' : s.kind === 'order' ? 'O' : 'S';
    header(doc, shop, `${s.status === 'void' ? 'VOID · ' : ''}${label} ${pre}-${s.number}`, fmtWhen(s.paid_at || s.created_at));
    if (s.kind === 'return') { doc.font('Helvetica-Bold').fontSize(11).text(`Returned from ${s.return_of_sale ? 'S-' + s.return_of_sale.number : 'an earlier sale'}. Reason: ${s.return_reason}`); doc.moveDown(0.4); }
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
    // One repair, or several checked out together: each repair's report, then its charges
    const reps = s.repairs && s.repairs.length ? s.repairs : s.repair ? [{ ...s.repair, tag_label: s.wo_tag, warranty_lines: s.warranty_lines, warranty_claims: s.warranty_claims }] : [];
    const many = reps.length > 1;
    const charges = (lines, title) => {
      const labor = lines.filter(l => ['labor', 'service'].includes(l.kind));
      const parts = lines.filter(l => ['part', 'accessory', 'equipment'].includes(l.kind));
      const other = lines.filter(l => !labor.includes(l) && !parts.includes(l));
      if (labor.length) { heading(`${title}Labor and service`); for (const l of labor) row(doc, line(l), money(l.qty * l.price)); }
      if (parts.length) { heading(`${title}Parts installed`); for (const l of parts) row(doc, line(l), money(l.qty * l.price)); }
      if (other.length) { heading(`${title}Other`); for (const l of other) row(doc, line(l), money(l.qty * l.price)); }
    };
    if (reps.length) {
      if (many) { doc.font('Helvetica-Bold').fontSize(11).text(`${reps.length} repairs on this invoice: ${reps.map(r => `#${r.number} (tag ${r.tag_label})`).join(', ')}`, 54); doc.moveDown(0.3); }
      for (const w of reps) {
        heading(`Repair #${w.number} · tag ${w.tag_label}`);
        const kv = (k, v) => { if (!v) return; doc.font('Helvetica-Bold').fontSize(10.5).text(k + ': ', 54, doc.y, { continued: true, width: 504 }).font('Helvetica').text(String(v)); };
        kv('Machine', [w.unit_brand && !String(w.unit_text).includes(w.unit_brand) ? w.unit_brand : '', w.unit_text].filter(Boolean).join(' '));
        kv('Serial number', w.serial);
        kv('Bar', w.bar_size || w.bar_serial ? [w.bar_size && w.bar_size + ' in', w.bar_pitch && w.bar_pitch.replace('LP', ' low profile') + ' pitch', w.bar_gauge && w.bar_gauge + ' gauge', w.bar_serial && 'serial ' + w.bar_serial].filter(Boolean).join(', ') : '');
        kv('Battery serial numbers', (w.battery_serials || '').split('\n').filter(Boolean).join(', '));
        kv('Hour meter', w.hours);
        kv('Checked in', fmtWhen(w.created_at));
        kv('PO number', w.po_number);
        kv('Mechanic', w.tech_name);
        kv('Salesperson', w.salesperson_name);
        kv('Customer said', w.problem);
        kv('Work done', w.work_done);
        doc.moveDown(0.3);
        const mine = many ? s.lines.filter(l => l.wo_id === w.id) : s.lines;
        charges(mine, many ? `Tag ${w.tag_label}: ` : '');
        if (many && mine.length) row(doc, `Repair #${w.number} total`, money(mine.reduce((t, l) => t + l.qty * l.price, 0)), { bold: true, line: true });
        if (w.warranty_lines && w.warranty_lines.length) {
          heading(`${many ? `Tag ${w.tag_label}: ` : ''}Warranty work: no charge to you`);
          const brands = [...new Set((w.warranty_claims || []).map(k => k.brand).filter(Boolean))];
          doc.font('Helvetica-Oblique').fontSize(10).text(`Covered under the ${brands.length ? brands.join(' / ') + ' ' : 'manufacturer\'s '}warranty.`, 54).moveDown(0.2);
          for (const l of w.warranty_lines) {
            const kind = l.kind === 'labor' ? 'Labor: ' : l.kind === 'service' ? 'Service: ' : 'Part: ';
            row(doc, `${l.qty !== 1 ? l.qty + ' × ' : ''}${kind}${l.description || (l.kind === 'labor' ? 'Labor' : '')}${l.part_no ? '  ' + l.part_no : ''}`, 'Warranty');
          }
        }
      }
      if (many) { const rest = s.lines.filter(l => !reps.some(w => w.id === l.wo_id)); if (rest.length) charges(rest, 'Also on this invoice: '); }
    } else {
      row(doc, 'Item', 'Amount', { bold: true });
      for (const l of s.lines) row(doc, line(l), money(l.qty * l.price));
    }
    doc.moveDown(0.3);
    row(doc, 'Subtotal', money(s.subtotal), { line: true });
    row(doc, s.tax_mode === 'tax' ? `Sales tax ${Number(s.tax_rate)}%` : s.tax_mode === 'ag' ? `No sales tax: Ag/Timber ${s.ag_number}` : `No sales tax: ${s.exempt_note}`, money(s.tax));
    row(doc, 'Total', money(s.total), { bold: true, size: 13, line: true });
    for (const p of s.payments) {
      if (p.amount < 0) { row(doc, p.method === 'checkhold' && p.status === 'pending' ? 'Refund: given back once your check clears' : p.method === 'account' ? 'Taken off your account' : `Refunded: ${PAY[p.method]}${p.check_no ? ' #' + p.check_no : ''}`, money(-p.amount)); continue; }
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
    const pairs = [['Customer', w.customer_name], ['Phone', fmtPhone(w.customer_phone)], ['Machine', w.unit_text], ['Serial', w.serial], ['Runs on', { gas: 'Gas', battery: 'Battery', electric: 'Electric' }[w.power] || ''], ['Hour meter', w.hours],
      ['Used for', w.use_type === 'commercial' ? 'Commercial' : w.use_type === 'home' ? 'Homeowner' : ''],
      ['Bar', w.bar_size || w.bar_serial ? [w.bar_size && w.bar_size + ' in', w.bar_pitch && w.bar_pitch.replace('LP', ' low profile') + ' pitch', w.bar_gauge && w.bar_gauge + ' gauge', w.bar_serial && 'serial ' + w.bar_serial].filter(Boolean).join(', ') : ''],
      ['Batteries', (w.battery_serials || '').split('\n').filter(Boolean).join(', ')],
      ['Promised by', fmtDate(w.promised_on)], ['Estimate', [w.estimate_first ? 'Call with an estimate before doing the work' : '', w.estimate != null ? money(w.estimate) : ''].filter(Boolean).join(' · ')],
      ['PO number', w.po_number], ['Pickup / delivery', [{ pickup: 'We pick it up', deliver: 'We deliver it back', both: 'We pick it up and deliver it back' }[w.pickup], w.pickup_note].filter(Boolean).join(' · ')],
      ['Salesperson', w.salesperson_name], ['Mechanic', w.tech_name]].filter(p => p[1]);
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

// Card-on-file permission: a fillable PDF the customer fills in and signs.
// No field for the full card number: the card goes straight into the Gravity machine.
function cardForm(c, shop) {
  return make('Card on file permission', doc => {
    doc.initForm();
    doc.page.margins.bottom = 18; // one page: keep the whole form together
    header(doc, shop, 'Permission to keep a card on file', 'And to charge it each month');
    const shopName = shop.name || 'Brenham Repair Center';
    let y = doc.y;
    const field = (label, name, x, w, value = '', opt = {}) => {
      doc.font('Helvetica').fontSize(9).fillColor('#444').text(label, x, y);
      doc.rect(x, y + 12, w, 22).strokeColor('#888').lineWidth(0.8).stroke();
      doc.formText(name, x + 1, y + 13, w - 2, 20, { value: value || '', fontSize: 11, ...opt });
    };
    const next = (h = 40) => { y += h; };
    const head = t => { doc.font('Helvetica-Bold').fontSize(12).fillColor('#000').text(t, 54, y); y += 17; };

    head('Customer');
    field('Name on the account', 'customer_name', 54, 300, c.name);
    field('Account phone', 'account_phone', 366, 192, c.phone);
    next();
    field('Business (if any)', 'company', 54, 300, c.company);
    field('Email', 'email', 366, 192, c.email);
    next();
    field('Billing address', 'address', 54, 504, c.address);
    next(46);

    head('Card (kept safely by our card processor, Gravity Payments)');
    field('Name on the card', 'cardholder', 54, 250);
    field('Card type (Visa, Mastercard...)', 'card_type', 316, 120);
    field('Last 4 digits', 'last4', 448, 110, '', { maxLength: 4 });
    next();
    field('Expires (MM/YY)', 'expires', 54, 110, '', { maxLength: 5 });
    field('Billing ZIP code', 'zip', 176, 110, '', { maxLength: 10 });
    doc.font('Helvetica').fontSize(9).fillColor('#444').text('The full card number is NOT written on this form. We enter the card straight into our Gravity card machine, which stores it securely. We never keep your card number.', 300, y + 4, { width: 258 });
    next(46);

    head('What to charge');
    doc.rect(54, y, 14, 14).strokeColor('#555').lineWidth(1).stroke(); doc.formCheckbox('charge_balance', 54, y, 14, 14); doc.font('Helvetica').fontSize(11).fillColor('#000').text('Charge my account balance each month', 76, y + 1);
    y += 22;
    doc.rect(54, y, 14, 14).strokeColor('#555').lineWidth(1).stroke(); doc.formCheckbox('charge_fixed', 54, y, 14, 14); doc.text('Charge this set amount each month:  $', 76, y + 1);
    doc.rect(286, y - 4, 90, 22).strokeColor('#888').stroke(); doc.formText('fixed_amount', 287, y - 3, 88, 20, { fontSize: 11 });
    y += 28;
    doc.rect(54, y, 14, 14).strokeColor('#555').lineWidth(1).stroke(); doc.formCheckbox('charge_asked', 54, y, 14, 14); doc.text('Only charge when I ask (no set monthly charge)', 76, y + 1);
    y += 26;
    field('Day of the month to charge (1 to 28)', 'charge_day', 54, 200, '', { maxLength: 2 });
    next(46);

    head('Your permission');
    doc.font('Helvetica').fontSize(10).fillColor('#000').text(
      `I allow ${shopName} to keep the card above on file with its card processor and to charge it as I picked above for parts, service and equipment on my account. ` +
      `I will get a receipt for every charge. I can stop this at any time by telling ${shopName} in writing or by calling ${shop.phone || 'the shop'}. ` +
      `Card charges over the shop's card-fee limit may include the card fee shown on the invoice.`, 54, y, { width: 504 });
    y = doc.y + 14;
    field('Signature', 'signature', 54, 320);
    field('Date', 'signed_date', 386, 172);
    next();
    field('Printed name', 'printed_name', 54, 320, c.name);
    next(46);
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#444').text('For the shop', 54, y);
    y += 14;
    field('Entered in Gravity by', 'staff', 54, 250);
    field('Date entered', 'entered_date', 316, 242);
  });
}

module.exports = { receipt, ticket, statement, statements, cardForm };
