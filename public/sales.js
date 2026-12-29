'use strict';
/* Sales, payments, close the day, deposits, charge accounts, inventory.
   Loaded after app.js and uses its helpers ($, esc, money, GET, POST, frame, ACT, FORM...). */

const PAY = {
  cash: ['Cash', 'c-g'], check: ['Check', 'c-b'], card: ['Card', 'c-p'], account: ['Charge to account', 'c-o'],
  ach: ['ACH / bank transfer', 'c-n'], finance: ['Lender financing', 'c-y'], shopcheck: ['Shop check', 'c-b'], checkhold: ['Refund after their check clears', 'c-y']
};
const SALE_ST = { open: ['Not finished', 'c-o'], paid: ['Paid', 'c-g'], void: ['Voided', 'c-n'], converted: ['Made into invoice', 'c-n'] };
// Estimates and sales orders live on the same screen as a sale until Make it an invoice
const DOCK = { sale: ['Sale', 'S'], estimate: ['Estimate', 'E'], order: ['Sales order', 'O'], return: ['Return', 'R'] };
const docStatus = s => s.kind === 'return' ? ['Refunded', 'c-r'] : s.kind === 'sale' || s.status !== 'open' ? SALE_ST[s.status]
  : s.kind === 'estimate' ? (s.expired ? ['Estimate expired', 'c-r'] : ['Estimate · good until ' + fmtDate(s.valid_until), 'c-y']) : ['Sales order', 'c-b'];
const r2 = n => Math.round(n * 100) / 100;
// Card fee preview, worked out the same way as the server
function cardFeeCalc(s, amt, debit) {
  const pct = Number(app.settings.card_fee_percent ?? 3), over = Number(app.settings.card_fee_over ?? 500);
  const rate = Number(s.tax_rate), taxed = s.tax_mode === 'tax';
  const feeLines = s.lines.filter(l => l.fee_payment_id).reduce((t, l) => t + l.qty * l.price, 0);
  const base = s.total - feeLines * (taxed ? 1 + rate / 100 : 1);
  if (debit || !(pct > 0) || !(base > over) || !(amt > 0)) return { fee: 0, run: amt, pct, over, applies: base > over && pct > 0 };
  const fee = r2(amt * pct / 100);
  const taxUp = taxed ? r2(r2((s.taxable_sub + fee) * rate / 100) - s.tax) : 0;
  return { fee, taxUp, run: r2(amt + fee + taxUp), pct, over, applies: true };
}
const TAXM = { tax: ['Charge sales tax', 'c-b'], ag: ['Ag/Timber: no tax', 'c-g'], exempt: ['Other exemption: no tax', 'c-p'] };
const ITEM_KIND = { equipment: 'Equipment (mower, saw…)', part: 'Part', accessory: 'Accessory', service: 'Service' };
const LINE_KIND = { equipment: 'Equipment', part: 'Part', accessory: 'Accessory', service: 'Service', labor: 'Labor', fee: 'Fee' };
const saleNo = s => (DOCK[s.kind || 'sale'][1]) + '-' + s.number;
// The card machine the shop uses (Settings, Shop)
const cardCo = () => esc(app.settings.card_processor || 'card');

function salesNav(active) {
  const tabs = [['#/sales', 'Today'], ['#/sales/open', 'Not finished'], ['#/sales/quotes', 'Estimates & orders'], ['#/return', '↩ Returns'], ['#/day', 'Close the day'], ['#/owed', 'Owed to us'], ['#/statements', 'Statements'], ['#/deposits', 'Deposits'], ['#/inventory', 'Inventory'], ['#/used', 'Used equipment'], ['#/rentals', 'Demos & rentals']];
  return `<div class="bar"><h2>Sales</h2><button class="pri" data-act="newsale" style="min-height:52px;font-size:18px">+ New sale</button>
      <button data-act="newsale" data-kind="estimate" class="c-y" style="min-height:52px">+ New estimate</button><button data-act="newsale" data-kind="order" class="c-b" style="min-height:52px">+ New sales order</button></div>
    <nav class="subnav" aria-label="Sales">${tabs.filter(x => !x[2] || isMgr()).map(([h, t]) => `<a href="${h}" ${h === active ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</nav>`;
}

const saleRow = s => `<a class="${docStatus(s)[1]}" href="#/sale/${s.id}"><b>${s.kind && s.kind !== 'sale' ? DOCK[s.kind][0] + ' ' : ''}${saleNo(s)} · ${esc(s.customer_name || 'Walk-in')}${s.wo_tag != null ? ` · repair tag ${s.wo_tag}` : ''}</b>
  <span>${money(s.total)}${s.status === 'open' && s.paid ? ` · ${money(s.total - s.paid)} still owed` : ''} · ${fmtWhen(s.paid_at || s.created_at)}${s.created_by_name ? ' · ' + esc(s.created_by_name) : ''}</span>${pill(docStatus(s))}</a>`;

// ---------- Returns and refunds ----------
// #/return: find the sale they're bringing back. #/return/<sale id>: pick what comes back and how the money goes back.
async function pageReturn(id) {
  if (!isCounter()) { location.hash = '#/'; return; }
  if (!id) {
    frame('#/sales', `${salesNav('#/return')}
      <div class="panel" style="max-width:760px"><h3>↩ Return or refund</h3>
        <p class="hint" style="margin-top:0">Find the sale it was bought on: type the receipt number (S-1234 or 1234), the customer's name or phone, a part number or a serial number.</p>
        <label>Find the sale<input id="retq" autocomplete="off" placeholder="Receipt #, name, phone, part # or serial" enterkeyhint="search"></label>
        <div id="retres" class="list" style="margin-top:8px"></div>
        <p class="hint">No receipt and can't find the sale? Ask a manager.</p></div>
      <div id="retholds"></div>`);
    $('#retq').focus();
    const holds = await GET('/refund-holds');
    $('#retholds').innerHTML = holds.length ? `<div class="panel" style="max-width:760px;margin-top:16px;border-left:6px solid var(--cy)"><h3>Refunds waiting for a check to clear (${holds.length})</h3>
      <p class="hint" style="margin-top:0">They paid by check. When the bank shows the check cleared, give the money back here.</p>
      ${holds.map(h => `<div class="holdrow"><div><b>${esc(h.customer_name || 'Walk-in')} · ${money(h.amount)}</b><br><small><a href="#/sale/${h.sale_id}">R-${h.number}</a> from <a href="#/sale/${h.from_id}">S-${h.from_number}</a>${h.their_check ? ' · their check #' + esc(h.their_check) : ''} · returned ${fmtDate(h.created_at)} (${daysSince(h.created_at)} days ago) · ${esc(h.return_reason)}</small></div>
        <form data-form="holdrelease" data-id="${h.id}" class="holdform"><select name="how" aria-label="How to give it back"><option value="cash">Cash from the drawer</option><option value="shopcheck">Shop check</option></select>
          <input name="check_no" placeholder="Shop check #" inputmode="numeric" aria-label="Shop check number"><button class="pri">Check cleared: give it back</button></form></div>`).join('')}</div>` : '';
    return;
  }
  loading('#/sales');
  const s = await GET('/sales/' + id);
  if (s.kind !== 'sale' || s.status !== 'paid') { frame('#/sales', `${salesNav('#/return')}<div class="warn c-o">Only a paid sale can be returned. <a href="#/sale/${s.id}">Open it</a></div>`); return; }
  app.cache.retSale = s;
  const lines = s.lines.map(l => ({ ...l, left: r2(l.qty - (l.returned_qty || 0)) }));
  const paidBy = [...new Set(s.payments.filter(p => p.amount > 0).map(p => p.method))];
  const ways = s.refund_ways || [];
  const firstHow = ways[0] || '';
  const REASONS = ['Wrong part', "Didn't need it", 'Defective / did not work', 'Customer changed their mind', 'Charged by mistake', 'Other'];
  frame('#/sales', `${salesNav('#/return')}
    <form data-form="doreturn" data-id="${s.id}" class="retform">
    <div class="bar"><h2>↩ Return from S-${s.number}</h2><span class="mut">${esc(s.customer_name || 'Walk-in')} · paid ${fmtWhen(s.paid_at)} · ${s.payments.filter(p => p.amount > 0).map(p => PAY[p.method][0]).join(' + ')}</span>
      <a class="btnlink" href="#/sale/${s.id}">Open the sale</a></div>
    <div class="panel"><h3>1. What's coming back</h3>
      <label class="chk"><input type="checkbox" data-act="retall"> <b>Everything still on the sale</b></label>
      <div class="scroll"><table class="wtbl rettbl"><thead><tr><th>Item</th><th class="n">Bought</th><th class="n">Price each</th><th class="n">How many back</th><th>Back in stock?</th><th class="n">Refund</th></tr></thead><tbody>
      ${lines.map(l => `<tr class="${l.left <= 0 ? 'off' : ''}"><td>${l.part_no ? `<span class="mono">${esc(l.part_no)}</span> ` : ''}${esc(l.description)}${l.serial ? `<br><small>Serial ${esc(l.serial)}</small>` : ''}${l.returned_qty ? `<br><small class="mut">${l.returned_qty} already returned</small>` : ''}</td>
        <td class="n">${l.qty}</td><td class="n">${money(l.price)}${l.taxable && s.tax_mode === 'tax' ? '<br><small class="mut">+ tax</small>' : ''}</td>
        <td class="n">${l.left > 0 ? `<input class="retqty" name="q${l.id}" data-id="${l.id}" inputmode="decimal" value="0" style="max-width:90px" aria-label="How many back: ${esc(l.description)}"> <small class="mut">of ${l.left}</small>` : '<small>All back</small>'}</td>
        <td>${l.item_id && l.left > 0 && !['labor', 'service', 'fee'].includes(l.kind) ? `<label class="chk"><input type="checkbox" name="s${l.id}" checked> Yes, it can be sold again</label>` : '<small class="mut">–</small>'}</td>
        <td class="n retline" data-id="${l.id}"></td></tr>`).join('')}
      </tbody></table></div></div>
    <div class="grid2"><div class="panel"><h3>2. Why is it coming back?</h3>
        <div class="paybtns other">${REASONS.map(r => `<label class="chk retreason"><input type="radio" name="reason" value="${esc(r)}" required> ${esc(r)}</label>`).join('')}</div>
        <label>Note (optional, or what "Other" means)<input name="note" maxlength="200"></label></div>
      <div class="panel"><h3>3. How the money goes back</h3>
        <div id="rettotal" class="due c-r">Refund $0.00</div>
        ${(() => {
          const ALL = [['cash', '💵 Cash from the drawer'], ['card', `💳 Back on their card (${cardCo()} machine)`], ['account', `Take it off their account${s.customer_owed > 0 ? ` (owes ${money(s.customer_owed)})` : ' (owes nothing now)'}`],
            ['checkhold', '📝 They paid by check: give it back after the check clears'], ['shopcheck', '📝 Shop check']];
          const opt = ([k, t]) => `<label class="chk rethow ${PAY[k][1]}"><input type="radio" name="how" value="${k}" ${k === firstHow ? 'checked' : ''} required> ${t}</label>`;
          const others = ALL.filter(([k]) => !ways.includes(k) && !(k === 'account' && !s.customer_id));
          return `<div class="status-btns">${ALL.filter(([k]) => ways.includes(k)).map(opt).join('') || '<p class="mut">This sale has no payment to give back.</p>'}</div>
            <p class="hint">The money goes back the way they paid: cash only if they paid cash, back on their card, off their account, or after their check clears.</p>
            ${isMgr() && others.length ? `<details class="retother"><summary>Manager: give it back another way</summary>
              <label class="chk"><input type="checkbox" name="override"> I'm a manager and it goes back another way (noted in the activity log)</label>
              <div class="status-btns">${others.map(opt).join('')}</div></details>` : ''}`;
        })()}
        <div id="rethowmore"></div>
        <p class="hint">Paid by: <b>${s.payments.filter(p => p.amount > 0).map(p => PAY[p.method][0]).join(' + ')}</b>. Give it back the same way when you can.</p>
        <p class="err" id="reterr"></p>
        <button class="pri" style="min-height:60px;font-size:19px;width:100%">Do the return</button></div></div>
    </form>`);
  retCalc();
}
// What the refund comes to, as they type
function retCalc() {
  const s = app.cache.retSale; if (!s || !$('#rettotal')) return;
  let total = 0;
  for (const inp of document.querySelectorAll('.retqty')) {
    const l = s.lines.find(x => x.id === Number(inp.dataset.id));
    const left = r2(l.qty - (l.returned_qty || 0));
    let q = Number(inp.value) || 0; if (q < 0) q = 0;
    inp.classList.toggle('bad', q > left);
    const sub = r2(q * l.price), tax = l.taxable && s.tax_mode === 'tax' ? r2(sub * s.tax_rate / 100) : 0;
    total += sub + tax;
    const cell = document.querySelector(`.retline[data-id="${l.id}"]`); if (cell) cell.innerHTML = q ? `<b>${money(sub + tax)}</b>` : '';
  }
  $('#rettotal').innerHTML = `Refund <b>${money(r2(total))}</b>`;
  const how = (document.querySelector('[name=how]:checked') || {}).value;
  $('#rethowmore').innerHTML = how === 'card' ? `<div class="warn c-p"><b>Run a refund of ${money(r2(total))} on the ${cardCo()} machine</b> (not a sale). When it's approved, type the approval number.</div><label>${cardCo()} approval or receipt # (optional)<input name="ref" autocomplete="off"></label><p class="hint">Never type the card number.</p>`
    : how === 'shopcheck' ? `<label>Number of the check you're writing<input name="check_no" inputmode="numeric" required></label>`
    : how === 'cash' ? `<div class="warn c-g">Give <b>${money(r2(total))}</b> cash from the drawer. It comes off the cash at the close of day.</div>`
    : how === 'account' ? `<div class="warn c-o">It comes off what they owe on account, oldest charges first.</div>`
    : how === 'checkhold' ? `<div class="warn c-y"><b>Don't give money back today.</b> The items come back now. The ${money(r2(total))} waits under <b>Sales, Returns</b> until their check clears, then you give it back from there.</div>` : '';
}
document.addEventListener('input', e => { if (e.target.classList.contains('retqty')) retCalc(); });
document.addEventListener('change', e => { if (e.target.name === 'how' && e.target.closest('.retform')) retCalc(); });
let retT = 0;
document.addEventListener('input', e => {
  if (e.target.id !== 'retq') return;
  clearTimeout(retT);
  retT = setTimeout(async () => {
    const q = e.target.value.trim().replace(/^[sS]-?\s*/, '');
    if (!q) { $('#retres').innerHTML = ''; return; }
    try {
      const list = (await GET('/sales?which=search&q=' + encodeURIComponent(q))).filter(x => x.status === 'paid' && x.kind === 'sale');
      $('#retres').innerHTML = list.slice(0, 30).map(x => `<a class="c-g" href="#/return/${x.id}"><b>S-${x.number} · ${esc(x.customer_name || 'Walk-in')}</b><span>${money(x.total)} · ${fmtWhen(x.paid_at)}</span></a>`).join('') || '<p class="empty">No paid sale found.</p>';
    } catch (er) { oops(er); }
  }, 250);
});
Object.assign(ACT, {
  retall: (d, el) => { for (const s of app.cache.retSale.lines) { const i = document.querySelector(`.retqty[data-id="${s.id}"]`); if (i) i.value = el.checked ? r2(s.qty - (s.returned_qty || 0)) : 0; } retCalc(); }
});
Object.assign(FORM, {
  holdrelease: async (f, form) => {
    try { await POST(`/refund-holds/${form.dataset.id}/release`, f); toast(f.how === 'cash' ? 'Done: give the cash back from the drawer' : 'Done: shop check noted'); refresh(); } catch (e) { oops(e); }
  },
  doreturn: async (f, form) => {
    const s = app.cache.retSale;
    const lines = s.lines.filter(l => Number(f['q' + l.id]) > 0).map(l => ({ line_id: l.id, qty: Number(f['q' + l.id]), restock: !!f['s' + l.id] }));
    const err = $('#reterr');
    if (!lines.length) { err.textContent = 'Type how many of each item is coming back.'; return; }
    const reason = [f.reason, f.note].filter(x => x && x.trim()).join(': ');
    const btn = form.querySelector('button.pri'); btn.disabled = true;
    try {
      const r = await POST(`/sales/${s.id}/return`, { lines, reason, how: f.how, ref: f.ref, check_no: f.check_no, override: !!f.override });
      toast(`Return R-${r.number} done`);
      location.hash = '#/sale/' + r.id;
    } catch (e) { err.textContent = e.message; btn.disabled = false; }
  }
});

// ---------- Sales list ----------

async function pageSales(which) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  if (which === 'quotes') return pageQuotes();
  if (which === 'pick') return pagePickForQuote();
  const open = which === 'open';
  const list = await GET('/sales?which=' + (open ? 'open' : 'today'));
  const unfinished = list.filter(s => s.status === 'open');
  const done = list.filter(s => s.status !== 'open');
  const total = done.filter(s => s.status === 'paid').reduce((t, s) => t + s.total, 0);
  frame('#/sales', `${salesNav(open ? '#/sales/open' : '#/sales')}
    <form class="lookup" data-form="salefind"><label for="sf" style="color:var(--ink);font-size:17px">Find a sale</label>
      <input id="sf" name="q" placeholder="Sale #, name, phone or serial" autocomplete="off" style="width:min(360px,100%);font-size:18px;text-align:left"><button>Find</button></form>
    <div id="salefound" class="list" style="margin-bottom:16px"></div>
    ${unfinished.length ? `<h3>Not finished yet</h3><p class="hint" style="margin-top:-6px">Started but not paid. Open one to finish it, or void it.</p><div class="list" style="margin:8px 0 18px">${unfinished.map(saleRow).join('')}</div>` : open ? '<p class="empty">No unfinished sales.</p>' : ''}
    ${open ? '' : `<h3>Finished today: ${done.filter(s => s.status === 'paid').length} sale${done.length === 1 ? '' : 's'}, ${money(total)}</h3>
      <div class="list" style="margin-top:8px">${done.map(saleRow).join('') || '<p class="empty">No sales finished yet today.</p>'}</div>
      <div class="acts" style="justify-content:flex-start"><a class="btnlink" href="#/day">Close the day</a></div>`}`);
}

// New estimate or sales order: pick the customer first
function pagePickForQuote() {
  const kind = app.cache.pickKind || 'estimate';
  frame('#/sales', `${salesNav('#/sales/quotes')}<div class="panel"><h3>New ${DOCK[kind][0].toLowerCase()}: who is it for?</h3>
    <label>Phone number or name<input id="qcs" data-act-input="quotecust" autocomplete="off" placeholder="Start typing…"></label><div id="qcresults" class="pick"></div>
    <p class="hint">New customer? <a href="#/customer/new">Add them</a> first.</p></div>`);
  $('#qcs').focus();
}
document.addEventListener('input', e => {
  if (e.target.dataset.actInput === 'quotecust') customerSearch(e.target, '#qcresults', c => `<button class="sm pri" data-act="newsale" data-kind="${app.cache.pickKind || 'estimate'}" data-cust="${c.id}">Pick</button>`);
});

async function pageQuotes() {
  const list = await GET('/sales?which=quotes');
  const est = list.filter(s => s.kind === 'estimate'), ord = list.filter(s => s.kind === 'order');
  frame('#/sales', `${salesNav('#/sales/quotes')}
    <p class="hint">Open one and tap <b>Make it an invoice</b> when the customer says yes, or when the order is ready. Estimates are good for 90 days.</p>
    <h3>Sales orders · ${ord.length}</h3><div class="list" style="margin:8px 0 18px">${ord.map(saleRow).join('') || '<p class="empty">None open.</p>'}</div>
    <h3>Estimates · ${est.length}</h3><div class="list" style="margin-top:8px">${est.map(saleRow).join('') || '<p class="empty">None open.</p>'}</div>`);
}

// ---------- One sale ----------

async function pageSale(id) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const s = await GET('/sales/' + id);
  app.cache.sale = s;
  renderSale(s);
}

