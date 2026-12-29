'use strict';
/* Special orders: parts a customer ordered. Tan on the board.
   Ordered -> Parts in (text or email the customer) -> Picked up. Uses app.js helpers. */

const ORD = { ordered: ['On order', 'c-k'], arrived: ['Parts in', 'c-k'], picked_up: ['Picked up', 'c-n'], cancelled: ['Cancelled', 'c-n'] };
const TOLD = { text: 'Texted', email: 'Emailed', call: 'Called', person: 'Told in person' };
const ordNo = o => 'P-' + o.number;

function orderCard(o) {
  const inNow = o.status === 'arrived';
  return `<a class="card c-k ${inNow ? 'partsin' : ''}" href="#/order/${o.id}"><b><span class="tagno">${ordNo(o)}</span>${esc(o.customer_name)}</b>
    <span>${esc(o.description)}${o.qty !== 1 ? ` × ${o.qty}` : ''}${o.part_no ? ' · ' + esc(o.part_no) : ''}</span>
    ${inNow ? `<small class="inflag">${o.notified_at ? 'ON HOLD FOR PICKUP' : 'PARTS IN – CALL CUSTOMER'}</small><small>In ${fmtDate(o.arrived_at)}${o.notified_at ? ` · ${TOLD[o.notified_how] || 'Told'} ${fmtWhen(o.notified_at)}` : ' · <b class="late">not called yet</b>'}</small>`
      : `<small>Ordered ${fmtDate(o.created_at)}${o.supplier ? ' · ' + esc(o.supplier) : ''}</small>${o.expected_on ? `<small${o.expected_on < today() ? ' class="late"' : ''}>Expected ${fmtDate(o.expected_on)}</small>` : ''}`}
    ${o.wo_tag ? `<small>For repair tag ${esc(o.wo_tag)}</small>` : ''}</a>`;
}

// The tan column on the repair board
const ordersColumn = orders => {
  const list = [...orders].sort((a, b) => (a.status === b.status ? 0 : a.status === 'arrived' ? -1 : 1));
  const inN = list.filter(o => o.status === 'arrived').length;
  return `<section class="col c-k"><h3>Special orders or parts<span>${list.length}</span></h3>
    ${inN ? `<p class="hint" style="margin:-6px 4px 8px"><b>${inN}</b> parts in</p>` : ''}
    ${list.map(orderCard).join('') || '<p class="empty">None</p>'}</section>`;
};

// Message the customer gets
function partsInMessage(o) {
  const S = app.settings.shop || {};
  const first = String(o.customer_name || '').split(/\s+/)[0];
  return `${S.name || 'Brenham Repair Center'}: Hi ${first}, your special order is in: ${o.description}${o.qty !== 1 ? ` (${o.qty})` : ''}. `
    + `You can pick it up ${S.hours || 'during business hours'}. Questions? ${S.phone || ''}`.trim();
}
const appleDevice = () => /iPad|iPhone|Macintosh/.test(navigator.userAgent);
const smsLink = (phone, msg) => `sms:+1${phone}${appleDevice() ? '&' : '?'}body=${encodeURIComponent(msg)}`;
const mailLink = (email, msg) => `mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent('Your parts are in: Brenham Repair Center')}&body=${encodeURIComponent(msg)}`;

// ---------- Lists ----------