// ---------- Checkout as a sheet: one row per line, tap a cell to change it, type new lines in the last row ----------
function saleCols(s, open) {
  const U = l => `/sale-lines/${l.id}`;
  const first = esc((s.customer_name || '').split(' ')[0]);
  const C = (k, label, cell, extra = {}) => ({ k, label, cell, ...extra });
  return [
    C('part', 'Part #', l => `<td class="mono">${esc(l.part_no || '')}</td>`),
    C('desc', 'Description', l => `<td${edp(U(l), 'description', 'text', l.description, open)}>${esc(l.description)}${l.kind === 'equipment' && !l.serial && open ? ' <small class="late">type the serial →</small>' : ''}</td>`),
    C('kind', 'Kind', l => `<td>${LINE_KIND[l.kind] || ''}</td>`, { off: true }),
    C('serial', 'Serial #', l => `<td${edp(U(l), 'serial', 'text', l.serial, open, 'mono')}>${esc(l.serial || '')}</td>`),
    C('qty', 'Qty', l => `<td${edp(U(l), 'qty', 'hours', l.qty, open, 'n')}>${l.qty}</td>`, { n: 1 }),
    C('price', 'Price each', l => `<td${edp(U(l), 'price', 'hours', l.price.toFixed(2), open, 'n')}>${money(l.price)}${l.list_price > l.price ? `<br><small class="mut">list ${money(l.list_price)}</small>` : ''}</td>`, { n: 1 }),
    C('list', 'List price', l => `<td class="n">${money(l.list_price)}</td>`, { n: 1, off: true }),
    C('saved', 'Saved price', l => `<td>${l.item_id && s.customer_id ? (l.saved_price != null && Math.abs(l.saved_price - l.price) < 0.005
      ? `<small class="savedprice">★ ${first}'s price</small>${open ? ` <button class="sm linkbtn" data-act="priceclear" data-id="${l.id}">Remove</button>` : ''}`
      : open ? `<button class="sm" data-act="pricesave" data-id="${l.id}">★ Save for ${first}</button>` : '') : ''}</td>`, { off: true }),
    C('tax', 'Tax', l => `<td class="n"><input type="checkbox" class="sheetpick" data-url="${U(l)}" data-f="taxable" ${l.taxable ? 'checked' : ''} ${open ? '' : 'disabled'} aria-label="Taxable"></td>`),
    C('total', 'Total', l => `<td class="n"><b>${money(l.qty * l.price)}</b></td>`, { n: 1 })
  ];
}
function saleSheet(s, open) {
  const key = 'sale_lines';
  const cols = saleCols(s, open);
  (app.cache.colDefs = app.cache.colDefs || {})[key] = cols;
  const shown = colsShown(key, cols);
  const total = s.lines.reduce((t, l) => t + l.qty * l.price, 0);
  return `${colsPanel(key, cols)}
    <div class="scroll"><table class="wtbl rsheet salesheet ${colsFixed(key)}" data-colkey="${key}" style="${colsWidth(key, shown, open ? 50 : 0)}--sheethead:#2f6f3e" data-head="1"><thead><tr>${gearTh(key)}${thCells(key, shown)}${open ? '<th class="noprint"></th>' : ''}</tr></thead><tbody>
      ${s.lines.map((l, i) => `<tr class="${i % 2 ? 'alt' : ''}"><td class="noprint mut" style="text-align:center">${i + 1}</td>${shown.map(c => c.cell(l)).join('')}${open ? `<td class="noprint"><button class="sm" data-act="saleline-del" data-id="${l.id}" aria-label="Remove line ${i + 1}">✕</button></td>` : ''}</tr>`).join('')}
      ${s.lines.length ? '' : `<tr><td></td><td colspan="${shown.length + 1}" class="mut">Nothing on the sale yet.</td></tr>`}
      <tr class="sumrow"><td></td><td colspan="${shown.length - 1}" class="n"><b>Subtotal</b></td><td class="n"><b>${money(total)}</b></td>${open ? '<td></td>' : ''}</tr>
    </tbody></table></div>
    ${open ? `<form class="newline noprint" data-form="sheetline" autocomplete="off">
      <b>New line</b>
      <label>Part # or barcode<input name="part_no" id="nrpart" data-partfind="list" autocomplete="off" autocapitalize="characters" enterkeyhint="next" placeholder="Scan or type"></label>
      <label class="grow">Description (if it's not in inventory)<input name="description" id="nrdesc"></label>
      <label class="nsm">Qty<input name="qty" inputmode="decimal" value="1"></label>
      <label class="nsm">Price each<input name="price" inputmode="decimal" placeholder="List"></label>
      <button class="pri">Add</button>
      <div style="flex-basis:100%">${partBox()}</div>
      <p class="hint" id="nrmsg" style="flex-basis:100%;margin:0">Scan or type a part number and press Enter: it comes in at list price (or the customer's saved price). Not in inventory? Type a description and price too.</p></form>` : ''}
    <p class="hint">Tap a cell to change it; Enter or tap away saves. ⚙ chooses the columns.</p>`;
}
// Put an inventory part on the sale: how many, and a price when one was typed
async function addStockLine(saleId, itemId, qty, price) {
  const out = await POST(`/sales/${saleId}/lines`, { item_id: itemId });
  const l = out.lines.filter(x => x.item_id === itemId && !x.wo_id).pop();
  if (!l || (qty === 1 && !price)) return out;
  return PATCH('/sale-lines/' + l.id, { ...(qty !== 1 ? { qty: Number(l.qty) - 1 + qty } : {}), ...(price ? { price } : {}) });
}
const partAutoPrice = form => { const p = form.elements.price; return p.dataset.auto !== undefined && p.value === p.dataset.auto; };
// Add a line from the New line row: a part # in inventory comes in from there; anything else needs a description and price
async function sheetLineAdd(f, form) {
  if (partAutoPrice(form)) f.price = ''; // the server fills in list price, or this customer's saved price
  const s = app.cache.sale;
  const msg = $('#nrmsg');
  const part = (f.part_no || '').trim(), qty = Number(f.qty) || 1;
  try {
    let it = null;
    if (Number(f.item_id)) it = { id: Number(f.item_id) };
    else if (part) {
      const hits = await GET('/items?q=' + encodeURIComponent(part));
      const P = part.toLowerCase();
      it = hits.find(i => (i.part_no || '').toLowerCase() === P || (i.barcode || '').toLowerCase() === P) || (hits.length === 1 && !f.description ? hits[0] : null);
    }
    let out;
    if (it) {
      out = await addStockLine(s.id, it.id, qty, f.price);
    } else {
      if (!f.description) { msg.innerHTML = `<b style="color:var(--cr)">${part ? `"${esc(part)}" isn't in inventory.` : 'Type a part number or description.'}</b> Type a description and price to add it anyway.`; $('#nrdesc').focus(); return; }
      if (!f.price) { msg.innerHTML = '<b style="color:var(--cr)">Type the price.</b>'; $('[data-form=sheetline] [name=price]').focus(); return; }
      out = await POST(`/sales/${s.id}/lines`, { kind: 'part', part_no: part, description: f.description, qty, price: f.price, taxable: true });
    }
    renderSale(out);
    $('#nrpart')?.focus();
  } catch (e) { msg.innerHTML = `<b style="color:var(--cr)">${esc(e.message)}</b>`; }
}

function renderSale(s, payWith) {
  app.cache.sale = s;
  const open = s.status === 'open';
  const quote = s.kind !== 'sale';
  const docName = DOCK[s.kind][0], docLow = docName.toLowerCase();
  const st = docStatus(s);
  if (s.customer_id && s.customer_alert) setTimeout(() => custAlert({ id: s.customer_id, name: s.customer_name, alert_note: s.customer_alert }), 0);
  const rate = Number(s.tax_rate);
  const lines = s.lines.map(l => {
    const off = l.list_price > l.price;
    return `<tr><td>${l.part_no ? `<span class="mono">${esc(l.part_no)}</span> ` : ''}${esc(l.description)}<br><small class="mut">${LINE_KIND[l.kind] || ''}${l.taxable ? '' : ' · no tax on this line'}</small>
        ${l.kind === 'equipment' ? (open ? `<label style="margin-top:4px">Serial number<input data-act-change="lineserial" data-id="${l.id}" value="${esc(l.serial)}" autocapitalize="characters" placeholder="Type the serial"></label>` : l.serial ? `<br><small>Serial ${esc(l.serial)}</small>` : '') : ''}</td>
      <td class="n">${open ? `<input class="qty" inputmode="decimal" value="${l.qty}" data-act-change="lineqty" data-id="${l.id}" aria-label="Quantity">` : l.qty}</td>
      <td class="n">${open ? `<input class="price" inputmode="decimal" value="${l.price.toFixed(2)}" data-act-change="lineprice" data-id="${l.id}" aria-label="Price each">` : money(l.price)}
        ${off ? `<br><small class="mut">list ${money(l.list_price)}</small>` : ''}
        ${l.item_id && s.customer_id ? (l.saved_price != null && Math.abs(l.saved_price - l.price) < 0.005
          ? `<br><small class="savedprice">★ ${esc(s.customer_name.split(' ')[0])}'s saved price</small>${open ? ` <button class="sm linkbtn" data-act="priceclear" data-id="${l.id}">Remove</button>` : ''}`
          : open ? `<br><button class="sm" data-act="pricesave" data-id="${l.id}" title="Use this price for ${esc(s.customer_name)} every time">★ Save price for ${esc(s.customer_name.split(' ')[0])}</button>` : '') : ''}</td>
      <td class="n"><b>${money(l.qty * l.price)}</b></td>
      ${open ? `<td><button class="sm" data-act="saleline-del" data-id="${l.id}" aria-label="Remove">✕</button></td>` : ''}</tr>`;
  }).join('');
  const agExpired = s.ag_status === 'expired';
  const taxBtn = (m, extra = '') => `<button class="${TAXM[m][1]}" data-act="taxmode" data-m="${m}" aria-pressed="${s.tax_mode === m}" ${open ? '' : 'disabled'} ${extra}>${TAXM[m][0]}${m === 'tax' ? ` ${rate}%` : ''}</button>`;
  const discount = s.lines.reduce((t, l) => t + Math.max(0, l.list_price - l.price) * l.qty, 0);

  frame('#/sales', `<div class="bar"><h2>${docName} ${saleNo(s)}</h2>${pill(st)}
      ${s.wo_id ? `<a class="btnlink" href="#/repair/${s.wo_id}">Repair tag ${s.wo_tag}</a>` : ''}
      <a class="btnlink" href="#/sales">All sales</a></div>
    ${s.status === 'void' ? `<div class="warn c-n"><b>Voided</b> ${fmtWhen(s.voided_at)}: ${esc(s.void_reason)}</div>` : ''}
    ${s.status === 'converted' ? `<div class="warn c-g" style="font-size:18px">This ${docLow} was made into an invoice. <a class="btnlink" href="#/sale/${s.converted_to}">Open the invoice</a></div>` : ''}
    ${s.from_id ? `<p class="hint" style="margin-top:-6px">Made from <a href="#/sale/${s.from_id}">an estimate or sales order</a>.</p>` : ''}
    ${quote && open ? `<div class="panel convert ${s.expired ? 'c-r' : s.kind === 'estimate' ? 'c-y' : 'c-b'}">
      ${s.kind === 'estimate' ? (s.expired ? `<p style="margin:0 0 8px"><b>This estimate expired ${fmtDate(s.valid_until)}.</b> Check the prices, then renew it for 90 more days.</p>`
        : `<p style="margin:0 0 8px">Estimate prices are good until <b>${fmtDate(s.valid_until)}</b> (90 days).</p>`)
        : '<p style="margin:0 0 8px">A sales order holds what the customer is buying. Make it an invoice when it\'s ready to pay for or pick up.</p>'}
      <div class="acts" style="justify-content:flex-start;margin:0">
        ${s.expired ? '<button class="pri" data-act="quoterenew">Renew 90 days</button>' : `<button class="pri big-btn" data-act="quoteconvert">Make it an invoice</button>`}
        <button data-act="printreceipt">Print ${docLow}</button><button data-act="sendreceipt">Email or text ${docLow}</button></div></div>` : ''}
    ${s.kind === 'return' ? `<div class="warn c-r" style="font-size:18px"><b>Return: ${money(-s.total)} given back</b> ${fmtWhen(s.paid_at)}
        ${s.return_of_sale ? ` · from <a href="#/sale/${s.return_of_sale.id}">S-${s.return_of_sale.number}</a>` : ''}<br>
        ${s.payments.map(p => `${p.method === 'checkhold' ? '<b>Waiting for their check to clear</b> before giving back' : p.method === 'account' ? 'Taken off their account' : 'Refunded by ' + PAY[p.method][0].toLowerCase()} <b>${money(-p.amount)}</b>${p.method === 'checkhold' ? ' · <a href="#/return">give it back when it clears</a>' : ''}${p.check_no ? ' · check #' + esc(p.check_no) : ''}${p.ref && p.method === 'card' ? ' · ' + esc(p.ref) : ''}`).join('<br>')}
        <br>Why: ${esc(s.return_reason)}
        <div class="acts" style="justify-content:flex-start;margin-top:8px"><button class="pri" data-act="printreceipt">Print return receipt</button><button data-act="sendreceipt">Email or text it</button></div></div>`
    : s.status === 'paid' ? (() => {
      // Their choice comes first and in color; walk-ins get both
      const wantPrint = !s.customer_id || s.rcpt_print, wantSend = !s.customer_id || s.rcpt_text || s.rcpt_email;
      const doc = s.payments.some(p => p.method === 'account') ? 'invoice' : 'receipt';
      const how = s.customer_id ? [s.rcpt_print && 'print', s.rcpt_text && 'text', s.rcpt_email && 'email'].filter(Boolean) : [];
      return `<div class="warn c-g" style="font-size:18px"><b>Paid in full.</b> ${fmtWhen(s.paid_at)}${s.repairs && s.repairs.length > 1 ? ` · Repairs ${s.repairs.map(r => 'tag ' + esc(r.tag_label)).join(', ')} are marked picked up.` : s.wo_id ? ` · Repair tag ${s.wo_tag} is marked picked up.` : ''}
      ${how.length ? `<br>${esc(s.customer_name)} wants their ${doc}: <b>${how.map(h => ({ print: 'printed', text: 'by text', email: 'by email' })[h]).join(' and ')}</b>${s.rcpt_email && s.customer_email ? ` (${esc(s.customer_email)})` : ''}` : ''}
      <div class="acts" style="justify-content:flex-start;margin-top:8px"><button class="${wantPrint ? 'pri' : ''}" data-act="printreceipt">Print ${doc}</button><button class="${wantSend ? 'pri' : ''}" data-act="sendreceipt">${s.rcpt_text && !s.rcpt_email ? 'Text' : s.rcpt_email && !s.rcpt_text ? 'Email' : 'Email or text'} ${doc}</button><button data-act="newsale">+ New sale</button></div></div>`;
    })() : ''}
    ${s.kind === 'sale' && s.status === 'paid' ? `<div class="panel retpanel" style="margin-bottom:16px"><div class="bar" style="margin:0"><h3 style="margin:0">↩ Returns</h3>
        <a class="btnlink c-r" href="#/return/${s.id}">Return or refund from this sale</a></div>
        ${s.returns.length ? `<div class="list" style="margin-top:8px">${s.returns.map(r => `<a class="c-r" href="#/sale/${r.id}"><b>R-${r.number} · ${money(-r.total)} given back</b><span>${fmtWhen(r.paid_at)} · ${esc(r.return_reason)}</span></a>`).join('')}</div>` : ''}</div>` : ''}
    <div class="grid2${viewOf('sale') === 'sheet' ? ' sheetmode' : ''}"><div>
      <div class="panel"><h3>1. Customer</h3>
        ${s.customer_id ? `<p style="margin:0"><a href="#/customer/${s.customer_id}"><b>${esc(s.customer_name)}</b></a>${s.customer_company ? ' · ' + esc(s.customer_company) : ''} · ${esc(fmtPhone(s.customer_phone))}
            ${s.ag_status ? pill(AG[s.ag_status]) : ''} ${open && !s.wo_id ? '<button class="sm" data-act="salecust" data-id="">Change</button>' : ''}</p>`
          : `<p style="margin:0 0 8px"><b>Walk-in</b> (no customer picked). Pick one to keep the sale in their file, use Ag/Timber, or charge it to their account.</p>
            ${open ? `<label>Phone number or name<input id="scs" data-act-input="salecustsearch" autocomplete="off" placeholder="Start typing…"></label><div id="scresults" class="pick"></div>
            <p class="hint">New customer? <a href="#/customer/new">Add them</a>, then come back to this sale from <b>Sales</b>, <b>Not finished</b>.</p>` : ''}`}
      </div>
      <div class="panel" style="margin-top:16px"><div class="bar" style="margin:0 0 6px"><h3 style="margin:0">2. What they're buying</h3>${viewSwitch('sale')}</div>
        ${open ? `<label>Scan a barcode, or type a part number or name<input id="itemq" data-act-input="itemfind" autocomplete="off" placeholder="Part #, barcode or name" enterkeyhint="search"></label>
          <div id="itemresults" class="pick"></div>
          <details style="margin-top:8px"><summary><b>Find parts by machine model</b> (blades, belts, filters, plugs)</summary>
            <label style="margin-top:6px">Brand, model and deck size<input id="mpq" data-act-input="mpfind" autocomplete="off" placeholder="e.g. Lazer Z 60, TimeCutter 42, LM2100, or a part #"></label>
            <div id="mpsale"></div></details>
          <details class="chainfind" style="margin-top:8px"><summary><b>Find a chain</b> (STIHL or ECHO)</summary>
            <label style="margin-top:6px">Saw and bar size<input id="chainq" data-act-input="chainfind" autocomplete="off" placeholder='e.g. MS 271 18, CS-590 20", or a chain part #'></label>
            <div id="chainres"></div></details>` : ''}
        ${viewOf('sale') === 'sheet' ? saleSheet(s, open) : s.lines.length ? `<div class="scroll"><table class="wtbl saletbl"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price each</th><th class="n">Total</th>${open ? '<th></th>' : ''}</tr></thead><tbody>${lines}</tbody></table></div>
          ${discount > 0 ? `<p class="hint">Below list price by ${money(discount)} in all.</p>` : ''}` : '<p class="empty">Nothing on the sale yet.</p>'}
        ${open ? `<details style="margin-top:10px"><summary><b>Add something not in the list</b></summary>
          <form data-form="saleline" style="margin-top:8px">
            <div class="row"><label>Kind<select name="kind">${Object.entries(LINE_KIND).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label>
              <label>Part number (optional)<input name="part_no" data-partfind="list" autocomplete="off" autocapitalize="characters"></label></div>
            ${partBox()}
            <div class="row"><label>Description<input name="description" required></label><label>Qty<input name="qty" inputmode="decimal" value="1"></label><label>Price each ($)<input name="price" inputmode="decimal" required></label></div>
            <label class="chk"><input type="checkbox" name="taxable" checked> Taxable</label>
            <button>Add to sale</button></form></details>` : ''}
        ${s.warranty_lines && s.warranty_lines.length ? `<div class="warn c-g" style="margin-top:12px"><b>Warranty work: no charge</b> (prints on the invoice with no price)
          <ul style="margin:6px 0 0 18px;padding:0">${s.warranty_lines.map(l => `<li>${l.qty !== 1 ? l.qty + ' × ' : ''}${esc(l.description || 'Labor')}${l.part_no ? ` <span class="mono">${esc(l.part_no)}</span>` : ''}</li>`).join('')}</ul></div>` : ''}
        ${s.repair && !s.repair.work_done && s.status === 'open' ? `<p class="hint">Tip: type the <b>Work done</b> on <a href="#/repair/${s.wo_id}">the repair</a> so it prints on the invoice.</p>` : ''}
      </div>
    </div><div>
      <div class="panel"><h3>3. Sales tax</h3>
        <div class="status-btns">${taxBtn('tax')}${taxBtn('ag')}${taxBtn('exempt')}</div>
        ${s.tax_mode === 'ag' ? `<p class="hint">Ag/Timber number <b class="mono">${esc(s.ag_number)}</b>${s.ag_expired_ok ? ' · <b style="color:var(--cr)">card was expired; used anyway</b>' : ''}</p>` : ''}
        ${s.tax_mode === 'exempt' ? `<p class="hint">Reason: ${esc(s.exempt_note)}</p>` : ''}
        ${open && agExpired && s.tax_mode !== 'ag' ? `<div class="warn c-r"><b>Ag/Timber card expired ${fmtDate(s.customer_ag_expires)}.</b> Ask for the renewed card.
          <div class="acts" style="justify-content:flex-start;margin-top:6px"><button class="sm" data-act="taxmode" data-m="tax">Charge tax</button><button class="sm" data-act="agexpiredok">Use the card anyway (no tax)</button></div>
          <p class="hint">Using an expired card is noted in the activity log.</p></div>` : ''}
        <div id="exemptform"></div>
      </div>
      <div class="panel totals" style="margin-top:16px">
        <dl><dt>Subtotal</dt><dd>${money(s.subtotal)}</dd>
          <dt>Sales tax${s.tax_mode === 'tax' ? ` (${rate}% of ${money(s.taxable_sub)})` : ''}</dt><dd>${money(s.tax)}</dd>
          <dt class="tt">Total</dt><dd class="tt">${money(s.total)}</dd>
          ${s.paid ? `<dt>Paid so far</dt><dd>${money(s.paid)}</dd>` : ''}</dl>
        ${open && !quote ? `<div class="due ${s.balance > 0 ? 'c-o' : 'c-g'}">${s.balance > 0 ? `Still owed <b>${money(s.balance)}</b>` : 'Nothing owed'}</div>` : ''}
      </div>
      ${open && !quote ? `<div class="panel paypanel" style="margin-top:16px"><h3>4. Payment</h3>
        ${s.balance > 0 ? `${payPad(s, payWith)}
          <div id="payform">${payWith ? payForm(payWith, s) : ''}</div>`
          : s.lines.length ? '<button class="pri" data-act="salefinish">Finish sale (nothing to pay)</button>' : '<p class="empty">Add something first.</p>'}
      </div>` : ''}
      ${s.payments.length ? `<div class="panel" style="margin-top:16px"><h3>Payments</h3><div class="list">${s.payments.map(p => `<a href="#" data-act="noop" class="${PAY[p.method][1]}"><b>${PAY[p.method][0]} ${money(p.amount)}</b>
          <span>${p.method === 'cash' && p.tendered > p.amount ? `Handed ${money(p.tendered)}, change ${money(p.tendered - p.amount)} · ` : ''}${p.check_no ? 'Check #' + esc(p.check_no) + ' · ' : ''}${p.ref ? 'Ref ' + esc(p.ref) + ' · ' : ''}${p.lender ? esc(p.lender) + (p.dealer_fee ? `, dealer fee ${money(p.dealer_fee)}` : '') + ' · ' : ''}${p.status === 'pending' ? (p.method === 'account' ? '<b>not paid yet</b> · ' : '<b>waiting on lender</b> · ') : ''}${esc(p.staff_name || '')}</span>
          ${open ? `<button class="sm" data-act="paydel" data-id="${p.id}">Remove</button>` : ''}</a>`).join('')}</div></div>` : ''}
      <div class="panel" style="margin-top:16px"><h3>Notes</h3>
        ${s.status !== 'void' ? `<textarea id="salenotes" rows="3" placeholder="e.g. Customer will pick up Friday · Call when the blades come in · Wants the old parts back">${esc(s.notes || '')}</textarea>
          <button data-act="salenotesave" style="margin-top:6px">Save notes</button><p class="hint" style="margin-bottom:0">Saved with this ${quote ? docLow : 'sale'} in ${s.customer_id ? esc(s.customer_name) + "'s" : 'the customer\'s'} history, and printed on it.</p>` : s.notes ? `<p>${esc(s.notes)}</p>` : '<p class="empty">No notes.</p>'}
      </div>
      <div class="panel" style="margin-top:16px"><h3>Customer signature</h3>
        ${s.signed ? `<img class="sigimg" src="/api/sales/${s.id}/signature?t=${Date.parse(s.signed_at)}" alt="Signature"><p class="hint">Signed by <b>${esc(s.signed_name)}</b> · ${fmtWhen(s.signed_at)}</p>` : '<p class="hint" style="margin-top:0">Needed to charge to their account. Optional for other sales.</p>'}
        ${s.status !== 'void' ? `<div id="sigpad"></div><button data-act="signstart" id="signbtn">${s.signed ? 'Sign again' : 'Get signature'}</button>` : ''}
      </div>
      <div class="acts">${s.status !== 'void' ? `<button data-act="printreceipt">Print ${quote ? docLow : s.payments.some(p => p.method === 'account') ? 'invoice' : 'receipt'}</button><button data-act="sendreceipt">Email or text (PDF)</button>` : ''}
        ${open || (s.status === 'paid' && isMgr()) ? `<button data-act="salevoid">Void ${quote ? docLow : 'sale'}</button>` : ''}</div>
    </div></div>`);
}

// The payment screen: Card on top, then Cash and Check side by side, then the other ways to pay
function cashQuick(bal) {
  const up = (n, step) => Math.ceil((n - 1e-9) / step) * step;
  const vals = [bal, up(bal, 1), up(bal, 5), up(bal, 10), up(bal, 20), up(bal, 50), up(bal, 100)].map(v => Math.round(v * 100) / 100);
  return [...new Set(vals)].slice(0, 4);
}
function payPad(s, payWith) {
  const bal = s.balance;
  const fc = cardFeeCalc(s, bal, false);
  return `<div class="paypad">
    <div class="paysec c-p"><h4>💳 Card</h4>
      <button class="paybig" data-act="paywith" data-m="card" aria-pressed="${payWith === 'card'}">Charge ${money(fc.run)} on the ${cardCo()} machine${fc.fee ? `<small>includes the ${fc.pct}% card fee of ${money(fc.fee)}</small>` : ''}</button></div>
    <div class="payhalves">
      <div class="paysec c-g"><h4>💵 Cash</h4>
        <div class="cashgrid">${cashQuick(bal).map(v => `<button data-act="cashquick" data-v="${v}">${money(v)}</button>`).join('')}
          <button data-act="paywith" data-m="cash" aria-pressed="${payWith === 'cash'}">Other amount</button></div>
        <p class="hint" style="margin:6px 0 0">Tap what they handed you. The change shows big.</p></div>
      <form class="paysec c-b" data-form="paycheck"><h4>📝 Check</h4>
        <div class="row"><label>Check number<input name="check_no" inputmode="numeric" required></label>
          <label>Amount ($)<input name="amount" inputmode="decimal" value="${bal.toFixed(2)}" required class="money-in"></label></div>
        <p class="err" id="checkerr"></p>
        <button class="pri paycheckbtn">Pay by check</button></form>
    </div>
    <div class="paysec"><h4>Other</h4>
      <div class="paybtns other">
        <button class="${PAY.account[1]}" data-act="paywith" data-m="account" aria-pressed="${payWith === 'account'}">Charge to account</button>
        <button data-act="paywith" data-m="finance" aria-pressed="${payWith === 'finance'}">Lender financing (Sheffield…)</button>
        <button data-act="paywith" data-m="ach" aria-pressed="${payWith === 'ach'}">ACH / bank transfer</button></div>
      <p class="hint" style="margin:6px 0 0">Paying part one way and part another? Change the amount, and the rest stays owed for the next payment.</p></div>
  </div>`;
}

function payForm(m, s) {
  const bal = s.balance.toFixed(2);
  const lenders = app.settings.lenders || [];
  const amt = (label, v = bal) => `<label>${label}<input name="amount" inputmode="decimal" value="${v}" required class="money-in"></label>`;
  const forms = {
    cash: `${amt('Cash handed to you ($)')}<p class="hint">If they hand you more, the app shows the change to give back.</p>`,
    check: `<div class="row">${amt('Check amount ($)')}<label>Check number<input name="check_no" inputmode="numeric"></label></div>`,
    card: (() => {
      const fc = cardFeeCalc(s, s.balance, false);
      return `<div class="row">${amt('Amount of the sale to pay by card ($)').replace('name="amount"', 'name="amount" data-act-input="cardfee"')}
        <label>${cardCo()} approval or receipt # (optional)<input name="ref" autocomplete="off"></label></div>
      ${fc.applies ? `<label class="chk"><input type="checkbox" name="debit" data-act-change="cardfee"> Debit card (no card fee)</label>` : ''}
      <div id="cardrun" class="warn c-p">${cardRunHtml(fc)}</div>
      <p class="hint">Never type the card number.</p>`;
    })(),
    account: `<div class="warn c-o"><b>No money today.</b> The ${money(s.balance)} goes on ${esc(s.customer_name || 'the customer')}'s account to pay later.
      ${s.customer_id ? '' : '<br><b>Pick the customer first.</b>'}${s.signed ? '' : '<br><b>The customer needs to sign below first.</b>'}</div>
      ${s.customer_id ? (() => {
        const lim = s.customer_credit_limit, after = r2(s.customer_owed + s.balance);
        if (lim === null) return `<p class="hint">Owes ${money(s.customer_owed)} on account now. No credit limit set.</p>`;
        const over = after > lim;
        return `<div class="warn ${over ? 'c-r' : 'c-g'}">Owes ${money(s.customer_owed)} now · credit limit <b>${money(lim)}</b> · after this charge <b>${money(after)}</b>
          ${over ? `<br><b>This is over their credit limit.</b> Take another payment${isMgr() ? ', or tick below to allow it' : ', or ask a manager'}.` : ''}</div>
          ${over && isMgr() ? '<label class="chk"><input type="checkbox" name="over_limit_ok"> Manager: allow this charge over the limit (noted in the log)</label>' : ''}`;
      })() : ''}
      <input type="hidden" name="amount" value="${bal}">`,
    finance: `<div class="row"><label>Lender<select name="lender" required>${lenders.map(l => `<option>${esc(l)}</option>`).join('')}<option value="">Other (type below)</option></select></label>
        <label>Other lender<input name="lender_other"></label></div>
      <div class="row">${amt('Amount the lender is paying ($)')}<label>Dealer fee ($)<input name="dealer_fee" inputmode="decimal" value="0"></label><label>Lender approval or contract #<input name="ref"></label></div>
      <p class="hint">The lender's money usually arrives by ACH in 3 to 4 days. Mark it received in <b>Owed to us</b>. It shows on the close-of-day report until then.</p>`,
    ach: `<div class="row">${amt('Amount ($)')}<label>Reference (optional)<input name="ref"></label></div>`
  };
  return `<form data-form="pay" data-m="${m}" class="payform ${PAY[m][1]}"><h4>${PAY[m][0]}</h4>${forms[m]}
    <p class="err" id="payerr"></p><button class="pri" style="min-height:54px;font-size:18px">${m === 'account' ? 'Charge to account' : 'Record ' + PAY[m][0].toLowerCase()}</button></form>`;
}

function cardRunHtml(fc) {
  if (!fc.fee) return `<b>Run ${money(fc.run)} on the ${cardCo()} machine.</b> When it's approved, tap Record card.${fc.applies ? '' : ` <small>(No card fee: the sale is ${money(fc.over)} or less.)</small>`}`;
  return `Card fee ${fc.pct}% (sales over ${money(fc.over)}): <b>${money(fc.fee)}</b>${fc.taxUp ? ` + ${money(fc.taxUp)} tax on the fee` : ''}<br>
    <b style="font-size:20px">Run ${money(fc.run)} on the ${cardCo()} machine.</b> The fee goes on the invoice as its own line.`;
}

// Signature pad: finger, stylus or mouse
function signaturePad() {
  const s = app.cache.sale;
  $('#signbtn').hidden = true;
  $('#sigpad').innerHTML = `<p class="hint" style="margin-top:0">Hand the iPad to the customer. They sign with a finger in the box.</p>
    <canvas id="sigc" width="700" height="220" aria-label="Sign here"></canvas>
    <label>Name of the person signing (picking up)<input id="signame" value="${esc(s.customer_name || '')}"></label>
    <div class="acts" style="justify-content:flex-start"><button data-act="signclear">Clear</button><button data-act="signcancel">Cancel</button><button class="pri" data-act="signsave">Save signature</button></div>`;
  sigCanvas($('#sigc'));
}
function sigCanvas(cv) {
  const ctx = cv.getContext('2d');
  ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
  let drawing = false, last = null;
  cv.dataset.inked = '';
  const pt = e => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) * cv.width / r.width, (e.clientY - r.top) * cv.height / r.height]; };
  cv.addEventListener('pointerdown', e => { drawing = true; last = pt(e); cv.setPointerCapture(e.pointerId); e.preventDefault(); });
  cv.addEventListener('pointermove', e => {
    if (!drawing) return;
    const p = pt(e);
    ctx.beginPath(); ctx.moveTo(...last); ctx.lineTo(...p); ctx.stroke();
    last = p; cv.dataset.inked = '1'; e.preventDefault();
  });
  const stop = () => { drawing = false; };
  cv.addEventListener('pointerup', stop); cv.addEventListener('pointercancel', stop);
}