async function pageOrders(which) {
  loading('#/repairs');
  const closed = which === 'closed';
  const list = await GET('/orders' + (closed ? '?which=closed' : ''));
  const notTold = list.filter(o => o.status === 'arrived' && !o.notified_at);
  const told = list.filter(o => o.status === 'arrived' && o.notified_at);
  const ordered = list.filter(o => o.status === 'ordered');
  const row = o => `<a class="${o.status === 'arrived' && !o.notified_at ? 'c-r' : ORD[o.status][1]}" href="#/order/${o.id}"><b>${ordNo(o)} · ${esc(o.customer_name)}</b>
    <span>${esc(o.description)}${o.qty !== 1 ? ` × ${o.qty}` : ''}${o.supplier ? ' · ' + esc(o.supplier) : ''} · ${o.status === 'arrived' ? 'in ' + fmtDate(o.arrived_at) : o.status === 'ordered' ? 'ordered ' + fmtDate(o.created_at) : ORD[o.status][0] + ' ' + fmtDate(o.picked_up_at || o.updated_at)}</span>${pill(ORD[o.status])}</a>`;
  frame('#/repairs', `<div class="bar"><h2>Special orders or parts</h2>
      <div class="subnav" style="margin:0"><a href="#/orders" ${!closed ? 'aria-current="page"' : ''}>Open</a><a href="#/orders/closed" ${closed ? 'aria-current="page"' : ''}>Picked up</a><a href="#/repairs">Repair board</a></div>
      <a class="btnlink" href="#/order/new" style="background:var(--ck);color:#fff;border-color:var(--ck)">+ New special order</a></div>
    ${closed ? `<div class="list">${list.map(row).join('') || '<p class="empty">None in the last 90 days.</p>'}</div>` : `
      <h3>2. Parts in – call customer · ${notTold.length}</h3><div class="list" style="margin:6px 0 18px">${notTold.map(row).join('') || '<p class="empty">Everyone has been called.</p>'}</div>
      <h3>3. On hold for pickup (customer told) · ${told.length}</h3><div class="list" style="margin:6px 0 18px">${told.map(row).join('') || '<p class="empty">None.</p>'}</div>
      <h3>1. On order, not in yet · ${ordered.length}</h3><div class="list" style="margin-top:6px">${ordered.map(row).join('') || '<p class="empty">None.</p>'}</div>`}`);
}

// ---------- New special order ----------

async function pageOrderNew(custId, woId) {
  loading('#/repairs');
  const c = custId ? await GET('/customers/' + custId) : null;
  app.cache.ordNew = { c, woId: woId || null };
  setTimeout(() => custAlert(c), 0);
  const openRepairs = c ? c.repairs.filter(w => !['picked_up', 'cancelled'].includes(w.status)) : [];
  frame('#/repairs', `<div class="bar"><h2>New special order</h2></div>
    <form class="form" data-form="ordnew">
      <fieldset><legend>1. Customer</legend>
        ${c ? `<p style="margin:0"><b>${esc(c.name)}</b> · ${esc(c.phones.map(p => fmtPhone(p.phone)).join(', '))} ${pill(CONTACT[c.contact_pref])} <a href="#/order/new">Change</a></p>`
          : `<label>Phone number or name<input id="ocs" data-act-input="ordcustsearch" autocomplete="off" placeholder="Start typing…"></label><div id="ocresults" class="pick"></div>
             <p class="hint">Not found? <a href="#/customer/new">Add a new customer</a> first.</p>`}
      </fieldset>
      ${c ? `<fieldset><legend>2. The part</legend>
        <label>Scan a barcode, or type a part number or name<input id="oitemq" data-act-input="orditem" autocomplete="off" placeholder="Part #, barcode or name" enterkeyhint="search"></label>
        <div id="oitemresults" class="pick"></div>
        <p class="hint" style="margin-top:4px">Pick it from the list to fill in the part, or type it below if it's not in the list.</p>
        <div class="row"><label>What part?<input name="description" required placeholder="e.g. Deck belt for 60 in Lazer Z"></label><label>Part number<input name="part_no" data-partfind="list" autocomplete="off" autocapitalize="characters"></label></div>${partBox()}
        <div class="row"><label>Qty<input name="qty" inputmode="decimal" value="1"></label><label>Price each ($)<input name="price" inputmode="decimal" placeholder="0.00"></label>
          <label>Ordered from<input name="supplier" list="suppliers" placeholder="Supplier"></label><label>Expected<input type="date" name="expected_on" min="${today()}"></label></div>
        ${openRepairs.length ? `<label>For a repair in the shop? (optional)<select name="wo_id"><option value="">No, just the part</option>${openRepairs.map(w => `<option value="${w.id}" ${w.id === woId ? 'selected' : ''}>Tag ${esc(w.tag_label)} · ${esc(w.unit_text)}</option>`).join('')}</select></label>` : ''}
        <label>Notes<textarea name="notes" placeholder="Deposit taken, order number from the supplier…"></textarea></label>
        <datalist id="suppliers">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
      </fieldset>
      <p class="err" id="err"></p><button class="pri" style="min-height:58px;font-size:18px;background:var(--ck);border-color:var(--ck)">Save special order</button>` : ''}
    </form>`);
  (c ? $('#oitemq') : $('#ocs'))?.focus();
}