function receiptHtml(s) {
  const S = app.settings.shop || {};
  return `<div class="pr"><img class="plogo" src="/img/logo.jpg" alt=""><p class="pc">${esc(S.address)}<br>${esc(S.phone)}</p>
    <h2>${s.status === 'void' ? 'VOID · ' : ''}Sale ${saleNo(s)}</h2><p>${fmtWhen(s.paid_at || s.created_at)}${s.created_by_name ? ' · ' + esc(s.created_by_name) : ''}</p>
    ${s.customer_id ? `<p><b>${esc(s.customer_name)}</b>${s.customer_company ? '<br>' + esc(s.customer_company) : ''}<br>${esc(fmtPhone(s.customer_phone))}</p>` : ''}
    ${s.repairs && s.repairs.length > 1 ? `<p>Repairs: ${s.repairs.map(r => `tag ${esc(r.tag_label)} (#${r.number})`).join(', ')}</p>` : s.wo_id ? `<p>Repair tag ${s.wo_tag} (repair #${s.wo_number})</p>` : ''}
    <table>${s.lines.map(l => `<tr><td>${l.qty !== 1 ? l.qty + ' × ' : ''}${esc(l.description)}${l.part_no ? ' ' + esc(l.part_no) : ''}${l.serial ? '<br>Serial ' + esc(l.serial) : ''}</td><td class="n">${money(l.qty * l.price)}</td></tr>`).join('')}
      <tr class="tt"><td>Subtotal</td><td class="n">${money(s.subtotal)}</td></tr>
      <tr><td>${s.tax_mode === 'tax' ? `Sales tax ${Number(s.tax_rate)}%` : s.tax_mode === 'ag' ? `No tax: Ag/Timber ${esc(s.ag_number)}` : `No tax: ${esc(s.exempt_note)}`}</td><td class="n">${money(s.tax)}</td></tr>
      <tr class="tt"><td>Total</td><td class="n">${money(s.total)}</td></tr>
      ${s.payments.map(p => `<tr><td>${PAY[p.method][0]}${p.check_no ? ' #' + esc(p.check_no) : ''}${p.lender ? ' · ' + esc(p.lender) : ''}${p.method === 'account' ? ' (to pay later)' : ''}</td><td class="n">${money(p.amount)}</td></tr>${p.method === 'cash' && p.tendered > p.amount ? `<tr><td>Cash handed ${money(p.tendered)} · change</td><td class="n">${money(p.tendered - p.amount)}</td></tr>` : ''}`).join('')}
      ${s.balance > 0 ? `<tr class="tt"><td>Still owed</td><td class="n">${money(s.balance)}</td></tr>` : ''}</table>
    ${s.notes ? `<p style="margin-top:8px"><b>Notes:</b> ${esc(s.notes)}</p>` : ''}
    ${s.signed ? `<p style="margin-top:10px">Picked up and signed by <b>${esc(s.signed_name)}</b> · ${fmtWhen(s.signed_at)}</p><img src="/api/sales/${s.id}/signature" alt="" style="max-width:100%;border-bottom:1px solid #000">` : ''}
    ${s.payments.some(p => p.method === 'account') ? '<p>I agree to pay the amount charged to my account.</p>' : ''}
    <p class="pc" style="margin-top:12px">Thank you!<br>${esc(S.hours)}</p></div>`;
}

// ---------- Close the day ----------

async function pageDay(date) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const d = await GET('/day/' + (date || 'today'));
  app.cache.day = d;
  const m = d.money, t = d.totals, c = d.close;
  const cashIn = m.cash + m.paid_off_cash;
  const checksIn = m.check + m.paid_off_check;
  const os = c ? c.over_short : 0;
  const osc = !c ? '' : os === 0 ? 'c-g' : os < 0 ? 'c-r' : 'c-y';
  frame('#/sales', `${salesNav('#/day')}
    <div class="bar"><h2 style="font-size:21px">Close of day · ${fmtDate(d.date)}</h2>
      <label style="display:flex;gap:8px;align-items:center">Another day <input type="date" value="${d.date}" max="${today()}" data-act-change="daypick" style="width:auto"></label>
      <button data-act="printday">Print report</button></div>
    ${d.open_sales ? `<div class="warn c-o"><b>${d.open_sales} sale${d.open_sales === 1 ? ' is' : 's are'} not finished.</b> Finish or void ${d.open_sales === 1 ? 'it' : 'them'} before counting: <a href="#/sales/open">see them</a>.</div>` : ''}
    <div class="grid2"><div>
      <div class="panel"><h3>Sales</h3><dl class="sum">
        <dt>Sales finished</dt><dd>${t.count} · <b>${money(t.sales)}</b></dd>
        <dt>Sales tax collected</dt><dd>${money(t.tax)} on ${money(t.taxable)}</dd>
        <dt>Ag/Timber sales (no tax)</dt><dd>${money(t.ag_exempt)}</dd>
        <dt>Other no-tax sales</dt><dd>${money(t.other_exempt)}</dd>
        ${t.returns ? `<dt>Returns</dt><dd>${t.returns} · <b style="color:var(--cr)">${money(t.refunded)} given back</b> <small class="mut">(already taken off the sales above)</small></dd>` : ''}
        ${t.voids ? `<dt>Voided</dt><dd>${t.voids}</dd>` : ''}</dl></div>
      <div class="panel" style="margin-top:16px"><h3>How it was paid</h3><dl class="sum daymoney">
        <dt>${pill(PAY.cash)}</dt><dd>${money(m.cash)}${m.paid_off_cash ? ` + ${money(m.paid_off_cash)} paid on accounts` : ''}</dd>
        <dt>${pill(PAY.check)}</dt><dd>${money(m.check)}${m.paid_off_check ? ` + ${money(m.paid_off_check)} paid on accounts` : ''}</dd>
        <dt>${pill(PAY.card)}</dt><dd>${money(m.card + m.paid_off_card)} <small class="mut">(${cardCo()} deposits this)</small></dd>
        ${m.ach || m.paid_off_ach ? `<dt>${pill(PAY.ach)}</dt><dd>${money(m.ach + m.paid_off_ach)}</dd>` : ''}
        <dt>${pill(PAY.account)}</dt><dd>${money(m.account)} <small class="mut">charged to accounts today</small></dd>
        <dt>${pill(PAY.finance)}</dt><dd>${money(m.finance)}${m.dealer_fee ? ` · dealer fees ${money(m.dealer_fee)}` : ''} <small class="mut">waiting on the lender's ACH</small></dd>
        ${m.refund_cash || m.refund_card || m.shopcheck || m.refund_account ? `<dt>${pill(['Refunds', 'c-r'])}</dt><dd>${[m.refund_cash && `${money(m.refund_cash)} cash from the drawer (taken off the cash above)`, m.refund_card && `${money(m.refund_card)} back on cards`, m.shopcheck && `${money(-m.shopcheck)} by shop check`, m.refund_account && `${money(m.refund_account)} taken off accounts`].filter(Boolean).join('<br>')}</dd>` : ''}
        ${m.lender_received ? `<dt>Lender money arrived</dt><dd>${money(m.lender_received)}</dd>` : ''}
      </dl><p class="hint">Charges and lender money are not in the drawer. See <a href="#/owed">Owed to us</a>.</p></div>
      ${d.checks.length ? `<div class="panel" style="margin-top:16px"><h3>Checks in the drawer</h3><table class="wtbl"><tbody>${d.checks.map(k => `<tr><td>${k.check_no ? '#' + esc(k.check_no) : 'no #'}</td><td>${esc(k.customer_name || 'Walk-in')} · S-${k.sale_number}</td><td class="n">${money(k.amount)}</td></tr>`).join('')}</tbody></table></div>` : ''}
      <div class="panel" style="margin-top:16px"><h3>Sales list</h3><div class="list">${d.sales.map(saleRow).join('') || '<p class="empty">No sales.</p>'}</div></div>
    </div><div>
      ${c ? `<div class="panel"><h3>Closed by ${esc(c.closed_by_name || '')} · ${fmtWhen(c.closed_at)}</h3>
          <div class="due ${osc}">${os === 0 ? 'Drawer is right on' : os < 0 ? `Short <b>${money(-os)}</b>` : `Over <b>${money(os)}</b>`}</div>
          <dl class="sum"><dt>Cash counted</dt><dd>${money(c.cash_counted)} (expected ${money(c.cash_expected)})</dd>
            <dt>Checks counted</dt><dd>${money(c.checks_counted)} (expected ${money(c.checks_expected)})</dd>
            <dt>Left in drawer</dt><dd>${money(c.float_amount)}</dd></dl>
          <div class="warn c-b"><b>Deposit bag for ${fmtDate(d.date)}:</b> cash ${money(c.deposit_cash)} + checks ${money(c.deposit_checks)} = <b>${money(c.deposit_cash + c.deposit_checks)}</b>
            <br>${c.deposit_id ? `Deposited at the bank ${fmtDate(c.deposited_on)}.` : 'Not at the bank yet. Mark it in <a href="#/deposits">Deposits</a> when it goes.'}</div>
          ${c.notes ? `<div class="note">${esc(c.notes)}</div>` : ''}
          ${!c.deposit_id && isMgr() ? '<button data-act="recount">Recount (manager)</button>' : ''}</div><div id="recount"></div>` : closeForm(d, cashIn, checksIn)}
    </div></div>`);
}

function closeForm(d, cashIn, checksIn) {
  const c = d.close;
  return `<form class="panel form" data-form="dayclose" style="max-width:none"><h3>Count the drawer</h3>
    <dl class="sum"><dt>Start of day (kept in drawer)</dt><dd>${money(d.float)}</dd><dt>+ Cash taken today</dt><dd>${money(cashIn)}</dd>
      <dt><b>Cash that should be there</b></dt><dd><b>${money(d.float + cashIn)}</b></dd><dt><b>Checks that should be there</b></dt><dd><b>${money(checksIn)}</b> (${d.checks.length})</dd></dl>
    <div class="row"><label>Cash counted, all of it ($)<input name="cash_counted" inputmode="decimal" required class="money-in" value="${c ? c.cash_counted : ''}"></label>
      <label>Checks counted, total ($)<input name="checks_counted" inputmode="decimal" class="money-in" value="${c ? c.checks_counted : ''}"></label></div>
    <div class="row"><label>Number of checks<input name="check_count" inputmode="numeric" value="${c ? c.check_count : d.checks.length}"></label>
      <label>Leave in the drawer ($)<input name="float_amount" inputmode="decimal" value="${d.float}"></label></div>
    <label>Notes (anything off?)<textarea name="notes">${c ? esc(c.notes) : ''}</textarea></label>
    <p class="hint">The app keeps ${money(d.float)} in the drawer and puts the rest of the cash and all checks in the deposit bag. The bag can sit a day or two: mark it in <b>Deposits</b> when it goes to the bank.</p>
    <p class="err" id="err"></p><button class="pri" style="min-height:56px;font-size:18px">Close the day</button></form>`;
}

function dayPrint(d) {
  const m = d.money, t = d.totals, c = d.close, S = app.settings.shop || {};
  const row = (a, b) => `<tr><td>${a}</td><td class="n">${b}</td></tr>`;
  return `<div class="pr"><h2 class="pc">${esc(S.name || 'Brenham Repair Center')}</h2><h2>Close of day · ${fmtDate(d.date)}</h2>
    <table>${row('Sales finished', t.count)}${row('Sales total', money(t.sales))}${row('Sales tax collected', money(t.tax))}${row('Ag/Timber (no tax)', money(t.ag_exempt))}${row('Other no-tax', money(t.other_exempt))}
    <tr class="tt"><td>Payments</td><td></td></tr>${row('Cash', money(m.cash + m.paid_off_cash))}${row('Checks', money(m.check + m.paid_off_check))}${row(`Card (${cardCo()})`, money(m.card + m.paid_off_card))}
    ${m.ach || m.paid_off_ach ? row('ACH', money(m.ach + m.paid_off_ach)) : ''}${row('Charged to accounts', money(m.account))}${row('Lender financing (pending)', money(m.finance))}${m.dealer_fee ? row('Dealer fees', money(m.dealer_fee)) : ''}${m.lender_received ? row('Lender money arrived', money(m.lender_received)) : ''}
    ${c ? `<tr class="tt"><td>Drawer</td><td></td></tr>${row('Cash expected', money(c.cash_expected))}${row('Cash counted', money(c.cash_counted))}${row('Checks expected', money(c.checks_expected))}${row('Checks counted', money(c.checks_counted) + ` (${c.check_count})`)}
      ${row(c.over_short < 0 ? 'SHORT' : c.over_short > 0 ? 'OVER' : 'Over / short', money(Math.abs(c.over_short)))}${row('Left in drawer', money(c.float_amount))}
      <tr class="tt"><td>Deposit bag</td><td class="n">${money(c.deposit_cash + c.deposit_checks)}</td></tr>${row('Cash', money(c.deposit_cash))}${row('Checks', money(c.deposit_checks))}` : '<tr class="tt"><td>Drawer not counted yet</td><td></td></tr>'}</table>
    ${d.checks.length ? `<h2>Checks</h2><table>${d.checks.map(k => row(`${k.check_no ? '#' + esc(k.check_no) + ' ' : ''}${esc(k.customer_name || 'Walk-in')}`, money(k.amount))).join('')}</table>` : ''}
    ${c ? `<p>Closed by ${esc(c.closed_by_name || '')} · ${fmtWhen(c.closed_at)}</p>${c.notes ? `<p>${esc(c.notes)}</p>` : ''}` : ''}
    <p style="margin-top:24px">Bag counted again by: ______________________ Date: ________</p></div>`;
}

// ---------- Deposits ----------

async function pageDeposits() {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const { bags, done } = await GET('/deposits');
  const total = bags.reduce((t, b) => t + b.deposit_cash + b.deposit_checks, 0);
  frame('#/sales', `${salesNav('#/deposits')}
    <form class="panel form" data-form="deposit" style="max-width:none"><h3>Bags waiting to go to the bank</h3>
      ${bags.length ? `<p class="hint" style="margin-top:0">Recount the bags, tick the ones going to the bank together, and save. ${isMgr() ? '' : 'A manager marks deposits.'}</p>
        <div class="list">${bags.map(b => `<label class="bagrow c-b"><input type="checkbox" name="bag_${b.id}" ${isMgr() ? 'checked' : 'disabled'}>
          <b>${fmtDate(b.business_date)}</b><span>cash ${money(b.deposit_cash)} + checks ${money(b.deposit_checks)} (${b.check_count}) = <b>${money(b.deposit_cash + b.deposit_checks)}</b>${b.over_short ? ` · drawer ${b.over_short < 0 ? 'short' : 'over'} ${money(Math.abs(b.over_short))}` : ''}</span></label>`).join('')}</div>
        <p>All bags: <b>${money(total)}</b></p>
        ${isMgr() ? `<div class="row"><label>Date deposited<input type="date" name="deposited_on" value="${today()}" max="${today()}"></label><label>Notes (optional)<input name="notes"></label></div>
          <p class="err" id="err"></p><button class="pri">Mark deposited at the bank</button>` : ''}` : '<p class="empty">No bags waiting. Days show up here after they are closed.</p>'}
    </form>
    <div class="panel" style="margin-top:16px"><h3>Deposits made</h3>
      ${done.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>Bank date</th><th>Days in it</th><th class="n">Cash</th><th class="n">Checks</th><th class="n">Total</th><th>By</th></tr></thead><tbody>
        ${done.map(x => `<tr><td>${fmtDate(x.deposited_on)}</td><td>${esc(x.days || '')}</td><td class="n">${money(x.cash)}</td><td class="n">${money(x.checks)}</td><td class="n"><b>${money(x.cash + x.checks)}</b></td><td>${esc(x.created_by_name || '')}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">None yet.</p>'}
    </div>`);
}

// ---------- Owed to us: charge accounts and lenders ----------

async function pageOwed() {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const list = await GET('/receivables');
  app.cache.owed = list;
  const acct = list.filter(p => p.method === 'account');
  const fin = list.filter(p => p.method !== 'account');
  const age = p => daysSince(p.created_at);
  // One line per customer, oldest first
  const byCust = {};
  for (const p of acct) (byCust[p.customer_id] = byCust[p.customer_id] || { name: p.customer_name, company: p.customer_company, phone: p.customer_phone, id: p.customer_id, rows: [] }).rows.push(p);
  frame('#/sales', `${salesNav('#/owed')}
    <div class="grid2"><div class="panel"><h3>Charged to accounts · ${money(acct.reduce((t, p) => t + p.amount, 0))}</h3>
      ${Object.values(byCust).map(cu => `<div class="owedcust"><p><a href="#/customer/${cu.id}"><b>${esc(cu.name)}</b></a>${cu.company ? ' · ' + esc(cu.company) : ''} · ${esc(fmtPhone(cu.phone))} · owes <b>${money(cu.rows.reduce((t, p) => t + p.amount, 0))}</b></p>
        <div class="list">${cu.rows.map(p => `<a href="#/sale/${p.sale_id}" class="${age(p) > 60 ? 'c-r' : age(p) > 30 ? 'c-y' : 'c-o'}"><b>S-${p.sale_number} · ${money(p.amount)}</b><span>${fmtDate(p.sale_date)} · ${age(p)} days</span>
          <span class="btnlink" data-act="owedpay" data-id="${p.id}">Paid</span></a>`).join('')}</div></div>`).join('') || '<p class="empty">Nobody owes on account.</p>'}
      <p class="hint">Gold: over 30 days. Red: over 60 days.</p></div>
    <div class="panel"><h3>Lender financing waiting · ${money(fin.reduce((t, p) => t + p.amount - p.dealer_fee, 0))}</h3>
      ${fin.length ? `<div class="list">${fin.map(p => `<a href="#/sale/${p.sale_id}" class="${age(p) > 7 ? 'c-r' : 'c-y'}"><b>${esc(p.lender || PAY[p.method][0])} · ${esc(p.customer_name || '')}</b>
        <span>S-${p.sale_number} · ${money(p.amount)}${p.dealer_fee ? ` − fee ${money(p.dealer_fee)} = <b>${money(p.amount - p.dealer_fee)}</b> expected` : ''} · ${age(p)} days</span>
        <span class="btnlink" data-act="owedpay" data-id="${p.id}">Money arrived</span></a>`).join('')}</div>` : '<p class="empty">Nothing waiting on lenders.</p>'}
      <p class="hint">Red: more than 7 days. Call the lender.</p></div></div>
    <div id="owedform"></div>`);
}

function owedForm(p) {
  const fin = p.method === 'finance';
  return `<form class="panel form" data-form="owedpaid" data-id="${p.id}" style="margin-top:16px"><h3>${fin ? `${esc(p.lender)} money arrived` : `${esc(p.customer_name)} paid S-${p.sale_number}`}</h3>
    ${fin ? '' : `<label>How did they pay?</label><div class="paybtns" style="margin:6px 0 10px">${['cash', 'check', 'card'].map((m, i) => `<label class="chk ${PAY[m][1]} radiobtn"><input type="radio" name="how" value="${m}" ${i === 0 ? 'checked' : ''}> ${PAY[m][0]}</label>`).join('')}</div>`}
    <div class="row"><label>Amount ($)<input name="received_amount" inputmode="decimal" value="${(p.amount - p.dealer_fee).toFixed(2)}" ${fin ? '' : 'readonly'}></label>
      <label>Date<input type="date" name="received_on" value="${today()}" max="${today()}"></label>
      <label>${fin ? 'ACH reference' : 'Check # or card receipt #'} (optional)<input name="ref"></label></div>
    ${fin ? '' : '<p class="hint">Cash and checks go in today\'s drawer count. Run cards on the ' + cardCo() + ' machine first.</p>'}
    <p class="err" id="err"></p><div class="acts" style="justify-content:flex-start"><button class="pri">Save</button><button type="button" data-act="owedcancel">Cancel</button></div></form>`;
}

// ---------- Monthly statements ----------

async function pageStatements(month) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const d = await GET('/statements' + (month ? '?month=' + month : ''));
  app.cache.stmts = d;
  const owing = d.statements.filter(x => x.closing > 0);
  const printing = owing.filter(x => x.customer.stmt_print || (!x.customer.stmt_text && !x.customer.stmt_email));
  const sendCount = owing.filter(x => x.customer.stmt_text || x.customer.stmt_email).length;
  const label = new Date(d.start + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  frame('#/sales', `${salesNav('#/statements')}
    <div class="bar"><h2 style="font-size:21px">Statements for ${esc(label)}</h2>
      <label style="display:flex;gap:8px;align-items:center">Month <input type="month" value="${d.month}" data-act-change="stmtmonth" style="width:auto"></label></div>
    <div class="warn c-b">On the 1st, send each customer their statement. Each PDF is the statement first, then a copy of every unpaid invoice (with the signature).
      Tap <b>Email or text</b> for one customer, or <b>Print all</b> to mail them.</div>
    ${owing.length ? `<div class="acts" style="justify-content:flex-start">${printing.length ? `<button class="pri" data-act="stmtall">Print all ${printing.length} marked Print statement</button>` : ''}
      <span class="hint">${owing.length} owe ${money(owing.reduce((t, x) => t + x.closing, 0))} in all${sendCount ? ` · ${sendCount} to text or email: tap <b>Email or text</b> on each` : ''}</span></div>` : ''}
    <div class="list" style="margin-top:12px">${d.statements.map(x => `<a href="#/customer/${x.customer_id}" class="${x.closing <= 0 ? 'c-g' : x.aging.d60 || x.aging.d90 ? 'c-r' : x.aging.d30 ? 'c-y' : 'c-o'}">
      <b>${esc(x.customer.name)}${x.customer.company ? ' · ' + esc(x.customer.company) : ''}</b>
      <span>${x.closing > 0 ? `owes <b>${money(x.closing)}</b> · ${x.unpaid.length} unpaid invoice${x.unpaid.length === 1 ? '' : 's'}` : 'paid up'}${x.aging.d30 + x.aging.d60 + x.aging.d90 > 0 ? ` · ${money(x.aging.d30 + x.aging.d60 + x.aging.d90)} over 30 days` : ''} · ${x.customer.email ? esc(x.customer.email) : 'no email'}</span>
      ${stmtPills(x.customer)}
      <span class="btnlink" data-act="stmtone" data-id="${x.customer_id}">Email or text</span><span class="btnlink" data-act="stmtview" data-id="${x.customer_id}">Print</span></a>`).join('') || '<p class="empty">No charge-account activity that month.</p>'}</div>
    <p class="hint">Gold: part of the balance is over 30 days. Red: over 60 days. Green: paid up this month (no statement needed).</p>`);
}

const printPdf = async url => {
  toast('Making the PDF…');
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not make the PDF.');
    window.open(URL.createObjectURL(await res.blob()), '_blank');
  } catch (e) { oops(e); }
};

// ---------- Inventory ----------

async function pageInventory(filter) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  if (filter === 'models') return pageModelParts();
  if (filter === 'count') return pageCount();
  if (filter === 'adjust') return pageAdjustments();
  if (filter === 'reorder') return pageReorder();
  const list = await GET('/items' + (filter === 'low' ? '?low=1' : ''));
  frame('#/sales', `${salesNav('#/inventory')}
    <div class="bar"><label style="flex:1">Search by part number, barcode, name or brand<input id="invq" data-act-input="invfind" autocomplete="off"></label>
      <div class="subnav" style="margin:0"><a href="#/inventory" ${filter !== 'low' ? 'aria-current="page"' : ''}>Recent</a><a href="#/inventory/low" ${filter === 'low' ? 'aria-current="page"' : ''}>Low stock</a><a href="#/inventory/models">Parts by model</a><a href="#/inventory/count">📋 Count</a><a href="#/inventory/adjust">± Adjustments</a><a href="#/inventory/reorder">Reorder list</a><a href="#/po">Purchase orders</a></div>
      ${isMgr() ? '<button class="pri" data-act="itemedit" data-id="">+ Add an item</button>' : ''}</div>
    <div id="itemform"></div>
    <div id="labelq">${labelQueue()}</div>
    <div id="invlist" class="list">${invRows(list)}</div>
    <p class="hint">${isMgr() ? 'Tap an item to change its price or count. ' : ''}Bringing in the Flyntlok parts list and supplier price files comes next.</p>`);
}
// ---------- Change an item's price from the inventory list (managers) ----------
async function priceOpen(id) {
  if (!isMgr()) { toast('Only a manager can change prices'); return; }
  const it = await GET('/items/' + id);
  const box = $('#itemform');
  box.innerHTML = `<form class="form panel adjform" data-form="pricesave" data-id="${it.id}" style="max-width:640px;margin:0 0 16px">
    <h3 style="margin-top:0">Price: ${it.part_no ? `<span class="mono">${esc(it.part_no)}</span> · ` : ''}${esc([it.brand, it.description].filter(Boolean).join(' '))}</h3>
    <div class="row"><label>Price ($)<input name="list_price" inputmode="decimal" value="${Number(it.list_price).toFixed(2)}" required></label>
      <label>Our cost ($)<input name="cost" inputmode="decimal" value="${Number(it.cost).toFixed(2)}"></label></div>
    <p class="hint" id="pricemargin"></p>
    <p class="err" id="priceerr"></p>
    <div class="acts" style="justify-content:flex-start"><button class="pri">Save the price</button><button type="button" data-act="adjclose">Cancel</button></div>
    <p class="hint">Price changes are saved in the activity log with who changed them.</p></form>`;
  box.scrollIntoView({ block: 'start' });
  priceMargin();
  const f = box.querySelector('[name=list_price]'); f.focus(); f.select();
}
function priceMargin() {
  const f = document.querySelector('[data-form=pricesave]'); if (!f) return;
  const p = Number(f.list_price.value), c = Number(f.cost.value);
  $('#pricemargin').textContent = p > 0 && c > 0 ? `Margin ${Math.round((p - c) / p * 100)}% · ${money(p - c)} each` : '';
}
document.addEventListener('input', e => { if (e.target.closest('[data-form=pricesave]')) priceMargin(); });
Object.assign(ACT, { priceopen: d => priceOpen(d.id).catch(oops) });
Object.assign(FORM, {
  pricesave: async (f, form) => {
    if (!(Number(f.list_price) >= 0) || f.list_price === '') { $('#priceerr').textContent = 'Type the price.'; return; }
    try { const it = await PATCH('/items/' + form.dataset.id, { list_price: f.list_price, cost: f.cost }); toast(`Saved: ${money(it.list_price)}`); refresh(); } catch (e) { $('#priceerr').textContent = e.message; }
  }
});

// ---------- Inventory adjustments: change the count on hand during the year, with why ----------
const ADJ_REASONS = { damaged: 'Damaged', lost: 'Lost or missing', found: 'Found', shop_use: 'Used in the shop', supplier_return: 'Sent back to the supplier', correction: 'Count was wrong', other: 'Other' };
async function adjOpen(id) {
  const it = (await GET('/items/' + id).catch(() => null)) || (app.cache.invList || []).find(x => x.id === Number(id));
  const box = $('#itemform');
  box.innerHTML = `<form class="form panel adjform" data-form="adjsave" data-id="${it.id}" style="max-width:640px;margin:0 0 16px">
    <h3 style="margin-top:0">± Adjust the count: ${it.part_no ? `<span class="mono">${esc(it.part_no)}</span> · ` : ''}${esc([it.brand, it.description].filter(Boolean).join(' '))}</h3>
    <p style="margin:0 0 8px">On hand now: <b class="bigqty">${Number(it.on_hand)}</b></p>
    <div class="row"><label>New count on the shelf<input name="set" inputmode="decimal" autocomplete="off" placeholder="What's really there"></label>
      <label>or add / take off (− to take off)<input name="change" inputmode="decimal" autocomplete="off" placeholder="e.g. -1 or 3"></label></div>
    <p style="margin:6px 0 4px"><b>Why?</b></p>
    <div class="paybtns other">${Object.entries(ADJ_REASONS).map(([k, t]) => `<label class="chk retreason"><input type="radio" name="reason" value="${k}" required> ${t}</label>`).join('')}</div>
    <label>Note (optional; needed for Other)<input name="note" maxlength="200"></label>
    <p class="err" id="adjerr"></p>
    <div class="acts" style="justify-content:flex-start"><button class="pri">Save the new count</button><button type="button" data-act="adjclose">Cancel</button></div>
    <p class="hint">Saved with who did it and when, under <a href="#/inventory/adjust">± Adjustments</a>.</p></form>`;
  box.scrollIntoView({ block: 'start' });
  box.querySelector('[name=set]').focus();
}
Object.assign(ACT, {
  adjopen: d => adjOpen(d.id).catch(oops),
  adjclose: () => { $('#itemform').innerHTML = ''; }
});
Object.assign(FORM, {
  adjsave: async (f, form) => {
    if ((f.set === '') === (f.change === '')) { $('#adjerr').textContent = f.set === '' ? 'Type the new count, or how many to add or take off.' : 'Type one or the other, not both.'; return; }
    try { const it = await POST(`/items/${form.dataset.id}/adjust`, f); toast(`Saved: ${Number(it.on_hand)} on hand`); refresh(); } catch (e) { $('#adjerr').textContent = e.message; }
  }
});
async function pageAdjustments() {
  const F = app.cache.adjF = app.cache.adjF || { from: '', to: '' };
  const d = await GET(`/inv-adjustments?from=${F.from || ''}&to=${F.to || ''}`);
  app.cache.adjRows = d.rows;
  const mgr = isMgr();
  const val = d.rows.reduce((t, a) => t + (a.to_qty - a.from_qty) * (a.cost || 0), 0);
  frame('#/sales', `${salesNav('#/inventory')}
    <div class="bar"><h2>± Inventory adjustments</h2><a class="btnlink" href="#/inventory">Back to inventory</a></div>
    <form class="bar" data-form="adjf"><label>From<input type="date" name="from" value="${F.from}"></label><label>To<input type="date" name="to" value="${F.to}"></label><button>Show</button>
      <button type="button" data-act="adjprint">Print</button><button type="button" data-act="adjcsv">Download for Excel</button></form>
    <p class="hint">Every change to a count on hand that isn't a sale, a return or a received order: adjustments, the yearly count, and changes made on an item. To adjust an item, tap <b>± Adjust count</b> on it in Inventory.</p>
    <div id="adjsheet"><div class="scroll"><table class="wtbl"><thead><tr><th>When</th><th>Item</th><th class="n">Was</th><th class="n">Now</th><th class="n">Change</th><th>Why</th><th>Who</th>${mgr ? '<th class="n">At cost</th>' : ''}</tr></thead><tbody>
      ${d.rows.map(a => { const ch = Math.round((a.to_qty - a.from_qty) * 100) / 100; return `<tr><td style="white-space:nowrap">${fmtWhen(a.at)}</td><td>${a.part_no ? `<span class="mono">${esc(a.part_no)}</span> ` : ''}${esc([a.brand, a.description].filter(Boolean).join(' '))}</td>
        <td class="n">${a.from_qty}</td><td class="n">${a.to_qty}</td><td class="n"><b style="color:${ch < 0 ? 'var(--cr)' : 'var(--cg)'}">${ch > 0 ? '+' : ''}${ch}</b></td><td>${esc(a.reason_name)}${a.note ? ': ' + esc(a.note) : ''}</td><td>${esc(a.staff_name || '')}</td>${mgr ? `<td class="n">${money(ch * (a.cost || 0))}</td>` : ''}</tr>`; }).join('') || '<tr><td colspan="8" class="mut">No adjustments.</td></tr>'}
      </tbody>${mgr && d.rows.length ? `<tfoot><tr><td colspan="7" class="n"><b>Total at cost</b></td><td class="n"><b>${money(val)}</b></td></tr></tfoot>` : ''}</table></div></div>`);
}
Object.assign(FORM, { adjf: (f, form) => { app.cache.adjF = { from: form.from.value, to: form.to.value }; refresh(); } });
const csvSave = (rows, name) => { const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.map(r => r.map(cell).join(',')).join('\n')], { type: 'text/csv' })); a.download = name; a.click(); };
Object.assign(ACT, {
  adjprint: () => printDoc(`<h2>Inventory adjustments</h2><p>Brenham Repair Center</p>${$('#adjsheet').innerHTML}`),
  adjcsv: () => csvSave([['When', 'Part #', 'Brand', 'Description', 'Was', 'Now', 'Change', 'Why', 'Note', 'Who', ...(isMgr() ? ['Cost each'] : [])],
    ...app.cache.adjRows.map(a => [String(a.at).slice(0, 16).replace('T', ' '), a.part_no, a.brand, a.description, a.from_qty, a.to_qty, Math.round((a.to_qty - a.from_qty) * 100) / 100, a.reason_name, a.note, a.staff_name, ...(isMgr() ? [a.cost] : [])])], 'inventory_adjustments.csv')
});

// ---------- The yearly physical count ----------
// A manager starts it. Everyone scans or types each part and how many are on that shelf (the same part on
// two shelves adds up). Counters don't see what the system says, so the count is honest. A manager posts it.
async function pageCount() {
  const d = await GET('/inv-counts');
  const ct = app.cache.count = d.open;
  const mgr = isMgr();
  if (!ct) {
    frame('#/sales', `${salesNav('#/inventory')}
      <div class="bar"><h2>📋 Physical inventory count</h2><a class="btnlink" href="#/inventory">Back to inventory</a></div>
      <div class="panel" style="max-width:760px">${mgr ? `<form data-form="countstart" class="form" style="max-width:none"><h3 style="margin-top:0">Start the count</h3>
          <p class="hint" style="margin-top:0">While the count is going, everyone can count from any device: scan or type a part, then type how many are on that shelf. Sales can go on during the count; they're allowed for when you post it.</p>
          <label>Name<input name="name" value="Inventory count ${new Date().getFullYear()}"></label><button class="pri" style="min-height:56px">Start the count</button></form>`
        : '<p style="margin:0">No count is going right now. A manager starts the yearly count.</p>'}</div>
      ${d.list.length ? `<div class="panel" style="max-width:760px;margin-top:16px"><h3>Past counts</h3><div class="list">${d.list.map(c => `<a class="${c.status === 'posted' ? 'c-g' : 'c-n'}" href="#" data-act="countview" data-id="${c.id}"><b>${esc(c.name)}</b><span>${c.status === 'posted' ? 'Posted ' + fmtDate(c.posted_at) : c.status === 'cancelled' ? 'Cancelled' : 'Going'} · ${c.lines} items counted · started by ${esc(c.started_by_name || '')}</span></a>`).join('')}</div></div>` : ''}
      <div id="countreport"></div>`);
    return;
  }
  const diff = l => Math.round((l.will_be - l.on_hand) * 100) / 100;
  const diffVal = ct.lines.reduce((t, l) => t + diff(l) * l.cost, 0);
  frame('#/sales', `${salesNav('#/inventory')}
    <div class="bar"><h2>📋 ${esc(ct.name)}</h2><span class="chip c-y">Counting now</span><span class="mut">${ct.lines.length} item${ct.lines.length === 1 ? '' : 's'} counted · started ${fmtDate(ct.started_at)} by ${esc(ct.started_by_name || '')}</span></div>
    <div class="grid2"><div>
      <div class="panel countbox"><h3 style="margin-top:0">Count a part</h3>
        <label>1. Scan or type the part number or barcode<input id="cntq" autocomplete="off" enterkeyhint="search" placeholder="Scan, or type and press Enter"></label>
        <div id="cntpick"></div></div>
      <div class="panel" style="margin-top:16px"><h3>Counted so far</h3>
        <label class="boardfind" style="margin-top:0">Find in the list<input id="cntfind" type="search" autocomplete="off"></label>
        <div class="scroll"><table class="wtbl cnttbl"><thead><tr><th>Item</th><th class="n">Counted</th>${mgr ? '<th class="n">System says</th><th class="n">Difference</th>' : ''}<th>Who</th><th></th></tr></thead><tbody>
        ${ct.lines.map(l => { const df = diff(l); return `<tr data-find="${esc([l.part_no, l.barcode, l.brand, l.description].join(' ').toLowerCase())}"><td>${l.part_no ? `<span class="mono">${esc(l.part_no)}</span> ` : ''}${esc([l.brand, l.description].filter(Boolean).join(' '))}</td>
          <td class="n"><b>${l.counted}</b></td>${mgr ? `<td class="n">${l.on_hand}</td><td class="n ${df < 0 ? 'neg' : df > 0 ? 'pos' : ''}">${df > 0 ? '+' : ''}${df}${df ? `<br><small>${money(df * l.cost)}</small>` : ''}</td>` : ''}
          <td><small>${esc(l.counted_by_name || '')}<br>${fmtWhen(l.counted_at)}</small></td>
          <td><button class="sm" data-act="cntagain" data-id="${l.item_id}">Recount</button> <button class="sm" data-act="cntdel" data-id="${l.item_id}" aria-label="Take off the count">✕</button></td></tr>`; }).join('') || `<tr><td colspan="6" class="mut">Nothing counted yet.</td></tr>`}
        </tbody></table></div></div>
    </div><div>
      ${mgr ? `<div class="panel"><h3 style="margin-top:0">Manager: finish the count</h3>
        <dl class="sum"><dt>Items counted</dt><dd>${ct.lines.length}</dd>
          <dt>Counted items that are off</dt><dd>${ct.lines.filter(l => diff(l)).length} · <b>${money(diffVal)}</b> at cost</dd>
          <dt>Items nobody counted yet</dt><dd>${ct.uncounted.n} (${ct.uncounted.qty} pieces, ${money(ct.uncounted.value)} at cost) <button class="sm" data-act="cntuncounted">Show them</button></dd></dl>
        <div id="cntunc"></div>
        <label class="chk"><input type="checkbox" id="cntzero"> Items nobody counted were not found: set them to 0</label>
        <p class="hint">Leave it unticked to keep what the system says for items nobody counted.</p>
        <div class="acts" style="justify-content:flex-start"><button class="pri" data-act="cntpost" style="min-height:56px">Post the count</button>
          <button data-act="cntprint">Print the differences</button><button data-act="cntcsv">Download for Excel</button><button data-act="cntcancel">Cancel the count</button></div>
        <p class="hint">Posting sets each counted item to what was counted, plus or minus anything sold or received after it was counted. Every change is saved under ± Adjustments.</p></div>`
      : `<div class="panel"><h3 style="margin-top:0">How to count</h3><ol style="margin:0;padding-left:20px;line-height:1.6"><li>Scan the part's barcode, or type its part number and press Enter.</li><li>Type how many are on this shelf and press Enter.</li><li>The same part on another shelf? Scan it again: it adds to the count.</li><li>Made a mistake? Tap Recount and type the right total.</li></ol></div>`}
    </div></div>`);
  $('#cntq').focus();
}
function cntPickItem(it, mode) {
  const ct = app.cache.count;
  const had = ct.lines.find(l => l.item_id === it.id);
  $('#cntpick').innerHTML = `<form data-form="cntsave" data-id="${it.id}" class="cntform"><p style="margin:8px 0"><b>${it.part_no ? `<span class="mono">${esc(it.part_no)}</span> · ` : ''}${esc([it.brand, it.description].filter(Boolean).join(' '))}</b>
      ${had ? `<br><span class="chip c-b">Already counted: ${had.counted}</span>` : ''}</p>
    <div class="row"><label>2. How many ${mode === 'set' ? 'in all (the right total)' : 'on this shelf'}<input name="qty" inputmode="decimal" required autocomplete="off" class="bigin"></label>
      <input type="hidden" name="mode" value="${mode || (had ? 'add' : 'set')}"><button class="pri" style="min-height:56px">${had && mode !== 'set' ? 'Add to the count' : 'Save'}</button></div>
    ${had && mode !== 'set' ? `<p class="hint" style="margin:0">It adds to the ${had.counted} already counted. <button type="button" class="sm" data-act="cntagain" data-id="${it.id}">Type the total instead</button></p>` : ''}</form>`;
  $('#cntpick [name=qty]').focus();
}
document.addEventListener('keydown', async e => {
  if (e.key !== 'Enter' || e.target.id !== 'cntq') return;
  e.preventDefault();
  const q = e.target.value.trim(); if (!q) return;
  try {
    const list = await GET('/items?q=' + encodeURIComponent(q));
    const Q = q.toLowerCase();
    const exact = list.filter(i => (i.barcode || '').toLowerCase() === Q || (i.part_no || '').toLowerCase() === Q);
    const pick = exact.length === 1 ? exact[0] : list.length === 1 ? list[0] : null;
    app.cache.cntHits = list;
    if (pick) cntPickItem(pick);
    else $('#cntpick').innerHTML = list.length ? `<p class="hint">Pick the part:</p><div class="list">${list.slice(0, 20).map(i => `<a href="#" data-act="cntpick" data-id="${i.id}" class="c-b"><b>${i.part_no ? `<span class="mono">${esc(i.part_no)}</span> · ` : ''}${esc([i.brand, i.description].filter(Boolean).join(' '))}</b></a>`).join('')}</div>`
      : `<div class="warn c-o">"${esc(q)}" isn't in inventory. Check the number, or ask a manager to add the part, then count it.</div>`;
  } catch (er) { oops(er); }
});
document.addEventListener('input', e => {
  if (e.target.id !== 'cntfind') return;
  const w = e.target.value.toLowerCase().split(/\s+/).filter(Boolean);
  document.querySelectorAll('.cnttbl tbody tr[data-find]').forEach(r => { r.hidden = !w.every(x => r.dataset.find.includes(x)); });
});
Object.assign(FORM, {
  countstart: async f => { try { await POST('/inv-counts', f); toast('Count started'); refresh(); } catch (e) { oops(e); } },
  cntsave: async (f, form) => {
    try {
      app.cache.count = await POST(`/inv-counts/${app.cache.count.id}/count`, { item_id: form.dataset.id, qty: f.qty, mode: f.mode });
      toast('Counted'); await refresh(); const q = $('#cntq'); if (q) { q.value = ''; q.focus(); }
    } catch (e) { oops(e); }
  }
});
Object.assign(ACT, {
  cntpick: d => cntPickItem(app.cache.cntHits.find(i => i.id === Number(d.id))),
  cntagain: d => { const l = app.cache.count.lines.find(x => x.item_id === Number(d.id)); cntPickItem({ id: l.item_id, part_no: l.part_no, brand: l.brand, description: l.description }, 'set'); $('#cntpick').scrollIntoView({ block: 'center' }); },
  cntdel: async d => { if (!confirm('Take this item off the count?')) return; try { await api('DELETE', `/inv-counts/${app.cache.count.id}/lines/${d.id}`); refresh(); } catch (e) { oops(e); } },
  cntuncounted: async () => { const list = await GET(`/inv-counts/${app.cache.count.id}/uncounted`); app.cache.cntUnc = list;
    $('#cntunc').innerHTML = `<div class="scroll" style="max-height:320px"><table class="wtbl"><thead><tr><th>Item</th><th class="n">System says</th></tr></thead><tbody>${list.map(i => `<tr><td>${i.part_no ? `<span class="mono">${esc(i.part_no)}</span> ` : ''}${esc([i.brand, i.description].filter(Boolean).join(' '))}</td><td class="n">${i.on_hand}</td></tr>`).join('') || '<tr><td colspan="2">Every item has been counted.</td></tr>'}</tbody></table></div>`; },
  cntpost: async () => {
    const zero = $('#cntzero').checked, ct = app.cache.count;
    if (!confirm(`Post "${ct.name}"? ${ct.lines.length} counted items get their counted numbers${zero ? `, and ${ct.uncounted.n} items nobody counted go to 0` : ''}. This can't be undone.`)) return;
    try { const r = await POST(`/inv-counts/${ct.id}/post`, { zero_uncounted: zero }); toast('Count posted'); app.cache.countView = r; refresh(); } catch (e) { oops(e); }
  },
  cntcancel: async () => { if (!confirm('Cancel this count? What was counted is thrown away, and no numbers change.')) return; try { await POST(`/inv-counts/${app.cache.count.id}/cancel`, {}); refresh(); } catch (e) { oops(e); } },
  cntprint: () => printDoc(cntReport(app.cache.count)),
  cntcsv: () => { const ct = app.cache.count; csvSave([['Part #', 'Brand', 'Description', 'Counted', 'System says', 'Difference', 'Cost each', 'Difference at cost', 'Counted by'],
    ...ct.lines.map(l => { const df = Math.round((l.will_be - l.on_hand) * 100) / 100; return [l.part_no, l.brand, l.description, l.counted, l.on_hand, df, l.cost, Math.round(df * l.cost * 100) / 100, l.counted_by_name]; })], ct.name.replace(/[^\w]+/g, '_') + '.csv'); },
  countview: async d => { const ct = await GET('/inv-counts/' + d.id); $('#countreport').innerHTML = `<div class="panel" style="margin-top:16px">${cntReport(ct)}<button data-act="cntprint2">Print</button></div>`; app.cache.countViewed = ct; },
  cntprint2: () => printDoc(cntReport(app.cache.countViewed))
});
// The count's differences, for printing (and to look back at a posted count)
function cntReport(ct) {
  const rows = ct.lines.map(l => ({ ...l, df: ct.status === 'posted' ? null : Math.round((l.will_be - l.on_hand) * 100) / 100 }));
  return `<h2>${esc(ct.name)}</h2><p>Brenham Repair Center · ${ct.status === 'posted' ? `posted ${fmtDate(ct.posted_at)} by ${esc(ct.posted_by_name || '')}` : 'not posted yet'} · ${rows.length} items counted</p>
    <table class="wtbl"><thead><tr><th>Part #</th><th>Item</th><th class="n">Counted</th>${ct.status === 'posted' ? '' : '<th class="n">System says</th><th class="n">Difference</th><th class="n">At cost</th>'}</tr></thead><tbody>
    ${rows.filter(r => ct.status === 'posted' || r.df).map(r => `<tr><td>${esc(r.part_no || '')}</td><td>${esc([r.brand, r.description].filter(Boolean).join(' '))}</td><td class="n">${r.counted}</td>${ct.status === 'posted' ? '' : `<td class="n">${r.on_hand}</td><td class="n">${r.df > 0 ? '+' : ''}${r.df}</td><td class="n">${money(r.df * r.cost)}</td>`}</tr>`).join('') || '<tr><td colspan="6">Every counted item matches.</td></tr>'}</tbody></table>
    ${ct.status === 'posted' ? '<p class="hint">What changed is under ± Adjustments (why: Physical count).</p>' : '<p>Only items that are off are listed.</p>'}`;
}

// Part labels (2.25 x 1.25 in): tap 🏷 Label on items, set how many, then print them all at once
function labelQueue() {
  const q = app.cache.labelQ || [];
  if (!q.length) return '<p class="hint" style="margin:0 0 8px">To print part labels (2¼ × 1¼ in, with barcode, brand, part number and description), tap <b>🏷 Label</b> on each item.</p>';
  const n = q.reduce((t, x) => t + x.qty, 0);
  return `<div class="panel labelpanel" style="margin-bottom:12px"><h3 style="margin-top:0">🏷 Labels to print</h3>
    ${q.map((x, i) => `<div class="colrow"><span style="flex:1">${esc(x.name)}</span><label style="max-width:120px">How many<input type="number" min="1" max="500" value="${x.qty}" class="labelqty" data-i="${i}"></label><button class="sm" data-act="labeldel" data-i="${i}">Remove</button></div>`).join('')}
    <div class="acts" style="justify-content:flex-start"><button class="pri" data-act="labelprint">Print ${n} label${n === 1 ? '' : 's'}</button><button data-act="labelclear">Clear the list</button></div>
    <p class="hint" style="margin-bottom:0">Print on the label printer with the paper size set to 2.25 × 1.25 in, scale 100% (actual size).</p></div>`;
}
document.addEventListener('change', e => { if (e.target.classList.contains('labelqty')) { const x = app.cache.labelQ[Number(e.target.dataset.i)]; if (x) x.qty = Math.max(1, Math.min(500, Number(e.target.value) || 1)); $('#labelq').innerHTML = labelQueue(); } });
Object.assign(ACT, {
  labeladd: d => { const q = app.cache.labelQ = app.cache.labelQ || []; const x = q.find(y => y.id === Number(d.id)); if (x) x.qty++; else q.push({ id: Number(d.id), name: d.n, qty: Number(d.qty) || 1 }); $('#labelq').innerHTML = labelQueue(); toast('Added to the labels to print'); },
  labeldel: d => { app.cache.labelQ.splice(Number(d.i), 1); $('#labelq').innerHTML = labelQueue(); },
  labelclear: () => { app.cache.labelQ = []; $('#labelq').innerHTML = labelQueue(); },
  labelprint: () => { const q = app.cache.labelQ || []; if (q.length) printPdf('/api/labels.pdf?items=' + q.map(x => `${x.id}x${x.qty}`).join(',')); }
});
const invRows = list => list.map(i => {
  const low = i.reorder_at > 0 && i.on_hand <= i.reorder_at;
  return `<a href="#" data-act="${isMgr() ? 'itemedit' : 'noop'}" data-id="${i.id}" class="${low ? 'c-r' : i.category === 'equipment' ? 'c-g' : 'c-b'}"><b>${i.part_no ? `<span class="mono">${esc(i.part_no)}</span> · ` : ''}${esc([i.brand, i.description].filter(Boolean).join(' '))}</b>
    <span>${low ? '<b>reorder</b>' : ''}${low && !i.taxable ? ' · ' : ''}${i.taxable ? '' : 'no tax'}</span>${supersedeHtml(i, app.cache.invQ || '')}
    <span class="itembtns"><button class="sm onhandbtn pricebtn" data-act="priceopen" data-id="${i.id}" title="${isMgr() ? 'Tap to change the price' : 'Price'}"><b>${money(i.list_price)}</b> price</button><button class="sm onhandbtn" data-act="adjopen" data-id="${i.id}" title="Tap to adjust the count"><b>${Number(i.on_hand)}</b> on hand</button><button class="sm" data-act="adjopen" data-id="${i.id}">± Adjust count</button>
    <button class="sm labeladd" data-act="labeladd" data-id="${i.id}" data-n="${esc([i.part_no, i.brand, i.description].filter(Boolean).join(' · '))}" data-qty="${Math.max(1, Math.round(Number(i.on_hand)) || 1)}">🏷 Label</button></span></a>`;
}).join('') || '<p class="empty">No items found.</p>';