// ---------- One special order ----------

async function pageOrder(id) {
  loading('#/repairs');
  const o = await GET('/orders/' + id);
  app.cache.ord = o;
  const open = ['ordered', 'arrived'].includes(o.status);
  const msg = partsInMessage(o);
  const canText = !!o.customer_phone, canEmail = !!o.customer_email;
  frame('#/repairs', `<div class="bar"><h2><span class="big-tag c-k">${ordNo(o)}</span>${esc(o.customer_name)}</h2>${o.status === 'arrived' ? (o.notified_at ? '<span class="pill c-k">3. On hold for pickup</span>' : '<span class="pill c-r">2. Parts in – call customer</span>') : o.status === 'ordered' ? '<span class="pill c-k">1. On order</span>' : pill(ORD[o.status])}
      <a class="btnlink" href="#/orders">All special orders or parts</a></div>
    <p class="mut" style="margin-top:-6px">Ordered ${fmtWhen(o.created_at)}${o.created_by_name ? ' by ' + esc(o.created_by_name) : ''}${o.wo_id ? ` · for <a href="#/repair/${o.wo_id}">repair tag ${esc(o.wo_tag)}</a>` : ''}</p>
    <div class="grid2"><div>
      <div class="panel"><h3>Where is it?</h3>
        <div class="status-btns">
          <button class="c-k" data-act="ordstatus" data-s="ordered" aria-pressed="${o.status === 'ordered'}" ${open ? '' : 'disabled'}>1. On order</button>
          <button class="c-k" data-act="ordstatus" data-s="arrived" aria-pressed="${o.status === 'arrived' && !o.notified_at}" ${open ? '' : 'disabled'}>2. Parts in – call customer</button>
          <button class="c-k" data-act="ordtold" data-how="call" aria-pressed="${o.status === 'arrived' && !!o.notified_at}" ${o.status === 'arrived' ? '' : 'disabled'}>3. On hold for pickup</button></div>
        <p class="hint">Tap <b>2</b> when the parts come in. After you text, email or call the customer it moves to <b>3. On hold for pickup</b>.</p>
        ${open ? `<div class="acts" style="justify-content:flex-start">
            ${isCounter() ? `<button class="pri" data-act="ordringup">${o.sale_id ? 'Open the sale' : 'Ring it up'}</button>` : ''}
            <button data-act="ordstatus" data-s="picked_up">Picked up (already paid or no charge)</button>
            ${isCounter() ? '<button data-act="ordcancel">Cancel order</button>' : ''}</div>
          <p class="hint"><b>Ring it up</b> puts the part on a sale. When it's paid, the order is marked picked up.</p>`
          : `<div class="note">${ORD[o.status][0]} ${fmtWhen(o.picked_up_at || o.updated_at)}. <button class="sm" data-act="ordstatus" data-s="arrived">Reopen</button></div>`}
      </div>
      ${o.status === 'arrived' ? `<div class="panel notify" style="margin-top:16px"><h3>Tell ${esc(o.customer_name)} the parts are in</h3>
        <p style="margin-top:0">Wants to hear from us by ${pill(CONTACT[o.contact_pref])}${o.notified_at ? ` · <b>${TOLD[o.notified_how] || 'Told'} ${fmtWhen(o.notified_at)}</b>` : ' · <b style="color:var(--cr)">not told yet</b>'}</p>
        <label>Message<textarea id="ordmsg" rows="4">${esc(msg)}</textarea></label>
        <div class="paybtns" style="margin-top:10px">
          <button class="c-b" data-act="ordtell" data-how="text" ${canText ? '' : 'disabled'}>Text them<small>${canText ? esc(fmtPhone(o.customer_phone)) : 'no phone'}</small></button>
          <button class="c-p" data-act="ordtell" data-how="email" ${canEmail ? '' : 'disabled'}>Email them<small>${canEmail ? esc(o.customer_email) : 'no email on file'}</small></button></div>
        <div class="acts" style="justify-content:flex-start"><button data-act="ordtold" data-how="call">I called them</button><button data-act="ordtold" data-how="person">Told them in person</button><button data-act="ordcopy">Copy the message</button></div>
        <p class="hint">Text opens Messages, and Email opens Mail, with the message filled in. Check it and tap send. The app notes who told them and when.</p></div>` : ''}
      <form class="panel form" data-form="ordedit" style="margin-top:16px;max-width:none"><h3>The part</h3>
        <div class="row"><label>What part?<input name="description" value="${esc(o.description)}" required></label><label>Part number<input name="part_no" data-partfind="list" autocomplete="off" value="${esc(o.part_no)}" autocapitalize="characters"></label></div>${partBox()}
        <div class="row"><label>Qty<input name="qty" inputmode="decimal" value="${o.qty}"></label><label>Price each ($)<input name="price" inputmode="decimal" value="${o.price.toFixed(2)}"></label>
          <label>Ordered from<input name="supplier" value="${esc(o.supplier)}"></label><label>Expected<input type="date" name="expected_on" value="${esc(o.expected_on || '')}"></label></div>
        <label>Notes<textarea name="notes">${esc(o.notes)}</textarea></label>
        <button class="pri">Save</button></form>
    </div><div>
      <div class="panel"><h3>Customer</h3>
        <p style="margin:0"><a href="#/customer/${o.customer_id}"><b>${esc(o.customer_name)}</b></a>${o.customer_company ? ' · ' + esc(o.customer_company) : ''}<br>
          ${o.customer_phone ? `<a href="tel:${o.customer_phone}">${esc(fmtPhone(o.customer_phone))}</a>` : ''}${o.customer_email ? ' · ' + esc(o.customer_email) : ''}</p>
        ${o.sale_id ? `<p><a class="btnlink" href="#/sale/${o.sale_id}">Sale for this order</a></p>` : ''}</div>
      <div class="panel" style="margin-top:16px"><h3>History</h3>
        <ul class="timeline">${o.events.map(e => `<li class="status">${esc(e.text)}<small>${esc(e.staff_name || '')} · ${fmtWhen(e.created_at)}</small></li>`).join('')}</ul></div>
    </div></div>`);
}

// ---------- Taps and forms ----------

let ordItemT;
document.addEventListener('keydown', async e => {
  if (e.key !== 'Enter' || e.target.id !== 'oitemq') return;
  e.preventDefault();
  const qv = e.target.value.trim();
  if (!qv) return;
  try {
    const list = await GET('/items?q=' + encodeURIComponent(qv));
    app.cache.ordItemHits = list;
    const exact = list.find(i => i.barcode === qv || (i.part_no || '').toUpperCase() === qv.toUpperCase()) || (list.length === 1 ? list[0] : null);
    if (exact) ACT.orduseitem({ id: String(exact.id) });
  } catch (er) { oops(er); }
});
Object.assign(ACT, {
  // Fill the special order from a part in the list
  orduseitem: d => {
    const i = (app.cache.ordItemHits || []).find(x => x.id === Number(d.id));
    if (!i) return;
    const f = $('[data-form=ordnew]');
    f.description.value = [i.brand, i.description].filter(Boolean).join(' ');
    f.part_no.value = i.part_no || '';
    f.price.value = Number(i.list_price).toFixed(2);
    if (i.brand && !f.supplier.value) f.supplier.value = i.brand;
    $('#oitemresults').innerHTML = `<p class="hint" style="color:var(--cg)"><b>Filled in:</b> ${esc(f.description.value)} · ${money(i.list_price)}${i.on_hand > 0 ? ` · <b>${i.on_hand} already on hand</b>, maybe no need to order` : ''}</p>`;
    $('#oitemq').value = '';
    f.qty.focus(); f.qty.select();
  },
  ordcust: d => { location.hash = '#/order/new/' + d.id; },
  ordstatus: async d => {
    const o = app.cache.ord;
    if (d.s === 'picked_up' && !confirm(`Mark ${ordNo(o)} picked up?`)) return;
    try {
      await PATCH('/orders/' + o.id, { status: d.s });
      toast(ORD[d.s][0]);
      if (d.s === 'arrived') { await refresh(); $('.notify')?.scrollIntoView({ behavior: 'smooth' }); } else refresh();
    } catch (e) { oops(e); }
  },
  ordcancel: async () => {
    if (!confirm('Cancel this special order?')) return;
    try { await PATCH('/orders/' + app.cache.ord.id, { status: 'cancelled' }); refresh(); } catch (e) { oops(e); }
  },
  ordringup: async () => {
    try { const s = await POST(`/orders/${app.cache.ord.id}/ringup`); location.hash = '#/sale/' + s.id; } catch (e) { oops(e); }
  },
  // Open Messages or Mail with the message, and note that they were told
  ordtell: d => {
    const o = app.cache.ord, msg = $('#ordmsg').value.trim();
    const link = d.how === 'text' ? smsLink(o.customer_phone, msg) : mailLink(o.customer_email, msg);
    POST(`/orders/${o.id}/notified`, { how: d.how }).then(() => refresh(), oops);
    location.href = link;
  },
  ordtold: async d => {
    try { await POST(`/orders/${app.cache.ord.id}/notified`, { how: d.how }); toast('Noted'); refresh(); } catch (e) { oops(e); }
  },
  ordcopy: async () => {
    try { await navigator.clipboard.writeText($('#ordmsg').value); toast('Message copied'); } catch { $('#ordmsg').select(); toast('Select the message and copy it'); }
  }
});

Object.assign(FORM, {
  ordnew: async f => {
    const { c } = app.cache.ordNew;
    try { const o = await POST('/orders', { ...f, customer_id: c.id }); toast(`Special order ${ordNo(o)} saved`); location.hash = '#/order/' + o.id; } catch (e) { $('#err').textContent = e.message; }
  },
  ordedit: async f => {
    try { await PATCH('/orders/' + app.cache.ord.id, f); toast('Saved'); refresh(); } catch (e) { oops(e); }
  }
});

document.addEventListener('input', e => {
  if (e.target.dataset.actInput === 'orditem') {
    clearTimeout(ordItemT);
    const qv = e.target.value.trim();
    ordItemT = setTimeout(async () => {
      const out = $('#oitemresults');
      if (!out) return;
      if (qv.length < 2) { out.innerHTML = ''; return; }
      try {
        const list = await GET('/items?q=' + encodeURIComponent(qv));
        if ($('#oitemq')?.value.trim() !== qv) return;
        app.cache.ordItemHits = list;
        out.innerHTML = list.length ? list.slice(0, 10).map(i => `<div><p><b>${esc([i.brand, i.description].filter(Boolean).join(' '))}</b><small>${i.part_no ? esc(i.part_no) + ' · ' : ''}${money(i.list_price)} · ${i.on_hand} on hand</small>${supersedeHtml(i, qv)}</p>
          <button type="button" class="sm pri" data-act="orduseitem" data-id="${i.id}">Use</button></div>`).join('')
          : '<p class="empty">Not in the list. Type the part below.</p>';
      } catch (er) { oops(er); }
    }, 200);
  }
  if (e.target.dataset.actInput === 'ordcustsearch') customerSearch(e.target, '#ocresults', c => `<button class="sm pri" data-act="ordcust" data-id="${c.id}">Pick</button>`);
});

// Pink box on the home screen: parts in, and parts on order
function homeOrdersBox(orders) {
  const notTold = orders.filter(o => o.status === 'arrived' && !o.notified_at);
  const told = orders.filter(o => o.status === 'arrived' && o.notified_at);
  const ordered = orders.filter(o => o.status === 'ordered');
  const late = ordered.filter(o => o.expected_on && o.expected_on < today()).length;
  const line = o => `<a href="#/order/${o.id}" class="${o.status === 'arrived' && !o.notified_at ? 'c-r' : 'c-k'}"><b>${ordNo(o)} · ${esc(o.customer_name)}</b>
    <span>${esc(o.description)}${o.qty !== 1 ? ` × ${o.qty}` : ''} · ${o.status === 'arrived' ? (o.notified_at ? `${TOLD[o.notified_how] || 'Told'} ${fmtDate(o.notified_at)}` : 'in ' + fmtDate(o.arrived_at)) : o.expected_on ? 'expected ' + fmtDate(o.expected_on) : 'ordered ' + fmtDate(o.created_at)}</span>
    ${o.status === 'arrived' && !o.notified_at ? '<span class="pill c-r">Call customer</span>' : o.status === 'arrived' ? '<span class="pill c-k">On hold for pickup</span>' : ''}</a>`;
  const top = [...notTold, ...told].slice(0, 6);
  return `<section class="ordbox c-k">
    <div class="bar" style="margin:0 0 8px"><h3 style="margin:0 auto 0 0">Special orders</h3>
      <a class="btnlink" href="#/orders">See all</a><a class="btnlink" href="#/order/new" style="background:var(--ck);color:#fff;border-color:var(--ck)">+ New special order</a></div>
    <div class="ordstats">
      <a href="#/orders" class="${notTold.length ? 'hot' : ''}"><b>${notTold.length}</b> parts in, customer <u>not told</u></a>
      <a href="#/orders"><b>${told.length}</b> parts in, waiting for pickup</a>
      <a href="#/orders"><b>${ordered.length}</b> on order${late ? ` · <span style="color:var(--cr)">${late} late</span>` : ''}</a></div>
    ${top.length ? `<div class="list" style="margin-top:8px">${top.map(line).join('')}</div>${notTold.length + told.length > 6 ? `<p class="hint"><a href="#/orders">${notTold.length + told.length - 6} more…</a></p>` : ''}` : '<p class="empty" style="margin:8px 0 0">No parts in right now.</p>'}
  </section>`;
}

// Panel on the customer's page
// The customer's file: every special order or part, kept for history and lookup
async function customerOrdersPanel(c) {
  const el = $('#custorders');
  if (!el) return;
  try {
    const list = await GET('/orders?which=customer&customer_id=' + c.id);
    if (!document.contains(el)) return;
    app.cache.custOrders = list;
    const open = list.filter(o => ['ordered', 'arrived'].includes(o.status)).length;
    el.innerHTML = `<div class="panel" style="margin-top:16px;border-left:6px solid var(--ck)"><h3>Special orders or parts · ${list.length}</h3>
      <p class="hint" style="margin-top:-6px">Every part ever ordered for ${esc(c.name.split(' ')[0])}, kept in their file.${open ? ` <b>${open}</b> still open.` : ''} Tap one to see its history.</p>
      ${list.length > 4 ? '<label>Look up a part<input id="custordq" data-act-input="custordfind" autocomplete="off" placeholder="Part name, part #, supplier or P-number"></label>' : ''}
      <div id="custordlist" class="ordhist">${custOrdRows(list)}</div>
      <div class="acts" style="justify-content:flex-start"><a class="btnlink" href="#/order/new/${c.id}">+ Special order a part</a></div></div>`;
  } catch { /* panel is optional */ }
}
function custOrdStep(o) {
  if (o.status === 'ordered') return ['1. On order', 'c-k'];
  if (o.status === 'arrived') return o.notified_at ? ['3. On hold for pickup', 'c-k'] : ['2. Parts in – call customer', 'c-r'];
  return ORD[o.status];
}
function custOrdRows(list) {
  if (!list.length) return '<p class="empty">None yet.</p>';
  return list.map(o => {
    const st = custOrdStep(o);
    return `<details class="${st[1]}"><summary><b>${ordNo(o)} · ${esc(o.description)}${o.qty !== 1 ? ` × ${o.qty}` : ''}</b>
        <span>${o.part_no ? `<span class="mono">${esc(o.part_no)}</span> · ` : ''}${o.supplier ? esc(o.supplier) + ' · ' : ''}${money(o.price)} each · ordered ${fmtDate(o.created_at)}</span>${pill(st)}</summary>
      <ul class="timeline" style="margin:8px 0 4px">${(o.history || []).map(e => `<li class="status">${esc(e.text)}<small>${esc(e.by || '')}${e.by ? ' · ' : ''}${fmtWhen(e.at)}</small></li>`).join('') || '<li>No history.</li>'}</ul>
      <p style="margin:4px 0 8px">${o.wo_tag ? `For repair tag ${esc(o.wo_tag)} · ` : ''}${o.sale_id ? `<a href="#/sale/${o.sale_id}">Sale S-${o.sale_number}</a> · ` : ''}<a href="#/order/${o.id}">Open this order</a></p></details>`;
  }).join('');
}
document.addEventListener('input', e => {
  if (e.target.dataset.actInput !== 'custordfind') return;
  const q = e.target.value.trim().toLowerCase();
  const list = (app.cache.custOrders || []).filter(o => !q || [ordNo(o), o.description, o.part_no, o.supplier, o.notes].join(' ').toLowerCase().includes(q));
  $('#custordlist').innerHTML = custOrdRows(list) + (q && !list.length ? '' : '');
});

ACT.ordforwo = d => { pageOrderNew(Number(d.cust), Number(d.wo)); };