function itemForm(i) {
  const v = i || { category: 'part', taxable: true, active: true, list_price: 0, cost: 0, on_hand: 0, reorder_at: 0 };
  return `<form class="form" data-form="item" data-id="${i ? i.id : ''}" style="margin:0 0 16px;max-width:none"><fieldset><legend>${i ? 'Edit item' : 'Add an item'}</legend>
    <div class="row"><label>Kind<select name="category">${Object.entries(ITEM_KIND).map(([k, t]) => `<option value="${k}" ${v.category === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Brand<input name="brand" list="brands3" value="${esc(v.brand)}"></label><label>Part number<input name="part_no" value="${esc(v.part_no)}" autocapitalize="characters"></label></div>
    <div class="row"><label>Description<input name="description" required value="${esc(v.description)}"></label><label>Barcode (scan into this box)<input name="barcode" value="${esc(v.barcode)}"></label></div>
    <label>Old part numbers this replaces (one per line)<textarea name="old_part_nos" rows="2" autocapitalize="characters" placeholder="When the maker changes the number, type the old one here. Searching the old number finds this part.">${esc(v.old_part_nos || '')}</textarea></label>
    ${i ? '<p class="hint" style="margin-top:-4px">Change the part number above and the old one is kept here for you.</p>' : ''}
    <div class="row"><label>List price ($)<input name="list_price" inputmode="decimal" value="${v.list_price}"></label><label>Our cost ($)<input name="cost" inputmode="decimal" value="${v.cost}"></label>
      <label>On hand<input name="on_hand" inputmode="decimal" value="${v.on_hand}"></label><label>Reorder when down to<input name="reorder_at" inputmode="decimal" value="${v.reorder_at}"></label></div>
    <label style="max-width:420px">We order it from<select name="supplier_id"><option value="">Not set</option>${(app.cache.sup?.suppliers || []).filter(x => x.active || x.id === v.supplier_id).map(x => `<option value="${x.id}" ${x.id === v.supplier_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    <label class="chk"><input type="checkbox" name="taxable" ${v.taxable ? 'checked' : ''}> Taxable</label>
    ${i ? `<label class="chk"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> Still selling it</label>` : ''}
    <datalist id="brands3">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
    <p class="err" id="err"></p><div class="acts"><button type="button" data-act="itemcancel">Cancel</button><button class="pri">Save item</button></div></fieldset></form>`;
}

// ---------- Customer page: purchases and what they owe ----------

async function customerSalesPanel(c) {
  if (!isCounter()) return;
  const box = $('#custsales');
  if (!box) return;
  try {
    const [sales, owed, prices] = await Promise.all([GET('/sales?which=customer&customer_id=' + c.id), GET('/receivables?customer_id=' + c.id), GET(`/customers/${c.id}/prices`)]);
    if (!document.contains(box)) return;
    const acct = owed.filter(p => p.method === 'account');
    box.innerHTML = `${acct.length ? `<div class="warn c-o"><b>Owes ${money(acct.reduce((t, p) => t + p.amount, 0))} on account</b> (${acct.length} charge${acct.length === 1 ? '' : 's'}). <a href="#/owed">See charges</a></div>` : ''}
      <div class="panel" style="margin-top:16px"><h3>Purchases, estimates and sales orders</h3>${sales.length ? `<div class="list">${sales.map(saleRow).join('')}</div>` : '<p class="empty">No sales yet.</p>'}
      <div class="acts" style="justify-content:flex-start"><a class="btnlink" href="#/bought/${c.id}">Sales report: what they bought</a><button data-act="newsale" data-cust="${c.id}">+ New sale for ${esc(c.name)}</button>
        <button class="c-y" data-act="newsale" data-kind="estimate" data-cust="${c.id}">+ Estimate</button><button class="c-b" data-act="newsale" data-kind="order" data-cust="${c.id}">+ Sales order</button></div></div>
      <div class="panel" style="margin-top:16px"><h3>★ Saved prices for ${esc(c.name)}</h3>
        ${prices.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>Item</th><th class="n">List</th><th class="n">Their price</th><th>Saved</th><th></th></tr></thead><tbody>
          ${prices.map(p => `<tr><td>${p.part_no ? `<span class="mono">${esc(p.part_no)}</span> ` : ''}${esc([p.brand, p.description].filter(Boolean).join(' '))}</td><td class="n">${money(p.list_price)}</td><td class="n"><b>${money(p.price)}</b></td>
            <td><small>${esc(p.saved_by_name || '')} · ${fmtDate(p.saved_at)}</small></td><td><button class="sm" data-act="custpricedel" data-item="${p.item_id}">Remove</button></td></tr>`).join('')}</tbody></table></div>`
          : '<p class="empty">None yet. On a sale, tap ★ Save price under a line to keep that price for this customer.</p>'}</div>`;
  } catch (e) { oops(e); }
}

// ---------- Taps, forms, typing ----------

const saveSale = async (fn, keepPay) => {
  try { const s = await fn(); renderSale(s, keepPay); return s; } catch (e) { oops(e); }
};

Object.assign(ACT, {
  noop: () => {},
  newsale: async d => {
    if (d.kind && !d.cust) { app.cache.pickKind = d.kind; location.hash = '#/sales/pick'; return; }
    try { const s = await POST('/sales', { customer_id: d.cust ? Number(d.cust) : null, kind: d.kind }); location.hash = '#/sale/' + s.id; } catch (e) { oops(e); }
  },
  quoteconvert: async () => {
    const s = app.cache.sale;
    if (!confirm(`Make ${DOCK[s.kind][0].toLowerCase()} ${saleNo(s)} into an invoice now?`)) return;
    try { const n = await POST(`/sales/${s.id}/convert`); toast(`Invoice S-${n.number} ready to pay`); location.hash = '#/sale/' + n.id; } catch (e) { oops(e); }
  },
  quoterenew: () => saveSale(() => POST(`/sales/${app.cache.sale.id}/renew`)),
  pricesave: async d => { const s = await saveSale(() => POST(`/sale-lines/${d.id}/save-price`, {})); if (s) toast(`Saved: ${s.customer_name} gets this price every time`); },
  priceclear: async d => { const s = await saveSale(() => POST(`/sale-lines/${d.id}/save-price`, { clear: true })); if (s) toast('Saved price removed: list price next time'); },
  custpricedel: async d => { try { await api('DELETE', `/customers/${app.cache.cust.id}/prices/${d.item}`); toast('Back to list price'); refresh(); } catch (e) { oops(e); } },
  combineall: (d, el) => { document.querySelectorAll('.combinewo').forEach(x => { x.checked = el.checked; }); },
  combinego: async () => {
    const ids = [...document.querySelectorAll('.combinewo:checked')].map(x => Number(x.value));
    if (!ids.length) return toast('Tick the repairs going home today.');
    try {
      const s = ids.length === 1 ? await POST(`/work-orders/${ids[0]}/checkout`) : await POST('/work-orders/checkout-many', { ids });
      location.hash = '#/sale/' + s.id;
    } catch (e) { oops(e); }
  },
  checkout: async () => {
    const w = app.cache.wo;
    try { const s = await POST(`/work-orders/${w.id}/checkout`); location.hash = '#/sale/' + s.id; } catch (e) { oops(e); }
  },
  salecust: d => saveSale(() => PATCH('/sales/' + app.cache.sale.id, { customer_id: d.id ? Number(d.id) : null, tax_mode: 'tax' })),
  taxmode: d => {
    const s = app.cache.sale;
    if (d.m === 'exempt') {
      $('#exemptform').innerHTML = `<form data-form="exempt" style="margin-top:10px"><label>Why no tax? (resale certificate, church, school…)<input name="exempt_note" required value="${esc(s.exempt_note)}"></label>
        <p class="hint">Keep the exemption certificate on file.</p><button class="pri">Use this exemption</button></form>`;
      return $('#exemptform input').focus();
    }
    if (d.m === 'ag' && s.ag_status === 'expired') {
      $('#exemptform').innerHTML = `<div class="warn c-r"><b>This customer's Ag/Timber card expired ${fmtDate(s.customer_ag_expires)}.</b>
        <div class="acts" style="justify-content:flex-start;margin-top:6px"><button class="sm" data-act="taxmode" data-m="tax">Charge tax</button><button class="sm" data-act="agexpiredok">Use the card anyway (no tax)</button></div></div>`;
      return;
    }
    saveSale(() => PATCH('/sales/' + s.id, { tax_mode: d.m }));
  },
  agexpiredok: () => saveSale(() => PATCH('/sales/' + app.cache.sale.id, { tax_mode: 'ag', ag_expired_ok: true })),
  additem: d => saveSale(() => POST(`/sales/${app.cache.sale.id}/lines`, { item_id: Number(d.id) })).then(() => $('#itemq')?.focus()),
  'saleline-del': d => saveSale(() => api('DELETE', '/sale-lines/' + d.id)),
  cashquick: async d => payNow({ method: 'cash', amount: d.v }),
  paywith: d => {
    renderSale(app.cache.sale, d.m);
    const f = $('#payform input:not([type=hidden])');
    if (f) { f.focus(); f.select(); }
    $('#payform')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  },
  paydel: async d => { if (confirm('Remove this payment?')) await saveSale(() => api('DELETE', '/payments/' + d.id)); },
  salefinish: async () => { const s = await saveSale(() => POST(`/sales/${app.cache.sale.id}/finish`)); if (s && s.status === 'paid') saleDone(s); },
  salenotesave: async () => { const s = await saveSale(() => PUT(`/sales/${app.cache.sale.id}/notes`, { notes: $('#salenotes').value })); if (s) toast('Notes saved'); },
  salevoid: async () => {
    const reason = prompt('Why is this sale being voided?');
    if (!reason) return;
    await saveSale(() => POST(`/sales/${app.cache.sale.id}/void`, { reason }));
  },
  printreceipt: () => printDoc(receiptHtml(app.cache.sale)),
  sendreceipt: () => { const s = app.cache.sale; sendPdf(`/api/sales/${s.id}/receipt.pdf`, `Brenham-Repair-receipt-S-${s.number}.pdf`, { name: s.customer_name, phone: s.customer_phone, email: s.customer_email, pref: s.contact_pref }); },
  signstart: () => signaturePad(),
  signclear: () => { const cv = $('#sigc'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); cv.dataset.inked = ''; },
  signcancel: () => renderSale(app.cache.sale),
  signsave: async () => {
    const cv = $('#sigc');
    if (!cv.dataset.inked) return toast('Sign in the box first.');
    const name = $('#signame').value.trim();
    if (!name) return toast('Type the name of the person signing.');
    const s = await saveSale(() => PUT(`/sales/${app.cache.sale.id}/signature`, { name, data: cv.toDataURL('image/png').split(',')[1] }));
    if (s) toast('Signature saved');
  },
  printday: () => printDoc(dayPrint(app.cache.day)),
  stmtone: d => {
    const st = app.cache.stmts, x = st.statements.find(y => y.customer_id === Number(d.id));
    const nm = x.customer.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
    sendPdf(`/api/statements/${x.customer_id}/statement.pdf?month=${st.month}`, `Statement-${nm}-${st.month}.pdf`, { name: x.customer.name, phone: x.customer.phone, email: x.customer.email, pref: x.customer.contact_pref });
  },
  stmtview: d => printPdf(`/api/statements/${d.id}/statement.pdf?month=${app.cache.stmts.month}`),
  stmtall: () => printPdf(`/api/statements/all.pdf?month=${app.cache.stmts.month}`),
  recount: () => { $('#recount').innerHTML = closeForm(app.cache.day, app.cache.day.money.cash + app.cache.day.money.paid_off_cash, app.cache.day.money.check + app.cache.day.money.paid_off_check); },
  owedpay: d => {
    const p = app.cache.owed.find(x => x.id === Number(d.id));
    $('#owedform').innerHTML = owedForm(p);
    $('#owedform').scrollIntoView({ behavior: 'smooth' });
  },
  owedcancel: () => { $('#owedform').innerHTML = ''; },
  itemedit: async d => {
    let it = null;
    try { if (d.id) it = await GET('/items/' + d.id); if (!app.cache.sup) app.cache.sup = await GET('/suppliers'); } catch (e) { return oops(e); }
    $('#itemform').innerHTML = itemForm(it);
    $('#itemform').scrollIntoView({ behavior: 'smooth' });
    $('#itemform input[name=description]')?.focus();
  },
  itemcancel: () => { $('#itemform').innerHTML = ''; }
});

// Record a payment straight from the payment screen (cash buttons, check)
async function payNow(body, errEl) {
  const s = app.cache.sale;
  document.querySelectorAll('.paypad button').forEach(b => { b.disabled = true; });
  try {
    const out = await POST(`/sales/${s.id}/payments`, body);
    renderSale(out);
    if (out.change > 0) showChange(out.change, Number(body.amount) || 0, out.status === 'paid' ? out : null);
    else if (out.status === 'paid') saleDone(out);
    else toast(`${PAY[body.method][0]} recorded`);
  } catch (e) { document.querySelectorAll('.paypad button').forEach(b => { b.disabled = false; }); if (errEl) errEl.textContent = e.message; else oops(e); }
}
Object.assign(FORM, {
  paycheck: (f, form) => payNow({ method: 'check', amount: f.amount, check_no: f.check_no }, form.querySelector('#checkerr')),
  salefind: async f => {
    const out = $('#salefound');
    const q = (f.q || '').trim().replace(/^s-/i, '');
    if (!q) { out.innerHTML = ''; return; }
    try { const list = await GET('/sales?which=search&q=' + encodeURIComponent(q)); out.innerHTML = list.map(saleRow).join('') || `<p class="empty">No sale found for "${esc(q)}".</p>`; } catch (e) { oops(e); }
  },
  sheetline: (f, form) => sheetLineAdd(f, form),
  saleline: (f, form) => saveSale(() => Number(f.item_id) ? addStockLine(app.cache.sale.id, Number(f.item_id), Number(f.qty) || 1, partAutoPrice(form) ? '' : f.price) : POST(`/sales/${app.cache.sale.id}/lines`, { ...f, taxable: !!f.taxable })).then(s => { if (s) form.reset?.(); }),
  exempt: f => saveSale(() => PATCH('/sales/' + app.cache.sale.id, { tax_mode: 'exempt', exempt_note: f.exempt_note })),
  pay: async (f, form) => {
    const m = form.dataset.m;
    const s = app.cache.sale;
    if (m === 'finance') f.lender = f.lender || f.lender_other;
    const btn = form.querySelector('button.pri'); btn.disabled = true;
    try {
      const out = await POST(`/sales/${s.id}/payments`, { ...f, method: m });
      renderSale(out);
      if (out.change > 0) {
        showChange(out.change, Number(f.amount) || 0, out.status === 'paid' ? out : null);
      } else if (out.status === 'paid') saleDone(out);
      else toast(`${PAY[m][0]} recorded`);
    } catch (e) { $('#payerr').textContent = e.message; btn.disabled = false; }
  },
  dayclose: async f => {
    const d = app.cache.day;
    try { await POST(`/day/${d.date}/close`, f); toast('Day closed'); refresh(); } catch (e) { $('#err').textContent = e.message; }
  },
  deposit: async f => {
    const ids = Object.keys(f).filter(k => k.startsWith('bag_') && f[k]).map(k => Number(k.slice(4)));
    if (!ids.length) { $('#err').textContent = 'Tick the days going to the bank.'; return; }
    try { const d = await POST('/deposits', { close_ids: ids, deposited_on: f.deposited_on, notes: f.notes }); toast(`Deposit saved: ${money(d.cash + d.checks)}`); refresh(); } catch (e) { $('#err').textContent = e.message; }
  },
  owedpaid: async (f, form) => {
    try { await POST(`/payments/${form.dataset.id}/received`, f); toast('Marked paid'); refresh(); } catch (e) { $('#err').textContent = e.message; }
  },
  item: async (f, form) => {
    const id = form.dataset.id;
    const body = { ...f, taxable: !!f.taxable };
    if (id) body.active = !!f.active;
    try { await (id ? PATCH('/items/' + id, body) : POST('/items', body)); toast('Item saved'); refresh(); } catch (e) { $('#err').textContent = e.message; }
  }
});

let itemT;
document.addEventListener('input', e => {
  const t = e.target.dataset.actInput;
  if (t === 'salecustsearch') customerSearch(e.target, '#scresults', c => `<button class="sm pri" data-act="salecust" data-id="${c.id}">Pick</button>`);
  if (t === 'cardfee') {
    const f = e.target.form;
    if (f && $('#cardrun')) $('#cardrun').innerHTML = cardRunHtml(cardFeeCalc(app.cache.sale, Number(f.amount.value) || 0, !!(f.debit && f.debit.checked)));
  }
  if (t === 'itemfind') {
    clearTimeout(itemT);
    const qv = e.target.value.trim();
    itemT = setTimeout(async () => {
      const out = $('#itemresults');
      if (!out) return;
      if (qv.length < 2) { out.innerHTML = ''; return; }
      try {
        const list = await GET('/items?q=' + encodeURIComponent(qv));
        if ($('#itemq')?.value.trim() !== qv) return;
        app.cache.itemHits = list;
        out.innerHTML = list.length ? list.slice(0, 10).map(i => `<div><p><b>${esc([i.brand, i.description].filter(Boolean).join(' '))}</b><small>${i.part_no ? esc(i.part_no) + ' · ' : ''}${money(i.list_price)} · ${i.on_hand} on hand</small>${supersedeHtml(i, qv)}</p>
          <button class="sm pri" data-act="additem" data-id="${i.id}">Add</button></div>`).join('')
          : '<p class="empty">Not in the list. Use <b>Add something not in the list</b> below.</p>';
      } catch (er) { oops(er); }
    }, 200);
  }
  if (t === 'invfind') {
    clearTimeout(itemT);
    const qv = e.target.value.trim();
    itemT = setTimeout(async () => { try { const l = await GET('/items' + (qv ? '?q=' + encodeURIComponent(qv) : '')); app.cache.items = l; app.cache.invQ = qv; $('#invlist').innerHTML = invRows(l); } catch (er) { oops(er); } }, 250);
  }
});

// Barcode scanners type the code and press Enter: add the exact match right away
document.addEventListener('keydown', async e => {
  if (e.key !== 'Enter' || e.target.id !== 'itemq') return;
  e.preventDefault();
  const qv = e.target.value.trim();
  if (!qv) return;
  clearTimeout(itemT);
  try {
    const list = await GET('/items?q=' + encodeURIComponent(qv));
    const exact = list.filter(i => i.barcode === qv || i.part_no.toLowerCase() === qv.toLowerCase());
    const pick = exact.length === 1 ? exact[0] : list.length === 1 ? list[0] : null;
    if (pick) { await ACT.additem({ id: pick.id }); toast('Added ' + pick.description); }
    else toast(list.length ? 'More than one match. Tap the right one.' : 'Not found');
  } catch (er) { oops(er); }
});

document.addEventListener('change', e => {
  const t = e.target.dataset.actChange;
  const id = e.target.dataset.id;
  if (t === 'cardfee') {
    const f = e.target.form;
    $('#cardrun').innerHTML = cardRunHtml(cardFeeCalc(app.cache.sale, Number(f.amount.value) || 0, f.debit.checked));
  }
  if (t === 'lineqty') saveSale(() => PATCH('/sale-lines/' + id, { qty: e.target.value }));
  if (t === 'lineprice') saveSale(() => PATCH('/sale-lines/' + id, { price: e.target.value }));
  if (t === 'lineserial') saveSale(() => PATCH('/sale-lines/' + id, { serial: e.target.value }));
  if (t === 'daypick' && e.target.value) location.hash = '#/day/' + e.target.value;
  if (t === 'stmtmonth' && e.target.value) location.hash = '#/statements/' + e.target.value;
});
// Cash change: big, in the middle of the screen, until the counter taps Done
function showChange(change, handed, then) {
  app.cache.afterChange = then || null;
  document.querySelector('.changepop')?.remove();
  const el = document.createElement('div');
  el.className = 'alertpop changepop';
  el.innerHTML = `<div class="changebox" role="alertdialog" aria-modal="true" aria-labelledby="chgh">
    <p id="chgh" class="chglabel">Give back change</p>
    <p class="chgamt">${money(change)}</p>
    ${handed ? `<p class="chgsub">They handed you <b>${money(handed)}</b></p>` : ''}
    <button class="pri chgdone" data-act="changedone">Done, change given</button></div>`;
  document.body.append(el);
  el.querySelector('.chgdone').focus();
}
ACT.changedone = () => { document.querySelector('.changepop')?.remove(); const s = app.cache.afterChange; app.cache.afterChange = null; if (s) saleDone(s); };

// When a sale is finished: ask for the signature of the person picking up, every time, then print the receipt
function saleDone(s) {
  document.querySelector('.donepop')?.remove();
  const el = document.createElement('div');
  el.className = 'alertpop donepop';
  el.innerHTML = `<div class="choicebox" role="dialog" aria-modal="true" aria-labelledby="doneh">
    <h2 id="doneh" style="margin-top:0">Paid in full · sign for pickup</h2>
    <p class="hint" style="margin-top:-4px">Hand the iPad to the person picking up. They sign with a finger in the box. The ${s.payments.some(p => p.method === 'account') ? 'invoice' : 'receipt'} prints when you tap the green button.</p>
    <canvas id="donesig" width="700" height="220" class="sigcanvas" aria-label="Sign here"></canvas>
    <label>Name of the person picking up<input id="donename" value="${esc(s.signed_name || s.customer_name || '')}" autocomplete="off"></label>
    <div class="acts" style="justify-content:flex-start">
      <button class="pri" data-act="donesave" style="min-height:58px;font-size:18px">Save signature and print</button>
      <button data-act="doneclear">Clear</button>
      <button data-act="doneskip">No signature, just print</button>
      <button data-act="doneclose">Close without printing</button></div></div>`;
  document.body.append(el);
  sigCanvas($('#donesig'));
}
const doneFinish = s => { document.querySelector('.donepop')?.remove(); renderSale(s); printDoc(receiptHtml(s)); };
Object.assign(ACT, {
  doneclear: () => { const cv = $('#donesig'); cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); cv.dataset.inked = ''; },
  doneclose: () => { document.querySelector('.donepop')?.remove(); toast('Paid in full'); },
  doneskip: () => doneFinish(app.cache.sale),
  donesave: async () => {
    const cv = $('#donesig');
    if (!cv.dataset.inked) return toast('Sign in the box first, or tap "No signature, just print".');
    const name = $('#donename').value.trim();
    if (!name) { toast('Type the name of the person picking up.'); $('#donename').focus(); return; }
    try {
      const s = await PUT(`/sales/${app.cache.sale.id}/signature`, { name, data: cv.toDataURL('image/png').split(',')[1] });
      app.cache.sale = s; toast('Signature saved'); doneFinish(s);
    } catch (e) { oops(e); }
  }
});
// Find a chain on a sale: "MS 271 18" -> chain; adds from inventory when it is there
async function saleChainFind(q) {
  const out = $('#chainres'); if (!out) return;
  const bar = (q.match(/(?:^|\s)(1[0-9]|2[0-9]|3[0-6])\s*(?:"|in\b|inch)?\s*$/i) || [])[1] || '';
  const text = bar ? q.replace(/(1[0-9]|2[0-9]|3[0-6])\s*(?:"|in\b|inch)?\s*$/i, '') : q;
  if (!q.trim()) { out.innerHTML = ''; return; }
  const byPart = chainByPart(q);
  if (byPart) {
    const r = byPart.r;
    out.innerHTML = `${byPart.old ? `<p class="supersede">Old # <s>${esc(byPart.old)}</s> → now <b>${esc(r.pn)}</b></p>` : ''}<div class="list"><div class="chainrow"><span><b class="mono">${esc(chainPart(r))}</b> · ${esc(r.chain)} · ${r.bar} in · <b>${r.dl}</b> drive links · ${esc(r.pitch)} pitch · <b>${esc(r.gauge)}</b> gauge</span>
      <button class="sm pri" data-act="salechainadd" data-pn="${esc(chainPart(r))}" data-desc="${esc(chainLabel(r))}">Add</button></div></div>`;
    return;
  }
  if (!bar) { out.innerHTML = '<p class="hint">Add the bar size at the end, like <b>MS 271 18</b>.</p>'; return; }
  const f = chainFind(text, bar);
  if (!f.rows.length) { out.innerHTML = `<p class="hint">No STIHL or ECHO chain on our list for that. Count the drive links on the old chain.</p>`; return; }
  out.innerHTML = `<p class="hint" style="margin:4px 0">${f.exact ? `For the <b>${esc(f.model)}</b> with a ${f.bar} in bar:` : `Chains for a ${f.bar} in bar${f.model ? ` (${esc(f.model)} not on our list: check pitch and gauge on the bar)` : ''}:`}</p>
    <div class="list">${f.rows.map(r => `<div class="chainrow"><span><b class="mono">${esc(chainPart(r))}</b> · ${esc(r.chain)} · <b>${r.dl}</b> drive links · ${esc(r.pitch)} pitch · <b>${esc(r.gauge)}</b> gauge${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</span>
      <button class="sm pri" data-act="salechainadd" data-pn="${esc(chainPart(r))}" data-desc="${esc(chainLabel(r))}">Add</button></div>`).join('')}</div>`;
}
document.addEventListener('input', e => { if (e.target.dataset.actInput === 'chainfind') saleChainFind(e.target.value); });
ACT.salechainadd = async d => {
  try {
    const it = await findItemByPart(d.pn);
    if (it) { await ACT.additem({ id: it.id }); toast('Added ' + it.description); return; }
    const price = prompt(`${d.desc}\n\nNot in inventory. Price each ($):`);
    if (price === null) return;
    if (!(Number(price) > 0)) return toast('Type the price, like 24.99');
    const s = await saveSale(() => POST(`/sales/${app.cache.sale.id}/lines`, { kind: 'part', part_no: d.pn, description: d.desc, qty: 1, price: Number(price), taxable: true }));
    if (s) toast('Chain added');
  } catch (e) { oops(e); }
};
document.addEventListener('input', e => { if (e.target.dataset.actInput === 'mpfind') { clearTimeout(mpT); const v = e.target.value; mpT = setTimeout(() => loadModelParts('#mpsale', v, 'sale'), 300); } });
ACT.mpaddsale = async d => {
  const r = (app.cache.mpRows || []).find(x => x.id === Number(d.id)); if (!r) return;
  try {
    if (r.item_id) { for (let i = 0; i < r.qty; i++) await ACT.additem({ id: r.item_id }); toast(`Added ${r.qty > 1 ? r.qty + ' × ' : ''}${r.description}`); return; }
    const price = prompt(`${r.part_no} ${r.description}\n\nNot in inventory. Price each ($):`);
    if (price === null) return;
    if (!(Number(price) > 0)) return toast('Type the price, like 24.99');
    const s = await saveSale(() => POST(`/sales/${app.cache.sale.id}/lines`, { kind: 'part', part_no: r.part_no, description: r.description, qty: r.qty, price: Number(price), taxable: true }));
    if (s) toast('Added');
  } catch (e) { oops(e); }
};

// Inventory → Parts by model: the shop's list of which blade, belt, filter or plug fits which machine
async function pageModelParts() {
  loading('#/sales');
  const rows = await GET('/model-parts');
  app.cache.mpAll = rows;
  const groups = {};
  for (const r of rows) (groups[`${r.brand} ${r.models}`] = groups[`${r.brand} ${r.models}`] || []).push(r);
  frame('#/sales', `${salesNav('#/inventory')}
    <div class="bar"><h2>Parts by model</h2>${isMgr() ? '<button class="pri" data-act="mpnew">+ Add a part for a model</button>' : ''}</div>
    <p class="hint">Which blade, belt, filter and plug fits each machine. It shows at check-in, on the repair, and on sales. Always check the model and serial: makers change parts by serial range.${isMgr() ? '' : ' Only a manager can change this list.'}</p>
    <div id="mpform"></div>
    ${Object.entries(groups).map(([g, list]) => `<div class="panel" style="margin-top:12px"><h3>${esc(g)}</h3><div class="list">${list.map(r => `<div class="chainrow"><span><b>${esc(MP_KIND[r.kind] || 'Part')}</b> · <b class="mono">${esc(r.part_no)}</b> · ${esc(r.description)}${r.deck ? ` · ${esc(r.deck)} in deck` : ''}${r.qty > 1 ? ` · ${r.qty} needed` : ''}${r.item_id ? ` · ${money(r.list_price)} · ${r.on_hand} on hand` : ' · <small>not in inventory</small>'}${r.old_part_nos ? `<br><small>Replaces old # ${esc(r.old_part_nos.split('\n').join(', '))}</small>` : ''}${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</span>
      ${isMgr() ? `<button class="sm" data-act="mpedit" data-id="${r.id}">Change</button>` : ''}</div>`).join('')}</div></div>`).join('') || '<p class="empty">Nothing on the list yet.</p>'}`);
}
function mpForm(r) {
  const v = r || { brand: '', models: '', deck: '', kind: 'blade', part_no: '', old_part_nos: '', description: '', qty: 1, note: '' };
  return `<form class="form panel" data-form="mpsave" data-id="${r ? r.id : ''}" style="max-width:none;margin-top:12px"><h3>${r ? 'Change part' : 'Add a part for a model'}</h3>
    <div class="row"><label>Brand<input name="brand" list="brands4" value="${esc(v.brand)}"></label><label>Models it fits (comma between)<input name="models" required value="${esc(v.models)}" placeholder="e.g. TimeCutter, SS4200, SS4235"></label><label>Deck size (in)<input name="deck" inputmode="numeric" value="${esc(v.deck)}" placeholder="Blank = any"></label></div>
    <div class="row"><label>Kind<select name="kind">${Object.entries(MP_KIND).map(([k, t]) => `<option value="${k}" ${v.kind === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label><label>Part number<input name="part_no" value="${esc(v.part_no)}" autocapitalize="characters"></label><label>How many per machine<input name="qty" inputmode="numeric" value="${v.qty}"></label></div>
    <label>Description<input name="description" value="${esc(v.description)}"></label>
    <label>Old part numbers it replaces (one per line)<textarea name="old_part_nos" rows="2" autocapitalize="characters">${esc(v.old_part_nos)}</textarea></label>
    <label>Note (serial ranges, what to check)<input name="note" value="${esc(v.note)}"></label>
    <datalist id="brands4">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
    <div class="acts">${r ? '<button type="button" data-act="mpdel">Remove</button>' : ''}<button type="button" data-act="mpcancel">Cancel</button><button class="pri">Save</button></div></form>`;
}
ACT.mpnew = () => { $('#mpform').innerHTML = mpForm(null); $('#mpform [name=brand]').focus(); };
ACT.mpedit = d => { const r = app.cache.mpAll.find(x => x.id === Number(d.id)); $('#mpform').innerHTML = mpForm(r); window.scrollTo(0, 0); };
ACT.mpcancel = () => { $('#mpform').innerHTML = ''; };
ACT.mpdel = async () => { const id = $('#mpform form').dataset.id; if (!confirm('Remove this part from the list?')) return; try { await api('DELETE', '/model-parts/' + id); toast('Removed'); refresh(); } catch (e) { oops(e); } };
FORM.mpsave = async (f, form) => { try { const id = form.dataset.id; if (id) await PATCH('/model-parts/' + id, f); else await POST('/model-parts', f); toast('Saved'); refresh(); } catch (e) { oops(e); } };

// ---------- Used equipment: what we have in it, and what it should sell for ----------
const USED_ST = { prep: ['Getting it ready', 'c-o'], for_sale: ['For sale', 'c-g'], sold: ['Sold', 'c-b'], scrapped: ['Scrapped / parts', 'c-k'] };
const USED_HOW = { 'trade-in': 'Trade-in', bought: 'Bought it', other: 'Other' };
const USED_KIND = { part: 'Part', labor: 'Labor (hours)', upgrade: 'Upgrade / add-on', other: 'Other cost' };
const usedName = u => [u.brand, u.model].filter(Boolean).join(' ');
const marginHtml = m => m == null ? '<span class="mut">no price yet</span>' : `<b style="color:${m >= 0 ? 'var(--cg)' : 'var(--cr)'}">${m >= 0 ? '' : '−'}${money(Math.abs(m))}</b>`;

async function pageUsedList(which) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const list = await GET('/used' + (which === 'sold' ? '?which=sold' : ''));
  frame('#/sales', `${salesNav('#/used')}
    <div class="bar"><h2>Used equipment</h2><a class="btnlink pri" href="#/used/new">+ Add a used machine</a></div>
    <div class="subnav"><a href="#/used" ${which !== 'sold' ? 'aria-current="page"' : ''}>In stock</a><a href="#/used/sold" ${which === 'sold' ? 'aria-current="page"' : ''}>Sold</a></div>
    <p class="hint">Trade-ins and used machines. Each shows what we paid, every part and hour of labor put into it, and what it should sell for.</p>
    <div class="list">${list.map(u => `<a href="#/used/${u.id}" class="${USED_ST[u.status][1]}"><b>U-${u.number} · ${esc(usedName(u))}${u.year ? ' · ' + esc(u.year) : ''}</b>
      <span>In it <b>${money(u.in_it)}</b> · ${u.status === 'sold' ? `sold ${money(u.sold_price)}` : u.asking_price != null ? `asking ${money(u.asking_price)}` : 'no asking price'} · ${u.status === 'sold' ? 'made' : 'would make'} ${marginHtml(u.margin)}</span>${pill(USED_ST[u.status])}</a>`).join('') || '<p class="empty">None yet.</p>'}</div>`);
}

const YNNA = { '': 'Not checked', yes: 'Yes', no: 'No', na: 'Not battery powered' };
function usedForm(u) {
  const v = u || { acquired_how: 'trade-in', status: 'prep', acquired_cost: '', acquired_on: today() };
  const o = (obj, cur) => Object.entries(obj).map(([k, t]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${Array.isArray(t) ? t[0] : t}</option>`).join('');
  return `<form class="form" data-form="usedsave" data-id="${u ? u.id : ''}" style="max-width:none">
    <div class="row"><label>Brand<input name="brand" list="brands5" value="${esc(v.brand || '')}"></label><label>Model<input name="model" required value="${esc(v.model || '')}" placeholder="e.g. TimeCutter SS5000 50 in"></label><label>Serial number<input name="serial" value="${esc(v.serial || '')}" autocapitalize="characters"></label></div>
    <div class="row"><label>Year<input name="year" inputmode="numeric" value="${esc(v.year || '')}"></label><label>Hours<input name="hours" inputmode="decimal" value="${esc(v.hours || '')}"></label><label>Deck (in)<input name="deck" inputmode="numeric" value="${esc(v.deck || '')}"></label></div>
    <div class="row"><label>How we got it<select name="acquired_how">${o(USED_HOW, v.acquired_how)}</select></label><label>Date we got it<input type="date" name="acquired_on" value="${esc(v.acquired_on || '')}"></label>
      <label>What we paid or gave in trade ($)<input name="acquired_cost" inputmode="decimal" value="${v.acquired_cost ?? ''}" required></label></div>
    <div class="row"><label>Asking price ($)<input name="asking_price" inputmode="decimal" value="${v.asking_price ?? ''}" placeholder="Set it once it's ready"></label>
      ${u && u.status !== 'sold' ? `<label>Where it is<select name="status">${o({ prep: USED_ST.prep, for_sale: USED_ST.for_sale, scrapped: USED_ST.scrapped }, v.status)}</select></label>` : ''}</div>
    <div class="row"><label>Battery included?<select name="battery">${o(YNNA, v.battery || '')}</select></label><label>Charger included?<select name="charger">${o(YNNA, v.charger || '')}</select></label>
      <label>Battery serial numbers<input name="battery_serials" value="${esc(v.battery_serials || '')}" autocapitalize="characters" placeholder="If it has batteries"></label></div>
    <label>Notes (condition, what it needs)<textarea name="notes" rows="2">${esc(v.notes || '')}</textarea></label>
    <datalist id="brands5">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
    <div class="acts" style="justify-content:flex-start"><button class="pri">${u ? 'Save' : 'Add used machine'}</button></div></form>`;
}
function pageUsedNew() {
  if (!isCounter()) { location.hash = '#/'; return; }
  frame('#/sales', `${salesNav('#/used')}<div class="panel"><h2 style="margin-top:0">Add a used machine</h2>${usedForm(null)}</div>`);
}

async function pageUsed(id) {
  loading('#/sales');
  const u = await GET('/used/' + id);
  app.cache.used = u;
  const sold = u.status === 'sold';
  const q = encodeURIComponent([u.brand, u.model].filter(Boolean).join(' '));
  const comps = u.comps.filter(c => c.sold_price != null);
  const avg = comps.length ? cents2(comps.reduce((t, c) => t + Number(c.sold_price), 0) / comps.length) : null;
  frame('#/sales', `${salesNav('#/used')}
    <div class="bar"><h2>U-${u.number} · ${esc(usedName(u))}${u.year ? ' · ' + esc(u.year) : ''}</h2>${pill(USED_ST[u.status])}</div>
    <p class="mut" style="margin-top:-6px">${USED_HOW[u.acquired_how]}${u.customer_name ? ' from ' + esc(u.customer_name) : ''}${u.acquired_on ? ' · ' + fmtDate(u.acquired_on) : ''}${u.serial ? ' · serial ' + esc(u.serial) : ''}${u.hours ? ' · ' + esc(u.hours) + ' hours' : ''}</p>
    <div class="usedsum">
      <div><small>We paid</small><b>${money(u.acquired_cost)}</b></div>
      <div><small>Parts and labor put in</small><b>${money(u.put_in)}</b><small>${Number(u.labor_hours) ? u.labor_hours + ' hours labor' : ''}</small></div>
      <div class="tot"><small>Total in it</small><b>${money(u.in_it)}</b></div>
      <div><small>${sold ? 'Sold for' : 'Asking'}</small><b>${sold ? money(u.sold_price) : u.asking_price != null ? money(u.asking_price) : '–'}</b></div>
      <div><small>${sold ? 'We made' : 'We would make'}</small>${marginHtml(u.margin)}</div></div>
    ${!sold && u.status !== 'scrapped' ? `<div class="acts" style="justify-content:flex-start;margin:10px 0"><button class="pri" data-act="usedsell" style="min-height:56px;font-size:18px">Sell it (ring it up)</button>${u.sale_id ? `<a class="btnlink" href="#/sale/${u.sale_id}">Open sale S-${u.sale_number}</a>` : ''}</div>` : u.sale_id ? `<p><a href="#/sale/${u.sale_id}">Sale S-${u.sale_number}</a></p>` : ''}
    <div class="grid2">
      <div>
        <div class="panel"><h3>Parts, labor and upgrades put into it</h3>
          ${u.costs.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>What</th><th class="n">Qty / hrs</th><th class="n">Cost each</th><th class="n">Total</th><th></th></tr></thead><tbody>
            ${u.costs.map(x => `<tr><td><b>${USED_KIND[x.kind]}</b> · ${esc(x.description)}${x.part_no ? ` <span class="mono">${esc(x.part_no)}</span>` : ''}<br><small class="mut">${esc(x.staff_name || '')} · ${fmtDate(x.created_at)}</small>${x.kind !== 'labor' && x.part_no ? `<br>${pill(Number(x.stock_out) ? ['Taken from stock', 'c-g'] : ['Stock not changed', 'c-y'])}` : ''}</td><td class="n">${x.qty}</td><td class="n">${money(x.cost)}</td><td class="n">${money(x.qty * x.cost)}</td>
              <td>${!sold ? `<button class="sm" data-act="usedcostdel" data-id="${x.id}" data-back="${Number(x.stock_out) || ''}">Remove</button>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">Nothing put into it yet.</p>'}
          ${!sold ? `<form data-form="usedcost" style="margin-top:10px">
            <div class="row"><label>Kind<select name="kind">${Object.entries(USED_KIND).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label><label>Part number<input name="part_no" data-partfind="cost" autocomplete="off" autocapitalize="characters" placeholder="Fills our cost from inventory"></label></div>${partBox()}
            <div class="row"><label>What was done or put on<input name="description" placeholder="e.g. New blades, rear tires, seat"></label><label>Qty or hours<input name="qty" inputmode="decimal" value="1"></label><label>Our cost each ($)<input name="cost" inputmode="decimal" placeholder="Blank = inventory cost or labor rate"></label></div>
            <button>Add</button></form>` : ''}
        </div>
        <div class="panel" style="margin-top:16px"><h3>Ownership</h3>
          <dl class="sum"><dt>Came from</dt><dd>${u.customer_id ? `<a href="#/customer/${u.customer_id}">${esc(u.customer_name)}</a>` : 'Not filled in'} · ${USED_HOW[u.acquired_how]}${u.acquired_on ? ' · ' + fmtDate(u.acquired_on) : ''} · we paid <b>${money(u.acquired_cost)}</b></dd>
            <dt>Sold to</dt><dd>${u.sold_to && u.sold_to.status === 'paid' ? `${u.sold_to.id ? `<a href="#/customer/${u.sold_to.id}">${esc(u.sold_to.name)}</a>` : 'Walk-in'} · <a href="#/sale/${u.sale_id}">S-${u.sold_to.number}</a> · ${fmtDate(u.sold_on || u.sold_to.paid_at)} · for <b>${money(u.sold_price)}</b>` : 'Not sold yet'}</dd>
            ${u.owners && u.owners.length ? `<dt>On customer files</dt><dd>${u.owners.map(o => `<a href="#/customer/${o.customer_id}">${esc(o.name)}</a>${o.purchased_on ? ' (' + fmtDate(o.purchased_on) + ')' : ''}`).join(' → ')}</dd>` : ''}
            <dt>Battery / charger</dt><dd>${esc(YNNA[u.battery || ''])} / ${esc(YNNA[u.charger || ''])}${u.battery_serials ? ' · serials ' + esc(u.battery_serials) : ''}</dd></dl></div>
        <div class="panel" style="margin-top:16px"><h3>Details</h3>${usedForm(u)}</div>
      </div>
      <div>
        <div class="panel"><h3>What should it sell for?</h3>
          ${comps.length ? `<p style="margin-top:0">We sold <b>${comps.length}</b> used ${esc(u.model)} before${avg != null ? `, for <b>${money(avg)}</b> on average` : ''}.</p>
            <div class="scroll"><table class="wtbl"><thead><tr><th>Unit</th><th>Year · hours</th><th class="n">Sold</th><th class="n">In it</th><th class="n">Made</th></tr></thead><tbody>
            ${comps.map(c => `<tr><td><a href="#/used/${c.id}">U-${c.number}</a><br><small class="mut">${fmtDate(c.sold_on)}</small></td><td>${esc(c.year || '–')} · ${esc(c.hours || '–')} h</td><td class="n">${money(c.sold_price)}</td><td class="n">${money(c.in_it)}</td><td class="n">${marginHtml(c.margin)}</td></tr>`).join('')}</tbody></table></div>`
            : `<p style="margin-top:0" class="mut">We haven't sold a used ${esc(u.model || 'one')} in this system yet.</p>`}
          ${u.old_sales && u.old_sales.length ? `<p><b>In Flyntlok history:</b> ${u.old_sales.slice(0, 6).map(o => `${money(o.line_total)} (${esc(o.description.slice(0, 40))}, ${o.doc_date ? fmtDate(o.doc_date) : 'no date'})`).join(' · ')}</p>` : ''}
          ${u.new_sales.length ? `<p><b>Sold new here:</b> ${u.new_sales.slice(0, 5).map(n => `${money(n.price)} (S-${n.number}, ${fmtDate(n.paid_at)})`).join(' · ')}</p>` : ''}
          <p><b>Check the going price online</b> (opens in a new tab):</p>
          <div class="acts" style="justify-content:flex-start">
            <a class="btnlink" target="_blank" rel="noopener" href="https://www.ebay.com/sch/i.html?_nkw=${q}&LH_Sold=1&LH_Complete=1">eBay: sold listings</a>
            <a class="btnlink" target="_blank" rel="noopener" href="https://www.facebook.com/marketplace/search/?query=${q}">Facebook Marketplace</a>
            <a class="btnlink" target="_blank" rel="noopener" href="https://www.google.com/search?q=${q}%20used%20price">Google</a></div>
          <p class="hint">Price it so it covers the <b>${money(u.in_it)}</b> we have in it.</p>
        </div>
      </div>
    </div>`);
}
const cents2 = n => Math.round(Number(n || 0) * 100) / 100;
FORM.usedsave = async (f, form) => {
  try {
    const id = form.dataset.id;
    if (id) { await PATCH('/used/' + id, f); toast('Saved'); refresh(); }
    else { const u = await POST('/used', f); toast(`Added U-${u.number}`); location.hash = '#/used/' + u.id; }
  } catch (e) { oops(e); }
};
FORM.usedcost = async f => { try { const x = await POST(`/used/${app.cache.used.id}/costs`, f); toast(Number(x.stock_out) ? `Added. ${x.stock_out} taken from stock` : x.kind !== 'labor' && x.part_no ? 'Added. Stock not changed: part number not matched' : 'Added'); refresh(); } catch (e) { oops(e); } };
ACT.usedcostdel = async d => { if (!confirm(d.back ? `Remove this? ${d.back} will go back into stock.` : 'Remove this cost?')) return; try { await api('DELETE', '/used-costs/' + d.id); refresh(); } catch (e) { oops(e); } };
ACT.usedsell = async () => { try { const s = await POST(`/used/${app.cache.used.id}/sell`, {}); location.hash = '#/sale/' + s.id; } catch (e) { oops(e); } };

// ---------- Reports: Unit sales analysis (manager and owner) ----------
const ymd = d => d.toLocaleDateString('en-CA');
function rptRange(k) {
  const n = new Date(), y = n.getFullYear(), m = n.getMonth();
  if (k === 'month') return [new Date(y, m, 1), new Date(y, m + 1, 0)];
  if (k === 'lastmonth') return [new Date(y, m - 1, 1), new Date(y, m, 0)];
  if (k === 'year') return [new Date(y, 0, 1), new Date(y, 11, 31)];
  if (k === 'lastyear') return [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)];
  return [new Date(y, m, 1), n];
}
async function pageReports() {
  if (!isMgr()) { location.hash = '#/'; return; }
  const st = app.cache.rpt = app.cache.rpt || { from: ymd(rptRange('year')[0]), to: ymd(new Date()), by: 'sold', cond: { new: true, used: true }, brands: {}, off: {} };
  loading('#/reports');
  let rows = [];
  try { rows = await GET(`/reports/unit-sales?from=${st.from}&to=${st.to}&by=${st.by}`); } catch (e) { oops(e); }
  st.rows = rows;
  // Every brand the shop sells always has a check box, plus any other brand sold in these dates
  const brands = [...new Set([...BRANDS, ...rows.map(r => r.brand || 'No brand')])];
  const count = b => rows.filter(r => (r.brand || 'No brand') === b).length;
  for (const b of brands) if (st.brands[b] === undefined) st.brands[b] = true;
  frame('#/reports', `<div class="bar"><h2>Reports</h2></div>
    <div class="rpt-controls noprint panel">
      <h3 style="margin-top:0">Unit sales analysis</h3>
      <div class="row"><label>From<input type="date" id="rfrom" value="${st.from}"></label><label>To<input type="date" id="rto" value="${st.to}"></label>
        <label>Dates are<select id="rby"><option value="sold" ${st.by === 'sold' ? 'selected' : ''}>Date sold</option><option value="received" ${st.by === 'received' ? 'selected' : ''}>Date received</option></select></label></div>
      <div class="acts" style="justify-content:flex-start">${[['month', 'This month'], ['lastmonth', 'Last month'], ['year', 'This year'], ['lastyear', 'Last year']].map(([k, t]) => `<button class="sm" data-act="rptpreset" data-k="${k}">${t}</button>`).join('')}<button class="pri" data-act="rptrun">Show</button></div>
      <p style="margin:12px 0 4px"><b>Which equipment:</b></p>
      <div class="rpt-checks">
        <label class="chk"><input type="checkbox" data-act="rptcond" data-k="new" ${st.cond.new ? 'checked' : ''}> New</label>
        <label class="chk"><input type="checkbox" data-act="rptcond" data-k="used" ${st.cond.used ? 'checked' : ''}> Used</label>
        <span class="sep"></span>
        ${brands.map(b => `<label class="chk ${count(b) ? '' : 'none'}"><input type="checkbox" data-act="rptbrand" data-b="${esc(b)}" ${st.brands[b] ? 'checked' : ''}> ${esc(b)} <small>(${count(b)})</small></label>`).join('')}
      </div>
      <p class="hint">Uncheck a machine in the list to leave it out of the totals, the printout and the download.</p>
      <div class="acts" style="justify-content:flex-start"><button data-act="rptall">Check all machines</button><button data-act="rptnone">Uncheck all</button>
        <button class="pri" data-act="rptprint">Print or save as PDF</button><button data-act="rptcsv">Download for Excel</button></div>
    </div>
    <div id="rptbody"></div>`);
  rptDraw();
}
function rptVisible() {
  const st = app.cache.rpt;
  return st.rows.filter(r => st.cond[r.condition === 'used' ? 'used' : 'new'] && st.brands[r.brand || 'No brand']);
}
const gpr = (net, cost) => (net == null || cost == null ? null : Number(net) === 0 ? (Number(cost) ? -100 : 0) : (Number(net) - Number(cost)) / Number(net) * 100);
const pct = v => (v == null ? '–' : v.toFixed(2) + '%');
function rptDraw() {
  const st = app.cache.rpt, list = rptVisible();
  const on = r => !st.off[r.id];
  const priced = r => r.cost != null && r.sold_price != null;
  const sum = (l, k) => l.filter(r => on(r) && priced(r)).reduce((t, r) => t + Number(r[k]), 0);
  const totRow = (label, l, cls) => { const n = l.filter(on), any = n.some(priced), net = sum(l, 'sold_price'), cost = sum(l, 'cost');
    return `<tr class="${cls}"><td class="noprint"></td><td colspan="8" class="n"><b>${esc(label)}</b> (${n.length} unit${n.length === 1 ? '' : 's'}) Total</td><td class="n"><b>${any ? money(net) : '–'}</b></td><td class="n"><b>${any ? money(cost) : '–'}</b></td><td class="n"><b>${any ? pct(gpr(net, cost)) : '–'}</b></td></tr>`; };
  const byBrand = {};
  for (const r of list) (byBrand[r.brand || 'No brand'] = byBrand[r.brand || 'No brand'] || []).push(r);
  const missing = list.filter(r => on(r) && (r.cost == null || r.sold_price == null)).length;
  $('#rptbody').innerHTML = `<div class="rpt">
    <div class="rpt-head"><div><b>${esc(app.settings.shop?.name || 'Brenham Repair Center')}</b><br>${esc(app.settings.shop?.address || '')}</div>
      <div class="rpt-title"><b>Unit Sales Analysis</b><br>${st.by === 'received' ? 'Received' : 'Sold'} between ${fmtDate(st.from)} and ${fmtDate(st.to)}<br>${[st.cond.new && 'New', st.cond.used && 'Used'].filter(Boolean).join(' and ') || 'No'} units</div>
      <div class="n">Printed ${fmtWhen(new Date().toISOString())}</div></div>
    ${missing ? `<p class="warn c-o noprint">${missing} checked machine${missing === 1 ? ' is' : 's are'} missing a cost or sale price, so the totals leave them out. Machines from Flyntlok get these when the file has Cost and Net columns.</p>` : ''}
    ${list.length ? `<div class="scroll"><table class="rpt-table"><thead><tr><th class="noprint"></th><th>Model</th><th>Serial</th><th>Year</th><th>Sold</th><th>Customer</th><th>Counter person</th><th>Invoice</th><th>Received</th><th class="n">Net</th><th class="n">Cost</th><th class="n">GPR</th></tr></thead><tbody>
      ${Object.entries(byBrand).map(([b, l]) => `<tr class="rpt-brand"><td class="noprint"></td><td colspan="11"><b>${esc(b)}</b></td></tr>
        ${l.map(r => `<tr class="${on(r) ? '' : 'off'}"><td class="noprint"><input type="checkbox" data-act="rptrow" data-id="${r.id}" ${on(r) ? 'checked' : ''} aria-label="Include"></td>
          <td>${esc(r.model || r.description)}${r.condition === 'used' ? ' <small class="mut">(used)</small>' : ''}</td><td class="mono">${esc(r.serial)}</td><td>${esc(r.year)}</td><td>${r.purchased_on ? fmtDate(r.purchased_on) : ''}</td>
          <td>${r.customer_id ? `<a href="#/customer/${r.customer_id}">${esc(r.customer_name || '')}</a>` : ''}</td><td>${esc(r.counter_person)}</td>
          <td>${r.sale_id ? `<a href="#/sale/${r.sale_id}">${esc(r.invoice_no)}</a>` : esc(r.invoice_no)}</td><td>${r.received_on ? fmtDate(r.received_on) : ''}</td>
          <td class="n">${r.sold_price != null ? money(r.sold_price) : '–'}</td><td class="n">${r.cost != null ? money(r.cost) : '–'}</td><td class="n">${pct(gpr(r.sold_price, r.cost))}</td></tr>`).join('')}
        ${totRow(b, l, 'rpt-sub')}`).join('')}
      ${totRow('Report', list, 'rpt-grand')}</tbody></table></div>` : '<p class="empty">No machines match. Change the dates or the check boxes.</p>'}
  </div>`;
}
ACT.rptpreset = d => { const [a, b] = rptRange(d.k); $('#rfrom').value = ymd(a); $('#rto').value = ymd(b); ACT.rptrun(); };
ACT.rptrun = () => { const st = app.cache.rpt; st.from = $('#rfrom').value; st.to = $('#rto').value; st.by = $('#rby').value; st.off = {}; pageReports(); };
ACT.rptcond = (d, el) => { app.cache.rpt.cond[d.k] = el.checked; rptDraw(); };
ACT.rptbrand = (d, el) => { app.cache.rpt.brands[d.b] = el.checked; rptDraw(); };
ACT.rptrow = (d, el) => { app.cache.rpt.off[d.id] = !el.checked; rptDraw(); };
ACT.rptall = () => { app.cache.rpt.off = {}; rptDraw(); };
ACT.rptnone = () => { for (const r of rptVisible()) app.cache.rpt.off[r.id] = true; rptDraw(); };
ACT.rptprint = () => {
  const box = $('.rpt'); if (!box) return;
  const copy = box.cloneNode(true);
  copy.querySelectorAll('.noprint, tr.off').forEach(e => e.remove());
  copy.querySelectorAll('a').forEach(a => a.replaceWith(document.createTextNode(a.textContent)));
  const pa = $('#printarea'); pa.className = 'frpt'; pa.innerHTML = ''; pa.appendChild(copy);
  setTimeout(() => window.print(), 100);
};
ACT.rptcsv = () => {
  const st = app.cache.rpt, list = rptVisible().filter(r => !st.off[r.id]);
  const q = v => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ['Brand', 'Classification', 'Model', 'Description', 'Serial', 'Year', 'New or used', 'Date sold', 'Date received', 'Customer', 'Counter person', 'Invoice', 'Net', 'Cost', 'GPR %'];
  const lines = [head, ...list.map(r => [r.brand, r.classification, r.model, r.description, r.serial, r.year, r.condition, r.purchased_on || '', r.received_on || '', r.customer_name, r.counter_person, r.invoice_no,
    r.sold_price ?? '', r.cost ?? '', gpr(r.sold_price, r.cost)?.toFixed(2) ?? ''])].map(l => l.map(q).join(','));
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' }));
  a.download = `unit-sales-${st.from}-to-${st.to}.csv`; document.body.appendChild(a); a.click(); a.remove();
};

// ---------- Reorder list, purchase orders and supplier order files ----------
const PO_ST = { draft: ['Not sent yet', 'c-o'], ordered: ['Ordered', 'c-b'], received: ['Received', 'c-g'], cancelled: ['Cancelled', 'c-n'] };
const qn = v => String(Number(v));
const poNav = active => `<div class="subnav"><a href="#/inventory">Inventory</a><a href="#/inventory/reorder" ${active === 'reorder' ? 'aria-current="page"' : ''}>Reorder list</a><a href="#/po" ${active === 'po' ? 'aria-current="page"' : ''}>Purchase orders</a><a href="#/po/closed" ${active === 'closed' ? 'aria-current="page"' : ''}>Received and cancelled</a><a href="#/suppliers" ${active === 'sup' ? 'aria-current="page"' : ''}>Suppliers</a></div>`;

async function pageReorder() {
  if (!isCounter()) { location.hash = '#/'; return; }
  const [rows, sup] = await Promise.all([GET('/reorder'), GET('/suppliers')]);
  app.cache.sup = sup; app.cache.reorder = rows;
  const groups = {};
  for (const r of rows) (groups[r.supplier_id || 0] = groups[r.supplier_id || 0] || []).push(r);
  const suggest = r => Math.max(1, Number(r.reorder_at) * 2 - Number(r.on_hand) - Number(r.on_order));
  frame('#/sales', `${salesNav('#/inventory')}${poNav('reorder')}
    <div class="bar"><h2>Reorder list</h2><span class="mut">${rows.length} part${rows.length === 1 ? '' : 's'} at or below the reorder point</span></div>
    <p class="hint">Check the parts to order and fix the amounts, then start the order for that supplier. Parts already on an open order show it, so nothing gets ordered twice.</p>
    ${Object.entries(groups).map(([sid, l]) => {
      const s = sup.suppliers.find(x => x.id === Number(sid));
      return `<div class="panel" style="margin-top:14px"><h3 style="margin-top:0">${s ? esc(s.name) : 'No supplier set'} <small class="mut">(${l.length})</small></h3>
        ${!s ? '<p class="warn c-o">Set "We order it from" on these parts (Inventory, tap the part) so they go on the right order.</p>' : ''}
        <div class="scroll"><table class="wtbl"><thead><tr><th></th><th>Part</th><th class="n">On hand</th><th class="n">Reorder at</th><th class="n">On order</th><th class="n">Order</th></tr></thead><tbody>
        ${l.map(r => { const already = Number(r.on_order) > 0; return `<tr><td><input type="checkbox" class="rochk" data-id="${r.id}" ${s && !already ? 'checked' : ''} ${s ? '' : 'disabled'} style="width:24px;height:24px"></td>
          <td><span class="mono">${esc(r.part_no || '')}</span> ${esc([r.brand, r.description].filter(Boolean).join(' '))}</td><td class="n">${qn(r.on_hand)}</td><td class="n">${qn(r.reorder_at)}</td>
          <td class="n">${already ? `<b>${qn(r.on_order)}</b>` : '–'}</td><td class="n"><input class="roqty" data-id="${r.id}" inputmode="decimal" value="${already ? 0 : suggest(r)}" style="width:80px;text-align:right" ${s ? '' : 'disabled'}></td></tr>`; }).join('')}
        </tbody></table></div>
        ${s ? `<div class="acts" style="justify-content:flex-start"><button class="pri" data-act="rostart" data-sid="${s.id}">Put checked parts on a ${esc(s.name)} order</button></div>` : ''}</div>`;
    }).join('') || '<p class="empty">Nothing is at its reorder point. Set "Reorder when down to" on parts you keep in stock.</p>'}`);
}
ACT.rostart = async d => {
  const ids = new Set(app.cache.reorder.filter(r => String(r.supplier_id) === d.sid).map(r => r.id));
  const lines = [...document.querySelectorAll('.rochk')].filter(c => c.checked && ids.has(Number(c.dataset.id)))
    .map(c => ({ item_id: Number(c.dataset.id), qty: Number(document.querySelector(`.roqty[data-id="${c.dataset.id}"]`).value) })).filter(l => l.qty > 0);
  if (!lines.length) return toast('Check at least one part with an amount to order.');
  try { const p = await POST('/po', { supplier_id: Number(d.sid), lines }); toast(p.new ? `Started PO-${p.number}` : `Added to PO-${p.number}`); location.hash = '#/po/' + p.id; } catch (e) { oops(e); }
};

async function pagePoList(which) {
  if (!isCounter()) { location.hash = '#/'; return; }
  const [list, sup] = await Promise.all([GET('/po' + (which === 'closed' ? '?which=closed' : '')), GET('/suppliers')]);
  app.cache.sup = sup;
  frame('#/sales', `${salesNav('#/inventory')}${poNav(which === 'closed' ? 'closed' : 'po')}
    <div class="bar"><h2>Purchase orders</h2>
      <label style="max-width:320px">Start an order for<select id="posup"><option value="">Pick a supplier</option>${sup.suppliers.filter(s => s.active).map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
      <button class="pri" data-act="ponew">+ New order</button></div>
    <div class="list">${list.map(p => `<a href="#/po/${p.id}" class="${PO_ST[p.status][1]}"><b>PO-${p.number} · ${esc(p.supplier_name)}</b>
      <span>${p.line_count} line${p.line_count === 1 ? '' : 's'} · ${money(p.total)} · started ${fmtDate(p.created_at)}${p.ordered_at ? ' · sent ' + fmtDate(p.ordered_at) : ''}</span>${pill(PO_ST[p.status])}</a>`).join('') || '<p class="empty">No orders here.</p>'}</div>`);
}
ACT.ponew = async () => {
  const sid = $('#posup').value; if (!sid) return toast('Pick the supplier first.');
  try { const p = await POST('/po', { supplier_id: Number(sid), lines: [] }); location.hash = '#/po/' + p.id; } catch (e) { oops(e); }
};

async function pagePo(id) {
  if (!isCounter()) { location.hash = '#/'; return; }
  const p = await GET('/po/' + id);
  app.cache.po = p;
  const draft = p.status === 'draft', open = p.status === 'ordered';
  const left = l => Number(l.qty) - Number(l.received_qty);
  frame('#/sales', `${salesNav('#/inventory')}${poNav('po')}
    <div class="bar"><h2>PO-${p.number} · ${esc(p.supplier_name)}</h2>${pill(PO_ST[p.status])}</div>
    <div class="panel" style="margin-bottom:14px"><p style="margin:0"><b>How ${esc(p.supplier_name)} takes orders:</b> ${esc(p.how_to || p.format_name)}</p>
      ${p.max_lines && p.lines.length > p.max_lines ? `<p class="warn c-o" style="margin-bottom:0">${esc(p.supplier_name)} takes up to ${p.max_lines} lines a file, so this order downloads as ${p.files} files. Upload each one.</p>` : ''}
      <div class="acts" style="justify-content:flex-start">
        ${p.files ? Array.from({ length: p.files }, (_, i) => `<a class="btnlink pri" href="/api/po/${p.id}/file${p.files > 1 ? '?part=' + (i + 1) : ''}" download>Download order file${p.files > 1 ? ' ' + (i + 1) + ' of ' + p.files : ''}</a>`).join('') : ''}
        ${p.order_url ? `<a class="btnlink" href="${esc(p.order_url)}" target="_blank" rel="noopener">Open ${esc(p.supplier_name)} website</a>` : ''}
        <button data-act="poprint">Print the order</button>
        ${draft ? '<button class="c-b" data-act="posent" style="min-height:52px">I sent it: mark as ordered</button>' : ''}
        ${open && !p.lines.some(l => Number(l.received_qty) > 0) ? '<button data-act="poreopen">Back to not sent</button>' : ''}
        ${draft || (open && !p.lines.some(l => Number(l.received_qty) > 0)) ? '<button data-act="pocancel">Cancel this order</button>' : ''}</div></div>
    <div class="panel"><h3 style="margin-top:0">Parts on this order</h3>
      ${p.lines.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>Part</th><th class="n">Qty</th><th class="n">Cost each</th><th>Comment (goes in the file)</th>${open || p.status === 'received' ? '<th class="n">Received</th>' : ''}${open ? '<th class="n">Got today</th>' : ''}<th></th></tr></thead><tbody>
        ${p.lines.map(l => `<tr><td><span class="mono">${esc(l.part_no)}</span> ${esc(l.description)}${l.item_id ? `<br><small class="mut">${qn(l.on_hand ?? 0)} on hand</small>` : '<br><small class="mut">not in inventory</small>'}</td>
          <td class="n">${draft ? `<input class="poq" data-id="${l.id}" data-f="qty" inputmode="decimal" value="${qn(l.qty)}" style="width:80px;text-align:right">` : qn(l.qty)}</td>
          <td class="n">${draft ? `<input class="poq" data-id="${l.id}" data-f="cost" inputmode="decimal" value="${l.cost}" style="width:90px;text-align:right">` : money(l.cost)}</td>
          <td>${draft ? `<input class="poq" data-id="${l.id}" data-f="comment" value="${esc(l.comment)}" placeholder="PO-${p.number}" style="width:160px">` : esc(l.comment || 'PO-' + p.number)}</td>
          ${open || p.status === 'received' ? `<td class="n">${qn(l.received_qty)}</td>` : ''}
          ${open ? `<td class="n">${left(l) > 0 ? `<input class="porx" data-id="${l.id}" inputmode="decimal" value="${qn(left(l))}" style="width:80px;text-align:right">` : '✓'}</td>` : ''}
          <td>${draft ? `<button class="sm" data-act="polinedel" data-id="${l.id}">Remove</button>` : ''}</td></tr>`).join('')}
        <tr><td colspan="2" class="n"><b>Total</b></td><td class="n"><b>${money(p.total)}</b></td><td colspan="4"></td></tr></tbody></table></div>`
        : '<p class="empty">No parts yet.</p>'}
      ${open ? '<div class="acts" style="justify-content:flex-start"><button class="pri" data-act="poreceive" style="min-height:56px;font-size:18px">Add received parts to stock</button></div><p class="hint">Change "Got today" to what actually came in. Parts that are still coming stay on the order.</p>' : ''}
      ${draft ? `<form data-form="poadd" style="margin-top:12px"><label>Add a part (part number or name)<input id="poq" data-act-input="pofind" autocomplete="off" placeholder="Search inventory, or type a part number and tap Add"></label>
        <div id="pores" class="pick"></div><div class="row"><label>Part number<input name="part_no" data-partfind="cost" autocomplete="off" autocapitalize="characters"></label><label>Description<input name="description"></label><label>Qty<input name="qty" inputmode="decimal" value="1"></label></div>${partBox()}<button>Add to the order</button></form>` : ''}
    </div>
    <div class="panel" style="margin-top:14px"><label>Note on this order<textarea id="ponote" rows="2" placeholder="Order or confirmation number, who you talked to…">${esc(p.note)}</textarea></label><button data-act="ponotesave" style="margin-top:6px">Save note</button></div>`);
}
document.addEventListener('change', async e => {
  const el = e.target;
  if (!el.classList.contains('poq')) return;
  try { await PATCH('/po-lines/' + el.dataset.id, { [el.dataset.f]: el.value }); toast('Saved'); refresh(); } catch (er) { oops(er); }
});
let poT;
document.addEventListener('input', e => {
  if (e.target.dataset.actInput !== 'pofind') return;
  clearTimeout(poT); const v = e.target.value.trim();
  poT = setTimeout(async () => {
    if (v.length < 2) { $('#pores').innerHTML = ''; return; }
    try { const l = await GET('/items?q=' + encodeURIComponent(v));
      $('#pores').innerHTML = l.slice(0, 12).map(i => `<div><p><b class="mono">${esc(i.part_no || '')}</b> ${esc([i.brand, i.description].filter(Boolean).join(' '))}<small>${qn(i.on_hand)} on hand · cost ${money(i.cost)}</small></p><button class="sm pri" data-act="poadditem" data-id="${i.id}">Add</button></div>`).join('') || '<p class="empty">Not in inventory. Type the part number below.</p>'; } catch (er) { oops(er); }
  }, 250);
});
ACT.poadditem = async d => { try { await POST(`/po/${app.cache.po.id}/lines`, { item_id: Number(d.id), qty: 1 }); toast('Added'); refresh(); } catch (e) { oops(e); } };
FORM.poadd = async f => { try { await POST(`/po/${app.cache.po.id}/lines`, f); toast('Added'); refresh(); } catch (e) { oops(e); } };
ACT.polinedel = async d => { try { await api('DELETE', '/po-lines/' + d.id); refresh(); } catch (e) { oops(e); } };
ACT.posent = async () => { if (!confirm('Mark this order as sent to ' + app.cache.po.supplier_name + '?')) return; try { await POST(`/po/${app.cache.po.id}/ordered`, {}); toast('Marked as ordered'); refresh(); } catch (e) { oops(e); } };
ACT.poreopen = async () => { try { await POST(`/po/${app.cache.po.id}/reopen`, {}); refresh(); } catch (e) { oops(e); } };
ACT.pocancel = async () => { if (!confirm('Cancel this order?')) return; try { await POST(`/po/${app.cache.po.id}/cancel`, {}); toast('Cancelled'); refresh(); } catch (e) { oops(e); } };
ACT.ponotesave = async () => { try { await PATCH(`/po/${app.cache.po.id}`, { note: $('#ponote').value }); toast('Saved'); } catch (e) { oops(e); } };
ACT.poreceive = async () => {
  const lines = [...document.querySelectorAll('.porx')].map(i => ({ id: Number(i.dataset.id), qty: Number(i.value) })).filter(l => l.qty > 0);
  if (!lines.length) return toast('Nothing to add.');
  try { const r = await POST(`/po/${app.cache.po.id}/receive`, { lines }); toast(`${r.lines} part${r.lines === 1 ? '' : 's'} added to stock`); refresh(); } catch (e) { oops(e); }
};
ACT.poprint = () => {
  const p = app.cache.po, shop = app.settings.shop || {};
  printDoc(`<div class="pr"><h2>Purchase order PO-${p.number}</h2><p><b>${esc(shop.name || 'Brenham Repair Center')}</b><br>${esc(shop.address || '')}<br>${esc(shop.phone || '')}</p>
    <p><b>To:</b> ${esc(p.supplier_name)}<br><b>Date:</b> ${fmtDate(p.ordered_at || new Date().toISOString())}</p>
    <table><tr><td><b>Part number</b></td><td><b>Description</b></td><td class="n"><b>Qty</b></td><td class="n"><b>Cost</b></td></tr>
    ${p.lines.map(l => `<tr><td>${esc(l.part_no)}</td><td>${esc(l.description)}</td><td class="n">${qn(l.qty)}</td><td class="n">${money(l.cost)}</td></tr>`).join('')}
    <tr class="tt"><td colspan="3">Total</td><td class="n">${money(p.total)}</td></tr></table>${p.note ? `<p>${esc(p.note)}</p>` : ''}</div>`);
};

async function pageSuppliers() {
  if (!isCounter()) { location.hash = '#/'; return; }
  const sup = app.cache.sup = await GET('/suppliers');
  const fopts = cur => Object.entries(sup.formats).map(([k, t]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(t)}</option>`).join('');
  const form = s => `<form class="form supform" data-form="supsave" data-id="${s ? s.id : ''}" style="max-width:none;margin:0">
    <div class="row"><label>Name<input name="name" required value="${esc(s ? s.name : '')}"></label><label>Upload file<select name="format">${fopts(s ? s.format : 'plain')}</select></label><label>Most lines a file<input name="max_lines" inputmode="numeric" value="${s && s.max_lines ? s.max_lines : ''}" placeholder="No limit"></label></div>
    <label>Heading row at the top of the file (leave blank for none)<input name="header" value="${esc(s ? s.header : '')}" placeholder="Example: Item Number,Quantity"></label>
    <div class="row"><label>Ordering website<input name="order_url" value="${esc(s ? s.order_url : '')}" placeholder="https://"></label><label>How they take orders<input name="how_to" value="${esc(s ? s.how_to : '')}"></label></div>
    ${s ? `<label class="chk"><input type="checkbox" name="active" ${s.active ? 'checked' : ''}> Still order from them</label>` : ''}
    ${isMgr() ? `<button class="${s ? '' : 'pri'}">${s ? 'Save' : 'Add supplier'}</button>` : ''}</form>`;
  frame('#/sales', `${salesNav('#/inventory')}${poNav('sup')}
    <div class="bar"><h2>Suppliers</h2></div>
    <p class="hint">${isMgr() ? 'Set how each supplier takes an uploaded order. ' : 'Only a manager can change these. '}Each part's "We order it from" (Inventory, tap the part) puts it on the right order.</p>
    ${sup.suppliers.map(s => `<details class="panel" style="margin-top:10px"><summary><b>${esc(s.name)}</b> · ${esc(sup.formats[s.format] || '')}${s.max_lines ? ` · up to ${s.max_lines} lines` : ''} · ${s.items} part${s.items === 1 ? '' : 's'}${s.active ? '' : ' · <i>not used</i>'}</summary><div style="margin-top:10px">${form(s)}</div></details>`).join('')}
    ${isMgr() ? `<div class="panel" style="margin-top:16px"><h3 style="margin-top:0">Add a supplier</h3>${form(null)}</div>` : ''}`);
}
FORM.supsave = async (f, form) => {
  try { const id = form.dataset.id; if (id) await PATCH('/suppliers/' + id, { ...f, active: !!f.active }); else await POST('/suppliers', f); app.cache.sup = null; toast('Saved'); refresh(); } catch (e) { oops(e); }
};

// ---------- Customer sales report: everything they bought, line by line ----------
async function pageBought(id) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/customers');
  const f = app.cache.boughtF && app.cache.boughtF.id === id ? app.cache.boughtF : (app.cache.boughtF = { id, from: '', to: '', q: '' });
  const [c, rows] = await Promise.all([GET('/customers/' + id), GET(`/customers/${id}/bought?from=${f.from}&to=${f.to}`)]);
  const q = f.q.toLowerCase();
  const list = rows.filter(r => !q || [r.part_no, r.description, r.serial, r.brand, String(r.number)].join(' ').toLowerCase().includes(q));
  app.cache.boughtRows = { c, list };
  const total = list.reduce((t, r) => t + r.amount, 0);
  const invoices = new Set(list.map(r => r.sale_id)).size;
  const KIND = { equipment: 'Machine', part: 'Part', accessory: 'Accessory', service: 'Service', labor: 'Labor' };
  frame('#/customers', `<div class="bar"><h2>What ${esc(c.name)} bought</h2><a class="btnlink" href="#/customer/${c.id}">Customer page</a></div>
    <form class="form" data-form="boughtf" style="max-width:none"><div class="row" style="align-items:end">
      <label>From<input type="date" name="from" value="${esc(f.from)}"></label><label>To<input type="date" name="to" value="${esc(f.to)}"></label>
      <label style="flex:2">Look for a part, machine or serial<input name="q" value="${esc(f.q)}" placeholder="Blade, 52 in, serial…"></label>
      <button class="pri">Show</button></div></form>
    <div class="acts noprint" style="justify-content:flex-start"><button data-act="boughtprint">Print</button><button data-act="boughtcsv">Download CSV (Excel)</button></div>
    <p><b>${list.length}</b> line${list.length === 1 ? '' : 's'} on <b>${invoices}</b> invoice${invoices === 1 ? '' : 's'} · total <b>${money(total)}</b></p>
    <div class="scroll" id="boughtsheet"><table class="wtbl"><thead><tr><th>Date</th><th>Invoice</th><th>What</th><th>Part #</th><th>Brand</th><th>Description</th><th>Serial</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>
      ${list.map(r => `<tr><td>${fmtDate(r.day)}</td><td><a href="#/sale/${r.sale_id}">#${r.number}</a></td><td>${esc(KIND[r.kind] || r.kind)}</td><td class="mono">${esc(r.part_no)}</td><td>${esc(r.brand || '')}</td><td>${esc(r.description)}</td><td class="mono">${esc(r.serial)}</td><td class="n">${r.qty}</td><td class="n">${money(r.price)}</td><td class="n">${money(r.amount)}</td></tr>`).join('') || '<tr><td colspan="10" class="mut">Nothing bought in these dates.</td></tr>'}
    </tbody></table></div>`);
}
Object.assign(FORM, {
  boughtf: (f, form) => { Object.assign(app.cache.boughtF, { from: form.from.value, to: form.to.value, q: form.q.value.trim() }); refresh(); }
});
Object.assign(ACT, {
  boughtprint: () => { const { c } = app.cache.boughtRows; const f = app.cache.boughtF;
    printDoc(`<h2>What ${esc(c.name)} bought</h2><p>${f.from || f.to ? `${f.from ? fmtDate(f.from) : 'Start'} to ${f.to ? fmtDate(f.to) : 'today'}` : 'All dates'} · Brenham Repair Center</p>${$('#boughtsheet').innerHTML}`); },
  boughtcsv: () => { const { c, list } = app.cache.boughtRows;
    const cell = v => { const t = String(v ?? ''); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
    const csv = [['Date', 'Invoice', 'Kind', 'Part #', 'Brand', 'Description', 'Serial', 'Qty', 'Price', 'Amount'], ...list.map(r => [String(r.day).slice(0, 10), r.number, r.kind, r.part_no, r.brand || '', r.description, r.serial, r.qty, r.price, r.amount])].map(r => r.map(cell).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `${c.name.replace(/[^\w]+/g, '_')}_purchases.csv`; a.click(); }
});
