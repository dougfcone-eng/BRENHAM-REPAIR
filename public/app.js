'use strict';
/* Brenham Repair: live app (pilot). Plain JavaScript, no build step. */

const $ = (s, r = document) => r.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => (Number(n) < -0.004 ? '-$' : '$') + Math.abs(Number(n || 0)).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const fmtPhone = p => (p && p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || '');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const fmtDate = d => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const fmtWhen = d => (d ? new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
// Tag from the check-in box and the Y button: "1234" or "Y1234"
const tagFrom = (digits, y) => { const d = String(digits || '').trim().replace(/^[yY]\s*-?\s*/, m => { y = true; return ''; }); return /^\d{1,4}$/.test(d) ? (y ? 'Y' : '') + d : null; };
const tagShow = t => (t && t[0] === 'Y' ? 'Y-' + t.slice(1) : t);
const daysSince = d => Math.floor((Date.now() - new Date(d).getTime()) / 864e5);

const STAT = {
  checked_in: ['Checked in', 'c-b'], diagnosing: ['Diagnosing', 'c-p'], waiting_parts: ['Waiting on parts', 'c-o'],
  in_repair: ['In repair', 'c-y'], ready: ['Ready for pickup', 'c-g'], picked_up: ['Picked up', 'c-n'], cancelled: ['Cancelled', 'c-n']
};
const BOARD = ['checked_in', 'diagnosing', 'waiting_parts', 'in_repair', 'ready'];
const CLAIM = { draft: ['To submit', 'c-o'], submitted: ['Waiting on manufacturer', 'c-p'], paid: ['Paid', 'c-g'], denied: ['Denied', 'c-r'] };
const AG = {
  valid: ['Ag/Timber OK', 'c-g'], soon: ['Ag/Timber expires soon', 'c-y'], expired: ['Ag/Timber EXPIRED', 'c-r'],
  nodate: ['Ag/Timber: no expiration date', 'c-o']
};
const CONTACT = { text: ['Text', 'c-b'], email: ['Email', 'c-p'], both: ['Text and email', 'c-g'], call: ['Call only', 'c-o'] };
const ROLE = { owner: 'Owner', manager: 'Manager', counter: 'Counter', tech: 'Technician' };
const COLORS = { 'c-b': 'Blue', 'c-p': 'Purple', 'c-o': 'Orange', 'c-y': 'Gold', 'c-g': 'Green', 'c-r': 'Red', 'c-n': 'Gray' };
// How the monthly statement goes out
const STMT = { print: ['Print statement', 'c-n'], text: ['Text statement', 'c-b'], email: ['Email statement', 'c-p'] };
const RCPT = { print: ['Print receipts', 'c-n'], text: ['Text receipts', 'c-b'], email: ['Email receipts', 'c-p'] };
const rcptPills = c => Object.keys(RCPT).filter(k => c['rcpt_' + k]).map(k => pill(RCPT[k])).join(' ') || pill(['Receipts: not set', 'c-o']);
const checkRow = (set, prefix, v) => `<div class="status-btns">${Object.entries(set).map(([k, m]) => `<label class="chk ${m[1]} radiobtn"><input type="checkbox" name="${prefix}${k}" ${v[k] ? 'checked' : ''}> ${m[0]}</label>`).join('')}</div>`;
const stmtPills = c => Object.keys(STMT).filter(k => c['stmt_' + k]).map(k => pill(STMT[k])).join(' ') || pill(['Statement: not set', 'c-o']);
const BRANDS = ['Toro', 'Scag', 'Exmark', 'EGO', 'ECHO', 'STIHL'];

const pill = (m, extra = '') => (m ? `<span class="pill ${m[1]}">${esc(m[0])}${extra}</span>` : '');
const isMgr = () => app.me && (app.me.role === 'manager' || app.me.role === 'owner');
const isCounter = () => app.me && app.me.role !== 'tech';

const app = { me: null, settings: {}, staff: [], login: { id: null, pin: '' }, cache: {}, seq: 0 };
// Thrown when an answer arrives after the person already moved to another screen
const STALE = new Error('stale');

// ---------- Talking to the server ----------

async function api(method, url, body) {
  const opt = { method, headers: { 'X-Requested-With': 'brenham' }, credentials: 'same-origin' };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const seq = app.seq;
  let res;
  try { res = await fetch('/api' + url, opt); } catch {
    throw new Error(navigator.onLine ? 'Could not reach the server. Try again.' : 'No internet connection right now.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.startsWith('/login') && !url.startsWith('/setup') && !url.startsWith('/my-pin')) {
    app.me = null; showLogin(); throw new Error(data.error || 'Please sign in.');
  }
  if (!res.ok) throw new Error(data.error || 'Something went wrong.');
  if (method === 'GET' && seq !== app.seq) throw STALE;
  return data;
}
const GET = u => api('GET', u), POST = (u, b) => api('POST', u, b || {}), PATCH = (u, b) => api('PATCH', u, b), PUT = (u, b) => api('PUT', u, b);

let toastT;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 3500);
}
const oops = e => { if (e !== STALE) toast(e.message || String(e)); };

function formData(form) {
  const o = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled || el.tagName === 'BUTTON') continue;
    if (el.type === 'checkbox') o[el.name] = el.checked;
    else if (el.type === 'radio') { if (el.checked) o[el.name] = el.value; }
    else if (el.type !== 'file') o[el.name] = el.value;
  }
  return o;
}

// ---------- Sign in ----------

async function boot() {
  try {
    const st = await GET('/setup-status');
    app.practice = !!st.practice;
    app.practicePins = st.practicePins || [];
    document.body.classList.toggle('practice', app.practice);
    if (app.practice) document.title = 'PRACTICE · Brenham Repair';
    if (st.needsSetup) return showSetup(st);
    app.me = await GET('/me');
    if (!app.me) return showLogin();
    await afterLogin();
  } catch (e) {
    $('#app').innerHTML = `<div class="login"><h1>Can't reach the shop system</h1><p>${esc(e.message)}</p><button class="pri" data-act="reload">Try again</button></div>`;
  }
}

const practiceBar = () => (app.practice
  ? `<div class="practicebar"><b>PRACTICE COPY</b> Fake data for learning. Nothing here is real, and nothing here reaches the real shop system.
     ${app.me ? '<button class="sm" data-act="practicereset">Start over with fresh sample data</button>' : ''}</div>` : '');

function logoBlock() { return '<img class="logo" src="/img/logo.jpg" alt="Brenham Repair Center">'; }

function showSetup(st) {
  $('#app').innerHTML = `<div class="login">${logoBlock()}
    <h1>Welcome. Let's set up the owner account.</h1>
    <p>This happens once. After this, the owner adds everyone else in Settings.</p>
    <form class="form" data-form="setup" style="margin:20px auto;text-align:left">
      <fieldset>
        ${st.setupCodeRequired ? `<label>Setup code<input name="code" required autocomplete="off" autocapitalize="off"></label>
        <p class="hint">In Render: open <b>brenham-repair</b>, then <b>Environment</b>, and copy <b>SETUP_CODE</b>.</p>` : ''}
        <div class="row" style="margin-top:12px">
          <label>Your name<input name="name" required maxlength="60" autocomplete="name"></label>
          <label>Pick a PIN (4 to 6 numbers)<input name="pin" required inputmode="numeric" pattern="[0-9]{4,6}" type="password" autocomplete="new-password"></label>
        </div>
        <p class="err" id="err"></p>
        <button class="pri">Create owner account</button>
      </fieldset>
    </form></div>`;
}

async function showLogin() {
  stopIdle();
  app.login = { id: null, pin: '' };
  try { app.staffList = await GET('/staff-list'); } catch (e) { app.staffList = []; }
  renderLogin();
}

function renderLogin(err = '') {
  const L = app.login;
  const s = app.staffList.find(x => x.id === L.id);
  if (!s) {
    $('#app').innerHTML = `${practiceBar()}<div class="login">${logoBlock()}<h1>Who's working?</h1><p>Tap your name.</p>
      ${app.practice ? `<div class="warn c-o" style="text-align:left"><b>Practice copy: no PIN needed.</b> Tap a name to sign in. Pick a Manager, Counter or Tech name to see what each can do. The real shop system still asks for a PIN.</div>` : ''}
      <div class="names">${app.staffList.map(x => `<button class="${esc(x.color)}" data-act="pickname" data-id="${x.id}">${esc(x.name)}</button>`).join('')}</div>
      ${refreshBtn()}</div>`;
    return;
  }
  $('#app').innerHTML = `${practiceBar()}<div class="login">${logoBlock()}<h1>Hi ${esc(s.name)}</h1><p>Type your PIN.</p>
    <div class="pinbox" aria-label="${L.pin.length} numbers typed">${[0, 1, 2, 3, 4, 5].slice(0, Math.max(4, L.pin.length)).map(i => `<i class="${i < L.pin.length ? 'on' : ''}"></i>`).join('')}</div>
    <p class="err" role="alert">${esc(err)}</p>
    <div class="pad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-act="pin" data-n="${n}">${n}</button>`).join('')}
      <button data-act="pinback" aria-label="Erase">⌫</button><button data-act="pin" data-n="0">0</button><button class="pri" data-act="pingo">Go</button></div>
    <button data-act="pickname" data-id="">Not ${esc(s.name)}? Pick another name</button></div>`;
}

async function doLogin() {
  const L = app.login;
  if (L.pin.length < 4) return renderLogin('PIN is at least 4 numbers.');
  try {
    app.me = await POST('/login', { staff_id: L.id, pin: L.pin });
    await afterLogin();
  } catch (e) { L.pin = ''; renderLogin(e.message); }
}

async function afterLogin() {
  app.cache.colsOpen = null; app.cache.rolesOpen = false; app.cache.rolesDraft = null;
  [app.settings, app.staff, app.prefs] = await Promise.all([GET('/settings'), isMgr() ? GET('/staff') : GET('/staff-list'), GET('/my-prefs').catch(() => ({}))]);
  startIdle();
  await loadMyTimer();
  if (app.me.role === 'tech' && (!location.hash || location.hash === '#/')) { location.hash = '#/mine'; return; }
  route();
}

async function lock() {
  try { await POST('/logout'); } catch { /* signing out anyway */ }
  app.me = null; location.hash = '#/'; showLogin();
}

// Sign out after a while with no taps (shared iPads)
let idleT, lastTouch = Date.now();
function startIdle() {
  stopIdle();
  const mins = Number(app.settings.idle_lock_minutes) || 0;
  if (!mins) return;
  idleT = setInterval(() => { if (app.me && Date.now() - lastTouch > mins * 60000) { lock(); toast('Signed out after no use. Tap your name to sign back in.'); } }, 20000);
}
function stopIdle() { clearInterval(idleT); }
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, () => { lastTouch = Date.now(); }, { passive: true }));

// ---------- Page frame ----------

const NAV = [['#/', 'Home'], ['#/mine', 'My jobs'], ['#/repairs', 'Repairs'], ['#/checkin', 'Check in'], ['#/sales', 'Sales', 1], ['#/customers', 'Customers'], ['#/warranty', 'Warranty'], ['#/reports', 'Reports', 2], ['#/settings', 'Settings']];

function frame(active, body) {
  // Keep the keyboard focus where it was when the same screen is drawn again (after a save), so Tab keeps going
  const path = location.hash.split('?')[0];
  const same = path === app.framePath;
  const ae = document.activeElement;
  const fk = app.focusNext || (same && ae && ae !== document.body && document.getElementById('app').contains(ae) ? focusKey(ae) : null) || (same ? app.pendingFocus : null);
  app.focusNext = null;
  $('#app').innerHTML = `<button class="skiplink" data-act="skipmain">Skip to the page</button>${practiceBar()}<header><div class="wrap">
    <div class="top"><a href="#/">${logoBlock()}</a><div><h1>Shop system</h1><p>${esc(app.settings.shop?.address || '')}</p></div>
      <div class="who"><span class="pill ${esc(app.me.color)}">${esc(app.me.name)} · ${esc(ROLE[app.me.role])}</span>${refreshBtn()}<button data-act="lock">Lock / switch person</button></div></div>
    <nav aria-label="Main">${NAV.filter(n => !n[2] || (n[2] === 2 ? isMgr() : isCounter())).map(([h, t]) => `<a href="${h}" ${h === active ? 'aria-current="page"' : ''}>${t}</a>`).join('')}</nav>
  </div></header><main class="wrap" id="main">${timerBar()}${backBar()}${body}</main>`;
  app.framePath = path;
  keysFix();
  if (fk) { const el = findFocus(fk); if (el) { el.focus({ preventScroll: true }); app.pendingFocus = null; } else app.pendingFocus = fk; }
}
// Go back button on every screen (home gets one only when a customer is open)
function backBar() {
  const h = location.hash || '#/';
  const home = h === '#/' || h === '#' || h === '';
  return `<div class="backbar" ${home ? 'hidden' : ''}><button class="backbtn" data-act="goback" aria-label="Go back">← Back</button></div>`;
}

const loading = active => frame(active, '<p class="mut">Loading…</p>');

// ---------- Router ----------

const refresh = () => route(true);
async function route(keep) {
  if (!app.me) return showLogin();
  app.seq++;
  const h = location.hash.replace(/^#\/?/, '');
  const [page, id, sub] = h.split('?')[0].split('/');
  if (keep !== true) window.scrollTo(0, 0);
  try {
    if (!page) return await pageHome();
    if (page === 'mine') return await pageMine();
    if (page === 'reports') return await pageReports();
    if (page === 'po') return id && id !== 'closed' ? await pagePo(Number(id)) : await pagePoList(id);
    if (page === 'suppliers') return await pageSuppliers();
    if (page === 'rentals') return await pageRentals(id);
    if (page === 'rental') return await pageRental(Number(id));
    if (page === 'repairs') return await pageBoard(id, sub);
    if (page === 'repair') return await pageRepair(Number(id));
    if (page === 'checkin') return await pageCheckin(id ? Number(id) : null);
    if (page === 'customers') return await pageCustomers();
    if (page === 'bought') return await pageBought(Number(id));
    if (page === 'customer') return id === 'new' ? pageCustomerEdit(null) : sub === 'edit' ? await pageCustomerEdit(Number(id)) : await pageCustomer(Number(id));
    if (page === 'warranty') return await pageClaims(id);
    if (page === 'claim') return await pageClaim(Number(id));
    if (page === 'settings') return await pageSettings(id || 'me');
    if (page === 'sales') return await pageSales(id);
    if (page === 'sale') return await pageSale(Number(id));
    if (page === 'return') return await pageReturn(id ? Number(id) : null);
    if (page === 'day') return await pageDay(id);
    if (page === 'owed') return await pageOwed();
    if (page === 'statements') return await pageStatements(id);
    if (page === 'deposits') return await pageDeposits();
    if (page === 'inventory') return await pageInventory(id);
    if (page === 'used') return id === 'new' ? pageUsedNew() : id && id !== 'sold' ? await pageUsed(Number(id)) : await pageUsedList(id);
    if (page === 'orders') return await pageOrders(id);
    if (page === 'order') return id === 'new' ? await pageOrderNew(sub ? Number(sub) : null, null) : await pageOrder(Number(id));
    location.hash = '#/';
  } catch (e) {
    if (e === STALE) return;
    frame('', `<div class="warn c-r">${esc(e.message)}</div><a class="btnlink" href="#/">Back to home</a>`);
  } finally { app.pendingFocus = null; }
}
window.addEventListener('hashchange', () => { app.navDepth = (app.navDepth || 0) + 1; });
window.addEventListener('hashchange', route);

// ---------- Counter note pop-up ----------
// Shows the customer's counter note in the middle of the screen, once per screen.
function custAlert(c) {
  if (!c || !c.alert_note) return;
  app.alertSeen = app.alertSeen || {};
  const key = c.id + '@' + location.hash;
  if (app.alertSeen[key]) return;
  app.alertSeen[key] = true;
  document.querySelector('.alertpop')?.remove();
  const el = document.createElement('div');
  el.className = 'alertpop';
  el.innerHTML = `<div class="alertbox" role="alertdialog" aria-modal="true" aria-labelledby="alerth">
    <h2 id="alerth">Note about ${esc(c.name)}</h2><div class="alerttext">${esc(c.alert_note)}</div>
    <button class="pri" data-act="alertclose" style="min-height:58px;font-size:20px;width:100%">OK, got it</button></div>`;
  document.body.append(el);
  el.querySelector('button').focus();
}

// Customer page: the counter note and the charge account limit
function custTopPanels(c) {
  const room = c.credit_limit !== null ? c.credit_limit - c.account_owed : null;
  return `<div class="panel alertpanel"><h3>Note for the counter</h3>
      <p class="hint" style="margin-top:-6px">Pops up in the middle of the screen whenever this customer is opened.</p>
      ${c.alert_note ? `<div class="alerttext sm">${esc(c.alert_note)}</div>` : '<p class="empty">No note.</p>'}
      ${isCounter() ? `<details style="margin-top:8px"${c.alert_note ? '' : ' open'}><summary>${c.alert_note ? 'Change the note' : 'Add a note'}</summary>
        <form data-form="custalert" style="margin-top:6px"><textarea name="alert_note" rows="3" placeholder="e.g. Always call before doing work over $200. Pays by check. Prefers Tom.">${esc(c.alert_note)}</textarea>
        <div class="acts" style="justify-content:flex-start"><button class="pri">Save note</button>${c.alert_note ? '<button type="button" data-act="custalertclear">Remove note</button>' : ''}</div></form></details>` : ''}
    </div>
    <div class="panel" style="margin-top:16px"><h3>Charge account</h3>
      <dl class="sum"><dt>Owes on account</dt><dd><b>${money(c.account_owed)}</b></dd>
        <dt>Credit limit</dt><dd>${c.credit_limit !== null ? `<b>${money(c.credit_limit)}</b>` : 'No limit set'}</dd>
        ${room !== null ? `<dt>Room left</dt><dd><b style="color:${room <= 0 ? 'var(--cr)' : 'var(--cg)'}">${money(Math.max(0, room))}</b>${room < 0 ? ` (over by ${money(-room)})` : ''}</dd>` : ''}</dl>
      ${isMgr() ? `<form data-form="custlimit" class="row" style="margin-top:8px;align-items:end"><label>Credit limit ($)<input name="credit_limit" inputmode="decimal" value="${c.credit_limit ?? ''}" placeholder="Blank = no limit"></label><button>Save limit</button></form>`
        : '<p class="hint">Only a manager can change the credit limit.</p>'}
    </div>${isCounter() ? cardOnFilePanel(c) : ''}`;
}
// Card on file: Gravity keeps the card; we keep last 4, expiration, monthly plan and the signed permission
function cofExpiry(exp) {
  const m = String(exp || '').match(/^(\d{2})\/(\d{2})$/); if (!m) return null;
  const end = new Date(2000 + +m[2], +m[1], 0); // last day of that month
  const days = Math.floor((end - new Date()) / 864e5);
  return days < 0 ? 'expired' : days <= 31 ? 'soon' : 'ok';
}
function cardOnFilePanel(c) {
  const has = !!c.cof_last4, ex = has ? cofExpiry(c.cof_exp) : null;
  const plan = c.cof_mode === 'owed' ? `Charge their account balance on day <b>${c.cof_day}</b> of each month`
    : c.cof_mode === 'fixed' ? `Charge <b>${money(c.cof_amount)}</b> on day <b>${c.cof_day}</b> of each month` : 'Only when they ask (no monthly charge)';
  const form = `<form data-form="cofsave" style="margin-top:8px">
      <div class="row"><label>Last 4 digits<input name="last4" inputmode="numeric" maxlength="4" value="${esc(c.cof_last4)}" placeholder="1234" required></label>
        <label>Expires (MM/YY)<input name="exp" maxlength="5" value="${esc(c.cof_exp)}" placeholder="08/28" required></label>
        <label>Card type<input name="brand" value="${esc(c.cof_brand)}" placeholder="Visa"></label></div>
      <div class="row"><label>What to charge<select name="mode">
          <option value="owed" ${c.cof_mode === 'owed' ? 'selected' : ''}>Their account balance each month</option>
          <option value="fixed" ${c.cof_mode === 'fixed' ? 'selected' : ''}>A set amount each month</option>
          <option value="" ${has && !c.cof_mode ? 'selected' : ''}>Only when they ask</option></select></label>
        <label>Set amount ($)<input name="amount" inputmode="decimal" value="${c.cof_amount ?? ''}" placeholder="Only for a set amount"></label>
        <label>Day of the month<input name="day" inputmode="numeric" maxlength="2" value="${c.cof_day ?? ''}" placeholder="1 to 28"></label></div>
      <div class="row"><label>Date they signed the form<input type="date" name="signed_on" value="${esc(c.cof_signed_on || today())}" max="${today()}" required></label>
        <label>Who signed<input name="signed_by" value="${esc(c.cof_signed_by || c.name)}" required></label></div>
      <label>Note<input name="note" value="${esc(c.cof_note)}" placeholder="e.g. Signed form is in the file cabinet"></label>
      <p class="hint">Never type the full card number here. It goes only into the Gravity machine.</p>
      <div class="acts" style="justify-content:flex-start"><button class="pri">Save card on file</button></div></form>`;
  return `<div class="panel cofpanel" style="margin-top:16px"><h3>Card on file (monthly)</h3>
    ${has ? `<div class="cofcard ${ex === 'expired' ? 'c-r' : ex === 'soon' ? 'c-o' : 'c-g'}">
        <b>${esc(c.cof_brand || 'Card')} ending ${esc(c.cof_last4)}</b> · expires ${esc(c.cof_exp)}
        ${ex === 'expired' ? ' · <b>EXPIRED: call the customer for a new card and a new signed form</b>' : ex === 'soon' ? ' · <b>expires soon: call for the new card</b>' : ''}
        <br>${plan}
        <br>Permission signed <b>${fmtDate(c.cof_signed_on)}</b> by <b>${esc(c.cof_signed_by)}</b>${c.cof_note ? ' · ' + esc(c.cof_note) : ''}</div>
      <div class="acts" style="justify-content:flex-start;margin-top:8px"><button data-act="cofform">Print or send the form</button>
        <button data-act="cofremove">Remove card on file</button></div>
      <details style="margin-top:6px"><summary>Change card or plan</summary>${form}</details>`
    : `<ol class="cofsteps">
        <li><b>Give them the form.</b> <button class="sm" data-act="cofform">Print or send the form (fillable PDF)</button></li>
        <li><b>They fill it in and sign it</b>, on paper or right in the PDF.</li>
        <li><b>Put the card into the Gravity machine</b> and save it there.</li>
        <li><b>Fill this in</b> with the last 4 digits and the date they signed.</li></ol>
      <details><summary>Fill in card on file</summary>${form}</details>`}
  </div>`;
}

// Chainsaw bar, batteries, hour meter, use. x = repair or machine on file.
const isSawText = t => /chain ?saw|\bsaw\b|\bMS ?\d|\bMSA ?\d|\bCS-? ?\d|\bDCS-? ?\d|\bCSX\d|pole ?saw|\bPPF|\bHT-? ?\d/i.test(t || '');
function machineExtrasHtml(x = {}, unitText = '', addable = false) {
  const saw = !!(x.bar_size || x.bar_serial) || isSawText(unitText);
  const batt = x.power === 'battery' || x.power === 'electric';
  const opt = (v, t, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${t}</option>`;
  return `<div class="mx">
    <div class="row"><label>Runs on<select name="power" data-act-change="mxpower">${opt('', 'Pick one', x.power || '')}${opt('gas', 'Gas', x.power)}${opt('battery', 'Battery', x.power)}${opt('electric', 'Electric (cord)', x.power)}</select></label>
      <label>Hour meter (if it has one)<input name="hours" inputmode="decimal" value="${esc(x.hours || '')}" placeholder="e.g. 412"></label>
      <label>Used for<select name="use_type">${opt('', 'Pick one', x.use_type || '')}${opt('home', 'Homeowner', x.use_type)}${opt('commercial', 'Commercial / business', x.use_type)}</select></label></div>
    <label class="chk"><input type="checkbox" name="is_saw" data-act-change="mxsaw" ${saw ? 'checked' : ''}> Chainsaw or pole saw</label>
    <div class="mxsaw" ${saw ? '' : 'hidden'}>
      <div class="row"><label>Bar size (inches)<input name="bar_size" inputmode="decimal" value="${esc(x.bar_size || '')}" placeholder="e.g. 18" data-act-input="chainhint"></label>
        <label>Pitch (stamped on the bar)<select name="bar_pitch" data-act-change="chainhint">${opt('', 'Not sure', x.bar_pitch || '')}${opt('3/8LP', '3/8" low profile', x.bar_pitch)}${opt('.325', '.325"', x.bar_pitch)}${opt('3/8', '3/8"', x.bar_pitch)}${opt('.404', '.404"', x.bar_pitch)}${opt('1/4', '1/4"', x.bar_pitch)}</select></label>
        <label>Gauge (stamped on the bar)<select name="bar_gauge" data-act-change="chainhint">${opt('', 'Not sure', x.bar_gauge || '')}${opt('.043', '.043"', x.bar_gauge)}${opt('.050', '.050"', x.bar_gauge)}${opt('.058', '.058"', x.bar_gauge)}${opt('.063', '.063"', x.bar_gauge)}</select></label>
        <label>Bar serial number<input name="bar_serial" value="${esc(x.bar_serial || '')}" autocapitalize="characters" placeholder="Stamped on the bar"></label></div>
      <div class="chainhint" data-unit="${esc(unitText)}">${chainHintHtml(unitText, x.bar_size, x.bar_pitch, x.bar_gauge, addable)}</div></div>
    <label class="mxbatt" ${batt ? '' : 'hidden'}>Battery serial numbers (one per line)<textarea name="battery_serials" rows="3" autocapitalize="characters" placeholder="Take the battery out: the serial is on the label underneath">${esc(x.battery_serials || '')}</textarea></label>
  </div>`;
}
// Old part numbers: did the search hit an old number? Show old -> new clearly.
const partNorm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function oldHit(i, q) {
  const qn = partNorm(q); if (qn.length < 3 || !i.old_part_nos) return '';
  if (partNorm(i.part_no).includes(qn)) return '';
  return i.old_part_nos.split('\n').find(o => partNorm(o).includes(qn)) || '';
}
function supersedeHtml(i, q) {
  const hit = oldHit(i, q);
  if (hit) return `<span class="supersede">Old # <s>${esc(hit)}</s> → now <b>${esc(i.part_no)}</b></span>`;
  return i.old_part_nos ? `<span class="supersede sm">Replaces old # ${esc(i.old_part_nos.split('\n').join(', '))}</span>` : '';
}

// A "Part number" box that shows the part as it's typed. Put data-partfind on the input ("list" or "cost": which price
// to fill in) and partBox() under it. One match fills in the form; more than one shows a list to tap.
const partBox = () => '<div class="partres pick" aria-live="polite"></div><input type="hidden" name="item_id">';
let partT;
const partName = i => [i.brand, i.description].filter(Boolean).join(' ');
function partFields(form, el) { return { desc: form.elements.description, price: form.elements[el.dataset.partfind === 'cost' ? 'cost' : 'price'], id: form.elements.item_id }; }
// Take back what the last match filled in, but never what someone typed
function partClear(form, el) {
  const f = partFields(form, el);
  for (const x of [f.desc, f.price]) if (x && x.dataset.auto !== undefined) { if (x.value === x.dataset.auto) x.value = ''; delete x.dataset.auto; }
  if (f.id) f.id.value = '';
}
function partUse(form, el, i) {
  partClear(form, el);
  const f = partFields(form, el), amt = el.dataset.partfind === 'cost' ? i.cost : i.list_price;
  const put = (x, v) => { if (x && !x.value.trim()) { x.value = v; x.dataset.auto = v; } };
  put(f.desc, partName(i)); put(f.price, Number(amt).toFixed(2));
  if (f.id) f.id.value = i.id;
  form.querySelector('.partres').innerHTML = `<p class="partok"><b>✓ ${esc(partName(i))}</b> · ${money(amt)}${el.dataset.partfind === 'cost' ? ' our cost' : ''} · <b class="${i.on_hand > 0 ? '' : 'neg'}">${i.on_hand} on hand</b></p>`;
}
async function partLookup(el) {
  const form = el.form, q = el.value.trim(), box = form.querySelector('.partres');
  const kind = form.elements.kind?.value;
  if (q.length < 2 || kind === 'labor' || kind === 'service') { box.innerHTML = ''; return; }
  try {
    const list = await GET('/items?q=' + encodeURIComponent(q));
    if (!document.contains(el) || el.value.trim() !== q) return;
    const n = partNorm(q);
    const exact = n ? list.filter(i => partNorm(i.part_no) === n || partNorm(i.barcode) === n) : [];
    if (exact.length === 1) return partUse(form, el, exact[0]);
    app.cache.partHits = list;
    box.innerHTML = list.slice(0, 8).map(i => `<div><p><b>${esc(partName(i))}</b><small>${i.part_no ? esc(i.part_no) + ' · ' : ''}${money(el.dataset.partfind === 'cost' ? i.cost : i.list_price)} · ${i.on_hand} on hand</small>${supersedeHtml(i, q)}</p>
      <button type="button" class="sm pri" data-act="partuse" data-id="${i.id}">Use</button></div>`).join('') || '<p class="hint">Not in inventory. Type the description yourself.</p>';
  } catch (e) { box.innerHTML = ''; }
}
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.partfind === undefined) return;
  clearTimeout(partT);
  partClear(el.form, el);
  partT = setTimeout(() => partLookup(el), 200);
});
document.addEventListener('change', e => {
  const el = e.target.name === 'kind' && e.target.form?.querySelector('[data-partfind]');
  if (el) { partClear(e.target.form, el); partLookup(el); }
});

// Parts by machine model (blades, belts, filters, plugs): from the shop's list in Inventory
const MP_KIND = { blade: 'Blade', 'deck belt': 'Deck belt', 'drive belt': 'Drive belt', 'air filter': 'Air filter', 'oil filter': 'Oil filter', 'hydro filter': 'Hydro filter', 'fuel filter': 'Fuel filter', 'spark plug': 'Spark plug', 'service kit': 'Service kit', other: 'Part' };
let mpT;
async function loadModelParts(sel, text, target) {
  const box = $(sel); if (!box) return;
  const q = String(text || '').trim();
  if (q.length < 3) { box.innerHTML = ''; return; }
  try {
    const rows = await GET('/model-parts?q=' + encodeURIComponent(q));
    if (!document.contains(box)) return;
    box.innerHTML = modelPartsHtml(rows, target, q);
  } catch (e) { box.innerHTML = ''; }
}
function modelPartsHtml(rows, target, q) {
  if (!rows.length) return target === 'sale' ? `<p class="hint">No parts on our list for "${esc(q)}". Managers can add them under Inventory → Parts by model.</p>` : '';
  const btn = r => target === 'repair' ? `<button type="button" class="sm pri" data-act="mpaddwo" data-id="${r.id}">Add to repair</button>`
    : target === 'sale' ? `<button type="button" class="sm pri" data-act="mpaddsale" data-id="${r.id}">Add</button>` : '';
  app.cache.mpRows = rows;
  return `<p class="hint" style="margin:6px 0 4px"><b>Parts for this machine</b> (from our list: check model and serial)</p>
    <div class="list">${rows.map(r => `<div class="chainrow"><span>${r.via_old ? `<span class="supersede">Old # <s>${esc(r.via_old)}</s> → now <b>${esc(r.part_no)}</b></span>` : ''}<b>${esc(MP_KIND[r.kind] || 'Part')}</b> · <b class="mono">${esc(r.part_no)}</b> · ${esc(r.description)}${r.qty > 1 ? ` · <b>${r.qty} needed</b>` : ''}${r.deck ? ` · ${esc(r.deck)} in deck` : ''}
      ${r.item_id ? ` · ${money(r.list_price)} · ${r.on_hand} on hand` : ' · <small>not in inventory</small>'}${r.old_part_nos ? `<br><small>Replaces old # ${esc(r.old_part_nos.split('\n').join(', '))}</small>` : ''}${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</span>${btn(r)}</div>`).join('')}</div>`;
}

// Chain suggestion from the saw model + bar size, pitch and gauge (chains.js)
function chainHintHtml(unitText, bar, pitch, gauge, addable) {
  if (!bar) return '<p class="hint" style="margin:0">Type the bar size and the matching chain shows here.</p>';
  const f = chainFind(unitText, bar, pitch, gauge);
  if (!f.rows.length) return `<p class="hint" style="margin:0">No STIHL or ECHO chain on our list for a ${esc(String(bar))} in bar${pitch || gauge ? ' with that pitch and gauge' : ''}. Count the drive links on the old chain.</p>`;
  return `<p class="hint" style="margin:0 0 4px"><b>${f.exact ? `Chain for this ${esc(f.model)}:` : `Chains for a ${f.bar} in ${f.brand || ''} bar${f.model ? ` (${esc(f.model)} not on our list)` : ''}${pitch || gauge ? '' : ': pick the pitch and gauge to narrow it'}:`}</b></p>
    <div class="list">${f.rows.map(r => `<div class="chainrow"><span><b class="mono">${esc(chainPart(r))}</b> · ${esc(r.chain)} · <b>${r.dl}</b> drive links · ${esc(r.pitch)} pitch · <b>${esc(r.gauge)}</b> gauge${r.old && r.old.length ? `<br><small>Replaces old # ${esc(r.old.join(', '))}</small>` : ''}${r.note ? `<br><small>${esc(r.note)}</small>` : ''}</span>
      ${addable ? `<button type="button" class="sm pri" data-act="chainadd" data-pn="${esc(chainPart(r))}" data-desc="${esc(chainLabel(r))}">Add to repair</button>` : ''}</div>`).join('')}</div>`;
}
function refreshChainHint(el) {
  const mx = el.closest('.mx'); if (!mx) return;
  const box = mx.querySelector('.chainhint'); if (!box) return;
  const form = mx.closest('form');
  const unit = form?.querySelector('[name=unit_text]')?.value || box.dataset.unit || '';
  const brand = form?.querySelector('[name=brand]')?.value || '';
  box.innerHTML = chainHintHtml(`${brand} ${unit}`, mx.querySelector('[name=bar_size]').value, mx.querySelector('[name=bar_pitch]').value, mx.querySelector('[name=bar_gauge]').value, !!app.cache.wo && /^#\/repair\//.test(location.hash));
}
// Add a chain to the repair: price and stock from inventory when it is there
async function findItemByPart(pn) {
  const norm = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const items = await GET('/items?q=' + encodeURIComponent(pn));
  return items.find(i => norm(i.part_no) === norm(pn) || norm(i.barcode) === norm(pn)) || null;
}

function machineExtrasText(x) {
  return [x.power && { gas: 'Gas', battery: 'Battery', electric: 'Electric' }[x.power], x.use_type && (x.use_type === 'commercial' ? 'Commercial use' : 'Homeowner use'),
    x.hours && `${esc(x.hours)} hours`, x.bar_size && `${esc(x.bar_size)} in bar${x.bar_pitch ? ' ' + esc(x.bar_pitch.replace('LP', ' LP')) : ''}${x.bar_gauge ? ' ' + esc(x.bar_gauge) : ''}${x.bar_serial ? ' · bar serial ' + esc(x.bar_serial) : ''}`,
    !x.bar_size && x.bar_serial && `bar serial ${esc(x.bar_serial)}`,
    x.battery_serials && `Batteries: <b>${x.battery_serials.split('\n').map(esc).join(', ')}</b>`].filter(Boolean).join(' · ');
}

// ---------- Home ----------

async function pageHome() {
  loading('#/');
  const [wos, claims, orders] = await Promise.all([GET('/work-orders'), GET('/claims'), GET('/orders')]);
  const n = s => wos.filter(w => w.status === s).length;
  const late = wos.filter(w => w.promised_on && w.promised_on < today() && w.status !== 'ready').length;
  const toFile = claims.filter(c => c.status === 'draft').length;
  const waiting = claims.filter(c => c.status === 'submitted').length;
  frame('#/', `
    <form class="lookup" data-form="taglookup"><label for="tl" style="color:var(--ink);font-size:17px">Customer lookup</label>
      <input id="tl" name="q" data-act-input="wofind" placeholder="Phone, name or tag #" autocomplete="off" style="width:min(360px,100%);font-size:19px;text-align:left"><button class="pri">Find</button></form>
    <div class="findhelp">
      <p><b>Start typing any one of these. Customers show up as you type:</b></p>
      <ul>
        <li><span class="pill c-b">Tag number</span> the number on the paper tag, like <b>1042</b> or <b>Y1042</b>. Tap <b>Find</b> to jump straight to it.</li>
        <li><span class="pill c-g">Phone number</span> all of it or just the last 4, like <b>0201</b>. Shows that customer's repairs.</li>
        <li><span class="pill c-p">Name</span> first or last name, or the company, like <b>Smith</b>.</li>
        <li><span class="pill c-o">Serial or machine</span> like <b>TimeCutter</b> or part of the serial number.</li>
      </ul>
      <p class="hint">Tap the customer (or tap <b>Find</b>) and two tiles pop up: <b>Repairs</b> shows their repair board, <b>Sales</b> starts a sale or shows what they bought. A tag number goes straight to the repair. Nothing found? The customer may be new: <a href="#/customer/new">add them</a>.</p>
    </div>
    <div id="wofind" style="margin-bottom:16px"></div>
    <div class="home">
      ${isCounter() ? `<a class="big c-g" href="#" data-act="newsale">New sale<small>Ring up parts, equipment or service</small></a>` : ''}
      <a class="big c-b" href="#/checkin">Check in a repair<small>Customer, machine, tag number</small></a>
      <a class="big c-y" href="#/repairs">Repair board<small><b>${wos.length}</b> machine${wos.length === 1 ? '' : 's'} in the shop${late ? ` · <b style="color:var(--cr)">${late} past promised date</b>` : ''}</small></a>
      <a class="big c-g" href="#/repairs/ready">Ready for pickup<small><b>${n('ready')}</b> waiting on the customer</small></a>
      <a class="big c-p" href="#/customers">Find a customer<small>Phone number, name or serial number</small></a>
      <a class="big c-o" href="#/warranty">Warranty claims<small><b>${toFile}</b> to submit · <b>${waiting}</b> waiting on manufacturer</small></a>
      ${isCounter() ? `<a class="big c-r" href="#/day">Close the day<small>Count the drawer, deposit bag</small></a>` : ''}
      <a class="big c-k" href="#/orders">Special orders or parts${(() => {
        const onOrder = orders.filter(o => o.status === 'ordered').length;
        const call = orders.filter(o => o.status === 'arrived' && !o.notified_at).length;
        const hold = orders.filter(o => o.status === 'arrived' && o.notified_at).length;
        return `<span class="steps"><span><b>${onOrder}</b> 1. On order</span>
          <span class="${call ? 'hot' : ''}"><b>${call}</b> 2. Parts in – call customer</span>
          <span><b>${hold}</b> 3. On hold for pickup</span></span>`;
      })()}</a>
      <a class="big c-n" href="#/settings">Settings<small>My PIN, add to this device, printing</small></a>
    </div>
    <div class="note">Sales are new: while we run alongside Flyntlok, ask the manager which system to ring sales up in. Cards run on the Gravity machine as now. QuickBooks sync comes next.</div>`);
  $('#tl')?.focus({ preventScroll: true });
}

// ---------- Repair board ----------

// One machine on the board
function boardCard(w) {
  const late = w.promised_on && w.promised_on < today() && w.status !== 'ready';
  const d = daysSince(w.created_at);
  const find = [w.tag_label, w.customer_name, w.unit_text, w.serial, w.problem, w.tech_name, w.po_number, fmtPhone(w.customer_phone || ''), w.customer_phone, '#' + w.number].filter(Boolean).join(' ').toLowerCase();
  return `<a class="card ${STAT[w.status][1]}" href="#/repair/${w.id}" data-find="${esc(find)}"><b><span class="tagno">${esc(w.tag_label)}</span>${esc(w.customer_name)}</b>
    <span>${esc(w.unit_text)}${w.serial ? ' · ' + esc(w.serial) : ''}</span>
    <span class="pb">${esc(w.problem).slice(0, 90)}</span>
    <small>${d === 0 ? 'In today' : `In ${d} day${d === 1 ? '' : 's'}`}${w.tech_name ? ' · ' + esc(w.tech_name) : ''}${w.claim_count ? ' · Warranty' : ''}</small>
    ${late ? `<small class="late">Promised ${fmtDate(w.promised_on)}</small>` : w.promised_on ? `<small>Promised ${fmtDate(w.promised_on)}</small>` : ''}
    ${w.estimate_first || w.pickup ? `<small class="cardflags">${w.estimate_first ? '<span class="flag c-o">Estimate first</span>' : ''}${w.pickup ? `<span class="flag c-b">${w.pickup === 'pickup' ? 'Pick up' : w.pickup === 'deliver' ? 'Deliver' : 'Pick up + deliver'}</span>` : ''}</small>` : ''}</a>`;
}
const boardHtml = (wos, cols = BOARD, orders) => `<div class="board">${cols.map(s => {
  const list = wos.filter(w => w.status === s);
  return `<section class="col ${STAT[s][1]}"><h3>${STAT[s][0]}<span>${list.length}</span></h3>${list.map(boardCard).join('') || '<p class="empty">None</p>'}</section>`;
}).join('')}${orders ? ordersColumn(orders) : ''}</div>`;

// One customer's machines in the shop (from Find a repair)
// One customer's board: their machines in the shop and their special orders, with buttons to go from there
async function custBoardData(id) {
  const [c, wos, ords] = await Promise.all([GET('/customers/' + id), GET('/work-orders'), GET('/orders?which=customer&customer_id=' + id)]);
  return { c, mine: wos.filter(w => w.customer_id === id), myOrders: ords.filter(o => o.customer_id === id && ['ordered', 'arrived'].includes(o.status)) };
}
function custBoardHtml({ c, mine, myOrders }, hitId, inline) {
  const done = c.repairs.filter(w => ['picked_up', 'cancelled'].includes(w.status));
  let board = boardHtml(mine, BOARD, myOrders.length ? myOrders : null); // orders column only when this customer has some
  if (hitId) board = board.replace(`href="#/repair/${hitId}"`, `href="#/repair/${hitId}" data-hit="1"`);
  const first = esc(c.name.split(' ')[0]);
  const H = inline ? 'h3' : 'h2';
  return `<div class="custboard${inline ? ' inline' : ''}">
    <div class="bar" style="margin:0 0 4px"><${H} style="margin:0">${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}</${H}>${pill(CONTACT[c.contact_pref])}${c.ag_status && AG[c.ag_status] ? pill(AG[c.ag_status]) : ''}${c.alert_note ? '<button class="sm c-y" data-act="showalert">Note</button>' : ''}</div>
    <p class="mut" style="margin:0 0 8px">${esc(c.phones.map(p => fmtPhone(p.phone)).join(' · '))} · <b>${mine.length}</b> machine${mine.length === 1 ? '' : 's'} in the shop${myOrders.length ? ` · <b>${myOrders.length}</b> special order${myOrders.length === 1 ? '' : 's'}` : ''}${c.account_owed > 0 ? ` · owes <b>${money(c.account_owed)}</b> on account` : ''}</p>
    <div class="acts" style="justify-content:flex-start;margin:0 0 10px">
      <a class="btnlink" href="#/checkin/${c.id}" style="background:var(--y);color:#fff;border-color:var(--y)">+ Check in a repair</a>
      ${isCounter() ? `<button class="c-g" data-act="newsale" data-cust="${c.id}">+ New sale</button><button class="c-y" data-act="newsale" data-kind="estimate" data-cust="${c.id}">+ Estimate</button>` : ''}
      <a class="btnlink" href="#/order/new/${c.id}" style="background:var(--ck);color:#fff;border-color:var(--ck)">+ Special order</a>
      <a class="btnlink" href="#/customer/${c.id}">Customer page</a></div>
    ${agWarn(c)}
    ${mine.length || myOrders.length ? '' : `<p class="empty" style="margin:0 0 6px">Nothing of ${first}'s in the shop right now.</p>`}
    ${board}
    ${isCounter() && mine.length >= 2 ? `<div class="panel combine" style="margin-top:12px"><h3 style="margin-top:0">Picking up more than one? Make one invoice</h3>
      <p class="hint" style="margin-top:-4px">Tick the repairs going home today. They go on one invoice with all the totals, and each repair's report prints on it.</p>
      <label class="chk"><input type="checkbox" data-act="combineall"> <b>Select all</b></label>
      <div class="combinelist">${mine.map(w => `<label class="chk ${STAT[w.status][1]}"><input type="checkbox" class="combinewo" value="${w.id}" ${w.status === 'ready' ? 'checked' : ''}> <b>Tag ${esc(w.tag_label)}</b> · ${esc(w.unit_text)} · ${STAT[w.status][0]}</label>`).join('')}</div>
      <button class="pri" data-act="combinego" style="min-height:56px;margin-top:8px">Make one invoice for the ticked repairs</button></div>` : ''}
    ${done.length ? `<details style="margin-top:12px"><summary>Show ${done.length} picked up before</summary><div class="list" style="margin-top:8px">${done.map(w => `<a class="c-n" href="#/repair/${w.id}"><b>#${w.number} · tag ${esc(w.tag_label)}</b><span>${esc(w.unit_text)} · ${STAT[w.status][0]} ${fmtDate(w.closed_at)}</span></a>`).join('')}</div></details>` : ''}
  </div>`;
}
async function pageCustomerBoard(id) {
  loading('#/repairs');
  const d = await custBoardData(id);
  app.cache.boardCust = d.c;
  frame('#/repairs', custBoardHtml(d, null, false));
  custAlert(d.c);
}

async function pageBoard(filter, sub) {
  if (filter === 'customer') return pageCustomerBoard(Number(sub));
  loading('#/repairs');
  const closed = filter === 'closed';
  const [wos, orders] = await Promise.all([GET('/work-orders' + (closed ? '?which=closed' : '')), closed ? [] : GET('/orders')]);
  let body;
  if (closed) {
    body = wos.length ? `<div class="list">${wos.map(w => `<a class="${STAT[w.status][1]}" href="#/repair/${w.id}"><b>#${w.number} · tag ${esc(w.tag_label)} · ${esc(w.customer_name)}</b><span>${esc(w.unit_text)} · ${STAT[w.status][0]} ${fmtDate(w.closed_at)}</span></a>`).join('')}</div>` : '<p class="empty">No closed repairs in the last 60 days.</p>';
  } else if (viewOf('board') === 'sheet') {
    body = boardSheet(filter === 'ready' ? wos.filter(w => w.status === 'ready') : wos);
  } else {
    body = boardHtml(wos, filter === 'ready' ? ['ready'] : BOARD, filter === 'ready' ? orders.filter(o => o.status === 'arrived') : orders);
  }
  frame('#/repairs', `<div class="bar"><h2>${closed ? 'Picked up (last 60 days)' : filter === 'ready' ? 'Ready for pickup' : 'Repair board'}</h2>
    <div class="subnav" style="margin:0"><a href="#/repairs" ${!filter ? 'aria-current="page"' : ''}>In the shop</a><a href="#/repairs/ready" ${filter === 'ready' ? 'aria-current="page"' : ''}>Ready</a><a href="#/repairs/closed" ${closed ? 'aria-current="page"' : ''}>Picked up</a></div>
    <a class="btnlink" href="#/orders" style="background:var(--ck);color:#fff;border-color:var(--ck)">Special orders or parts</a>
    <a class="btnlink" href="#/checkin" style="background:var(--y);color:#fff;border-color:var(--y)">+ Check in</a>${closed ? '' : viewSwitch('board')}</div>
    ${closed ? '' : `<label class="boardfind">Search the board: name, phone, tag, machine, serial, problem, mechanic or PO<input id="boardq" type="search" autocomplete="off" placeholder="Type what you're looking for" value="${esc(app.cache.boardQ || '')}"></label><p id="boardqn" class="hint"></p>`}
    ${body}`);
  if (!closed) boardFilter();
}
// ---------- The repair board as a sheet: one row per machine, tap a cell to change it ----------
const PICKUP_OPT = { '': '', pickup: 'Pick up', deliver: 'Deliver', both: 'Pick up + deliver' };
function boardCols() {
  const W = w => `/work-orders/${w.id}`;
  const staff = (app.staff || []).filter(x => x.active !== false);
  const sel = (w, f, opts, cur, cls = '') => `<select class="sheetpick ${cls}" data-url="${W(w)}" data-f="${f}" aria-label="${f}">${Object.entries(opts).map(([k, v]) => `<option value="${esc(k)}" ${String(cur ?? '') === String(k) ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
  const people = Object.fromEntries([['', '(nobody)'], ...staff.map(x => [x.id, x.name])]);
  const statusOpts = Object.fromEntries(BOARD.map(k => [k, STAT[k][0]]));
  const C = (k, label, cell, sv, extra = {}) => ({ k, label, cell, sv, ...extra });
  const late = w => w.promised_on && w.promised_on < today() && w.status !== 'ready';
  return [
    C('tag', 'Tag', w => `<td class="rtagc"><a href="#/repair/${w.id}" class="tagchip" style="--hc:var(--c${STAT[w.status][1].slice(2)})" title="Open the repair">${esc(w.tag_label)}</a></td>`, w => (w.tag_prefix || '') + String(w.tag).padStart(5, '0')),
    C('status', 'Status', w => `<td class="rst ${STAT[w.status][1]}">${sel(w, 'status', statusOpts, w.status)}</td>`, w => BOARD.indexOf(w.status)),
    C('customer', 'Customer', w => `<td><a href="#/repairs/customer/${w.customer_id}"><b>${esc(w.customer_name)}</b></a></td>`, w => w.customer_name.toLowerCase()),
    C('phone', 'Phone', w => `<td style="white-space:nowrap">${w.customer_phone ? `<a href="tel:${esc(w.customer_phone)}">${esc(fmtPhone(w.customer_phone))}</a>` : ''}</td>`, w => w.customer_phone || ''),
    C('machine', 'Machine', w => `<td${edp(W(w), 'unit_text', 'text', w.unit_text)}>${esc(w.unit_text)}</td>`, w => w.unit_text.toLowerCase()),
    C('serial', 'Serial #', w => `<td${edp(W(w), 'serial', 'text', w.serial, true, 'mono')}>${esc(w.serial)}</td>`, w => w.serial),
    C('problem', 'Problem', w => `<td${edp(W(w), 'problem', 'text', w.problem)}>${esc(w.problem)}</td>`, w => w.problem.toLowerCase()),
    C('tech', 'Mechanic', w => `<td>${sel(w, 'tech_id', people, w.tech_id || '')}</td>`, w => (w.tech_name || 'zzz').toLowerCase()),
    C('days', 'Days in', w => { const d = daysSince(w.created_at); return `<td class="n">${d}</td>`; }, w => -new Date(w.created_at), { n: 1 }),
    C('promised', 'Promised', w => `<td${edp(W(w), 'promised_on', 'date', w.promised_on ? String(w.promised_on).slice(0, 10) : '', true, late(w) ? 'latecell' : '')}>${w.promised_on ? fmtDate(w.promised_on) : ''}</td>`, w => w.promised_on || '9999'),
    C('po', 'PO #', w => `<td${edp(W(w), 'po_number', 'text', w.po_number)}>${esc(w.po_number || '')}</td>`, w => w.po_number || ''),
    C('estfirst', 'Estimate first', w => `<td class="n"><input type="checkbox" class="sheetpick" data-url="${W(w)}" data-f="estimate_first" ${w.estimate_first ? 'checked' : ''} aria-label="Estimate first"></td>`, w => (w.estimate_first ? 0 : 1)),
    C('estimate', 'Estimate $', w => `<td${edp(W(w), 'estimate', 'text', w.estimate == null ? '' : w.estimate, true, 'n')}>${w.estimate == null ? '' : money(w.estimate)}</td>`, w => Number(w.estimate) || 0, { n: 1 }),
    C('pickup', 'Pickup / delivery', w => `<td>${sel(w, 'pickup', PICKUP_OPT, w.pickup || '')}</td>`, w => w.pickup || 'z'),
    C('sales', 'Salesperson', w => `<td>${sel(w, 'salesperson_id', people, w.salesperson_id || '')}</td>`, w => (w.salesperson_name || 'zzz').toLowerCase(), { off: true }),
    C('work', 'Work done', w => `<td${edp(W(w), 'work_done', 'text', w.work_done)}>${esc(w.work_done || '')}</td>`, w => (w.work_done || '').toLowerCase(), { off: true }),
    C('warranty', 'Warranty', w => `<td>${w.claim_count ? '<span class="chip c-g">Warranty</span>' : ''}</td>`, w => -w.claim_count, { off: true })
  ];
}
function boardSheet(wos) {
  const key = 'repair_board';
  const cols = boardCols();
  (app.cache.colDefs = app.cache.colDefs || {})[key] = cols;
  const shown = colsShown(key, cols);
  const so = app.cache.boardSort || { k: 'days', dir: 1 };
  const col = cols.find(c => c.k === so.k) || cols.find(c => c.k === 'days');
  const list = [...wos].sort((a, b) => { const x = col.sv(a), y = col.sv(b); return (x < y ? -1 : x > y ? 1 : 0) * so.dir; });
  const find = w => [w.tag_label, w.customer_name, w.unit_text, w.serial, w.problem, w.tech_name, w.po_number, fmtPhone(w.customer_phone || ''), w.customer_phone, '#' + w.number].filter(Boolean).join(' ').toLowerCase();
  const th = thCells(key, shown).replace(/<th data-k="([a-z_]+)"([^>]*)><span class="thl">([^<]*)<\/span>/g, (m, k, rest, label) => `<th data-k="${k}"${rest}><span class="thl">${label}${so.k === k ? (so.dir > 0 ? ' ▲' : ' ▼') : ''}</span>`);
  return `${colsPanel(key, cols)}
    <div class="statkey">${BOARD.map(k => `<span class="chip ${STAT[k][1]}">${STAT[k][0]} <b>${wos.filter(w => w.status === k).length}</b></span>`).join('')}</div>
    <div class="scroll"><table class="wtbl rsheet boardsheet ${colsFixed(key)}" data-colkey="${key}" data-sort="board" style="${colsWidth(key, shown, 0)}--sheethead:#2f6f3e" data-head="1"><thead><tr>${gearTh(key)}${th}</tr></thead><tbody>
      ${list.map((w, i) => `<tr class="${i % 2 ? 'alt' : ''}" data-find="${esc(find(w))}"><td class="noprint" style="box-shadow:inset 6px 0 0 var(--c${STAT[w.status][1].slice(2)})"></td>${shown.map(c => c.cell(w)).join('')}</tr>`).join('') || '<tr><td colspan="20" class="mut">No machines in the shop.</td></tr>'}
    </tbody></table></div>
    <p class="hint">Tap a cell to type in it, or pick from a pulldown; it saves when you press Enter or tap away, and goes in the repair's history. Tap a heading to sort by it. Tap the tag to open the repair. ⚙ chooses the columns.</p>`;
}
// Tap a heading to sort (a drag to move the column doesn't sort)
document.addEventListener('click', e => {
  const th = e.target.closest('table[data-sort=board] thead th[data-k]');
  if (!th || e.target.closest('.colgrip')) return;
  const so = app.cache.boardSort || { k: 'days', dir: 1 };
  app.cache.boardSort = { k: th.dataset.k, dir: so.k === th.dataset.k ? -so.dir : 1 };
  refresh();
});

// Filter the board as they type (cards that don't match are hidden)
function boardFilter() {
  const box = $('#boardq'); if (!box) return;
  const words = (app.cache.boardQ = box.value).toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0, all = 0;
  document.querySelectorAll('.board .card[data-find], .boardsheet tbody tr[data-find]').forEach(c => { all++; const hit = words.every(w => c.dataset.find.includes(w)); c.hidden = !hit; if (hit) shown++; });
  $('#boardqn').textContent = words.length ? `${shown} of ${all} machine${all === 1 ? '' : 's'} match.` : '';
}
document.addEventListener('input', e => { if (e.target.id === 'boardq') boardFilter(); });

// ---------- One repair ----------

async function pageRepair(id) {
  loading('#/repairs');
  const w = await GET('/work-orders/' + id);
  app.cache.wo = w;
  const st = STAT[w.status];
  const open = !['picked_up', 'cancelled'].includes(w.status);
  const techs = app.staff.filter(s => s.active !== false);
  const warrantyNow = w.warranty_until && w.warranty_until >= today();
  const partsTotal = w.lines.reduce((s, l) => s + l.qty * l.price, 0);
  const custTotal = w.lines.filter(l => !l.warranty).reduce((s, l) => s + l.qty * l.price, 0);
  frame('#/repairs', `
    <div class="bar"><h2><span class="big-tag ${st[1]}">${esc(w.tag_label)}</span>${esc(w.customer_name)}</h2>${pill(st)}</div>
    <p class="mut" style="margin-top:-6px">Repair #${w.number} · checked in ${fmtWhen(w.created_at)}${w.closed_at ? ' · closed ' + fmtWhen(w.closed_at) : ''}</p>
    ${machineExtrasText(w) ? `<p class="mxline">${machineExtrasText(w)}</p>` : ''}
    <div class="grid2">
      <div>
        <div class="panel"><h3>Where is it?</h3>
          <div class="status-btns">${Object.entries(STAT).filter(([k]) => k !== 'cancelled' && k !== 'picked_up').map(([k, m]) =>
            `<button class="${m[1]}" data-act="status" data-s="${k}" aria-pressed="${w.status === k}">${m[0]}</button>`).join('')}</div>
          ${open ? `<div class="acts" style="justify-content:flex-start">
            ${isCounter() ? '<button class="pri" data-act="checkout">Check out and take payment</button>' : ''}
            <a class="btnlink" href="#/order/new/${w.customer_id}" data-act="ordforwo" data-wo="${w.id}" data-cust="${w.customer_id}">Special order a part</a>
            <button data-act="pickup">Picked up (charged in Flyntlok)</button>
            ${isCounter() ? '<button data-act="cancelwo">Cancel repair</button>' : ''}</div>
            <p class="hint"><b>Check out</b> puts the parts and labor on a sale. Warranty lines are listed on the invoice with no price. When it's paid, the repair is marked picked up and tag ${esc(w.tag_label)} is free.</p>`
            : `<div class="note">${st[0]} ${fmtWhen(w.closed_at)}. <button class="sm" data-act="reopen">Reopen</button></div>`}
        </div>
        <form class="panel form" data-form="wo" style="margin-top:16px;max-width:none"><h3>Details</h3>
          <div class="row"><label>Machine<input name="unit_text" value="${esc(w.unit_text)}"></label><label>Serial number<input name="serial" value="${esc(w.serial)}" autocapitalize="characters"></label></div>
          ${machineExtrasHtml(w, w.unit_text, true)}
          <label>Problem the customer told us<textarea name="problem">${esc(w.problem)}</textarea></label>
          <label>Work done (prints on the invoice)<textarea name="work_done" rows="3" placeholder="e.g. Replaced deck belt and idler pulley, sharpened blades, changed oil and filter, test cut OK.">${esc(w.work_done || '')}</textarea></label>
          <div class="row" style="margin-top:10px">
            <label>Technician<select name="tech_id"><option value="">Nobody yet</option>${techs.map(s => `<option value="${s.id}" ${s.id === w.tech_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
            <label>Promised by<input type="date" name="promised_on" value="${esc(w.promised_on || '')}"></label>
            <label>Tag number<input name="tag" value="${esc(w.tag_label)}" maxlength="6" autocapitalize="characters" autocomplete="off"></label>
            <label>Estimate given ($)<input name="estimate" inputmode="decimal" value="${w.estimate ?? ''}"></label>
          </div>
          <div class="row" style="margin-top:10px">
            <label>Salesperson<select name="salesperson_id"><option value="">Nobody</option>${techs.map(s => `<option value="${s.id}" ${s.id === w.salesperson_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
            <label>Customer's PO number<input name="po_number" value="${esc(w.po_number || '')}" maxlength="60"></label>
            <label>Pickup and delivery<select name="pickup">${[['', 'Customer brings it and picks it up'], ...Object.entries(PICKUP_TXT)].map(([k, v]) => `<option value="${k}" ${(w.pickup || '') === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
          </div>
          <label>Pickup / delivery: where and when<input name="pickup_note" value="${esc(w.pickup_note || '')}" maxlength="300"></label>
          <label class="chk"><input type="checkbox" name="estimate_first" ${w.estimate_first ? 'checked' : ''}> Customer wants an estimate before we do the work</label>
          <button class="pri">Save details</button>
        </form>
        <div class="panel" style="margin-top:16px"><h3>Parts and labor</h3><div id="timerbox"></div>
          ${w.lines.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Price</th><th>Warranty</th><th></th></tr></thead><tbody>
            ${w.lines.map(l => `<tr><td>${l.kind === 'labor' ? 'Labor: ' : ''}${l.part_no ? `<span class="mono">${esc(l.part_no)}</span> ` : ''}${esc(l.description)}
                ${l.kind === 'labor' && l.clock_hours != null ? `<br><small class="${Number(l.clock_hours) !== Number(l.qty) ? 'billdiff' : 'mut'}">Billed <b>${l.qty} h</b> · actual <b>${l.clock_hours} h</b> on the clock</small>` : ''}</td>
              <td class="n">${l.kind === 'labor' && ['counter', 'manager', 'owner'].includes(app.me.role) && open ? `<input class="qty" inputmode="decimal" value="${l.qty}" data-act-change="billedhrs" data-id="${l.id}" aria-label="Billed hours" title="Billed hours">` : l.qty}</td><td class="n">${money(l.price)}</td>
              <td><label class="chk"><input type="checkbox" data-act="linewar" data-id="${l.id}" ${l.warranty ? 'checked' : ''}> Covered</label></td>
              <td>${l.from_timer && !isMgr() ? '<small class="mut">⏱ from timer</small>' : `<button class="sm" data-act="linedel" data-id="${l.id}" aria-label="Remove">Remove</button>`}</td></tr>`).join('')}
            </tbody></table></div>
            <p>Total ${money(partsTotal)}${partsTotal !== custTotal ? ` · customer pays ${money(custTotal)} · warranty ${money(partsTotal - custTotal)}` : ''}</p>` : '<p class="empty">Nothing added yet.</p>'}
          ${w.clock && w.clock.length ? `<div class="clocksum"><b>Mechanic time.</b> Actual on the clock: ${w.clock.map(x => `${esc(x.name)} <b>${x.hours ?? 0} h</b>${x.running ? ' (running)' : ''}`).join(' · ')}
            · total <b>${Math.round(w.clock.reduce((t, x) => t + (x.hours || 0), 0) * 10) / 10} h</b>. Billed: <b>${Math.round(w.lines.filter(l => l.kind === 'labor').reduce((t, l) => t + Number(l.qty), 0) * 100) / 100} h</b>.
            ${['counter', 'manager', 'owner'].includes(app.me.role) ? '<br><small>To bill a different amount than the clock (flat rate), change the hours on the labor line. The clock time stays as it ran.</small>' : ''}</div>` : ''}
          ${open ? '<div id="mpbox" class="mpbox"></div>' : ''}
          <form data-form="line" style="margin-top:10px">
            <div class="row"><label>Type<select name="kind"><option value="part">Part</option><option value="labor">Labor (hours)</option><option value="service">Service</option></select></label>
              <label>Part number<input name="part_no" data-partfind="list" autocomplete="off" autocapitalize="characters" placeholder="Scan or type"></label></div>
            ${partBox()}
            <div class="row"><label>Description<input name="description"></label><label>Qty or hours<input name="qty" inputmode="decimal" value="1"></label><label>Price each ($)<input name="price" inputmode="decimal"></label></div>
            <label class="chk"><input type="checkbox" name="warranty" ${warrantyNow ? 'checked' : ''}> Covered by warranty</label>
            <button>Add</button>
          </form>
        </div>
      </div>
      <div>
        <div class="panel"><h3>Customer</h3>
          <p style="margin:0"><a href="#/customer/${w.customer_id}"><b>${esc(w.customer_name)}</b></a><br>${esc(fmtPhone(w.customer_phone))}</p>
          <p>Wants to hear from us by: ${pill(CONTACT[w.contact_pref])}</p>
          ${w.unit_id ? `<p class="hint">Machine on file: ${esc([w.unit_brand, w.unit_model].filter(Boolean).join(' '))}${w.warranty_until ? ` · warranty ${warrantyNow ? 'until' : 'ended'} ${fmtDate(w.warranty_until)}` : ''}</p>` : ''}
          ${warrantyNow ? '<div class="warn c-g">This machine is still under warranty.</div>' : ''}
          <div class="acts" style="justify-content:flex-start"><button data-act="printwo">Print repair ticket</button><button data-act="sendwo">Email or text (PDF)</button>
          ${w.claims.length ? w.claims.map(k => `<a class="btnlink" href="#/claim/${k.id}">Claim W-${k.number} · ${CLAIM[k.status][0]}</a>`).join('') : '<button data-act="newclaim">Start a warranty claim</button>'}</div>
        </div>
        <div class="panel" style="margin-top:16px"><h3>Notes and history</h3>
          <form data-form="note"><label>Add a note<textarea name="text" placeholder="What you found, what you told the customer…"></textarea></label><button style="margin-top:8px">Save note</button></form>
          <ul class="timeline" style="margin-top:14px">${w.events.map(e => `<li class="${e.kind === 'status' ? 'status' : ''}">${esc(e.text)}<small>${esc(e.staff_name || '')} · ${fmtWhen(e.created_at)}</small></li>`).join('')}</ul>
        </div>
      </div>
    </div>`);  if (open) loadTimerBox(w.id);
  if (open && !isSawText(w.unit_text)) loadModelParts('#mpbox', [w.unit_brand, w.unit_text].filter(Boolean).join(' '), 'repair');
}

// ---------- Check in ----------

async function pageCheckin(customerId) {
  loading('#/checkin');
  let c = null;
  if (customerId) c = await GET('/customers/' + customerId);
  app.cache.checkin = { c };
  setTimeout(() => custAlert(c), 0);
  const techs = app.staff.filter(s => s.active !== false);
  frame('#/checkin', `<div class="bar"><h2>Check in a repair</h2></div>
    <form class="form" data-form="checkin">
      <fieldset><legend>1. Customer</legend>
        ${c ? `<p style="margin:0"><b>${esc(c.name)}</b> · ${esc(c.phones.map(p => fmtPhone(p.phone)).join(', '))} ${pill(CONTACT[c.contact_pref])}
          <a href="#/checkin" class="sm">Change</a></p>${agWarn(c)}`
          : `<label>Phone number or name<input id="csearch" data-act-input="csearch" autocomplete="off" placeholder="Start typing…"></label>
             <div id="cresults" class="pick"></div>
             <p class="hint">Not found? <a href="#/customer/new">Add a new customer</a> first.</p>`}
      </fieldset>
      ${c ? `<fieldset><legend>2. Machine</legend>
        ${c.units.length ? `<label>Pick a machine on file<select name="unit_id" data-act-change="unitpick"><option value="">Not listed: type it below</option>
          ${c.units.map(u => `<option value="${u.id}">${esc([u.brand, u.model || u.description].filter(Boolean).join(' '))}${u.serial ? ' · ' + esc(u.serial) : ''}</option>`).join('')}</select></label>` : ''}
        <div id="newunit"><div class="row" style="margin-top:10px"><label>Brand<input name="brand" list="brands" data-act-input="mpbrand"></label><label>Model or description<input name="unit_text" placeholder="e.g. Toro TimeCutter 50 in" data-act-input="mxguess"></label></div>
          <label class="chk"><input type="checkbox" name="save_unit" checked> Save this machine to the customer's file</label></div>
        <datalist id="brands">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
        <div class="row" style="margin-top:10px"><label>Serial number <span class="req">(required, NA if none)</span><input name="serial" id="cserial" autocapitalize="characters" required placeholder="Serial number, or NA" data-act-input="serialcheck"></label></div>
        <div id="serialmsg"></div>
        <h4 style="margin:14px 0 4px">Chainsaw bar, batteries and hours</h4>
        <div id="mxbox">${machineExtrasHtml({})}</div>
        <div id="mpbox" class="mpbox"></div>
      </fieldset>
      <fieldset><legend>3. Tag and problem</legend>
        <div class="row"><div><label for="tagin">Tag number on the machine</label>
            <div class="tagrow"><label class="ytog" title="Y tag"><input type="checkbox" name="tag_y" data-act-change="tagcheck"><span>Y-</span></label>
            <input id="tagin" class="tagin" name="tag" inputmode="numeric" maxlength="6" value="" placeholder="0000" autocomplete="off" data-act-input="tagcheck" required></div></div>
          <div><p class="hint">Type the number from the paper tag you put on the machine. <b>Y tag?</b> Tap <b>Y-</b> first, so it reads Y-1234. The app checks that the tag isn't already on another repair.</p><p id="tagmsg" class="tagok"></p></div></div>
        <label>What's wrong? (what the customer said)<textarea name="problem" required></textarea></label>
        <div class="row" style="margin-top:10px">
          <label>Technician<select name="tech_id"><option value="">Assign later</option>${techs.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label>
          <label>Promised by<input type="date" name="promised_on" min="${today()}"></label></div>
        <div class="row" style="margin-top:10px">
          <label>Salesperson (wrote it up)<select name="salesperson_id">${techs.map(s => `<option value="${s.id}" ${s.id === app.me.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
          <label>Customer's PO number (if they gave one)<input name="po_number" maxlength="60" placeholder="PO"></label></div>
      </fieldset>
      <fieldset><legend>4. Estimate, pickup and delivery</legend>
        <div class="row" style="align-items:end"><label class="chk estchk"><input type="checkbox" name="estimate_first" data-act-change="estfirst"> Customer wants an estimate before we do the work</label>
          <label>Estimate given ($)<input name="estimate" inputmode="decimal" placeholder="If you already know it"></label></div>
        <div class="row" style="margin-top:10px"><label>Pickup and delivery<select name="pickup" data-act-change="pickupsel">
            <option value="">Customer brings it and picks it up</option><option value="pickup">We pick it up</option><option value="deliver">We deliver it back</option><option value="both">We pick it up and deliver it back</option></select></label>
          <label id="pickupnote" hidden>Where and when (address, gate code, best day)<input name="pickup_note" maxlength="300"></label></div>
      </fieldset>
      <div id="serialok" hidden><label class="chk c-r" style="padding:10px;border-radius:10px"><input type="checkbox" name="serial_ok"> I checked the serial number. Go ahead anyway./label></div>
      <p class="err" id="err"></p>
      <button class="pri" style="min-height:60px;font-size:19px">Check it in</button> <label class="chk" style="display:inline-flex"><input type="checkbox" name="print" checked> Print the repair ticket</label>` : ''}
    </form>`);
  if (!c) $('#csearch').focus();
}

function agWarn(c) {
  if (c.ag_status === 'expired') return `<div class="warn c-r"><b>Ag/Timber card expired ${fmtDate(c.ag_expires)}.</b> Ask for the new card and update their file.</div>`;
  if (c.ag_status === 'soon') return `<div class="warn c-y">Ag/Timber card expires ${fmtDate(c.ag_expires)}. Ask for the new one.</div>`;
  if (c.ag_status === 'nodate') return '<div class="warn c-o">Ag/Timber number on file with no expiration date. Check the card and add the date.</div>';
  return '';
}

let searchT;

// Repair search on the home screen. Runs as you type (go = false) and when
// Find is tapped (go = true, which opens a single clear match).
let findSeq = 0;
async function findRepairs(qv, go) {
  const out = $('#wofind'), help = $('.findhelp');
  if (!out) return;
  const my = ++findSeq;
  if (qv.length < 2 && !(go && qv)) { out.innerHTML = ''; if (help) help.hidden = false; if ($('.backbar')) $('.backbar').hidden = true; return; }
  try {
    const [list, custs] = await Promise.all([
      GET('/work-orders?which=search&q=' + encodeURIComponent(qv)),
      GET('/customers?q=' + encodeURIComponent(qv))
    ]);
    if (my !== findSeq || !document.contains(out)) return; // a newer search already started
    const open = list.filter(w => !['picked_up', 'cancelled'].includes(w.status));
    const closedList = list.filter(w => ['picked_up', 'cancelled'].includes(w.status));
    const owners = [...new Set(open.map(w => w.customer_id))];
    const want = tagFrom(qv, false);
    const tagHit = want && open.find(w => (w.tag_prefix || '') + w.tag === want);
    // One customer for this search (a tag points at its repair's customer)
    const custById = new Map(custs.map(c => [c.id, c]));
    const one = tagHit ? tagHit.customer_id : owners.length === 1 && (!custs.length || custById.has(owners[0])) && custs.length <= 1 ? owners[0] : custs.length === 1 ? custs[0].id : null;
    if (go) {
      if (tagHit) { location.hash = '#/repair/' + tagHit.id; return; }
      if (one) { openCustChoice(one); return; }
    }
    if (help) help.hidden = true;
    const row = w => `<a class="${STAT[w.status][1]}" href="#/repair/${w.id}"><b>Tag ${esc(w.tag_label)} · ${esc(w.customer_name)}</b><span>${esc(fmtPhone(w.customer_phone))} · ${esc(w.unit_text)}${w.serial ? ' · ' + esc(w.serial) : ''} · ${fmtDate(w.created_at)}</span>${pill(STAT[w.status])}</a>`;
    const inShop = id => open.filter(w => w.customer_id === id).length;
    const custCard = c => `<a class="custpick ${CONTACT[c.contact_pref][1]}" href="#" data-act="findcust" data-id="${c.id}"><b>${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}</b>
      <span>${esc(c.phones.map(x => fmtPhone(x.phone)).join(' · '))}${inShop(c.id) ? ` · <b>${inShop(c.id)}</b> in the shop` : ''}</span>${c.ag_status === 'expired' ? pill(AG.expired) : ''}<span class="btnlink pri" style="min-height:40px">Open</span></a>`;
    let html = '';
    if (tagHit) html += `<p class="hint" style="margin:0 0 6px"><b>Tag ${esc(tagHit.tag_label)}</b>: tap it to open the repair, or tap <b>Find</b>.</p><div class="list" style="margin-bottom:10px">${row(tagHit)}</div>`;
    // Customers from repairs that matched (serial, machine, tag) who are not in the name/phone matches
    const extra = owners.filter(id => !custById.has(id)).map(id => { const w = open.find(x => x.customer_id === id); return { id, name: w.customer_name, company: '', contact_pref: 'call', phones: w.customer_phone ? [{ phone: w.customer_phone }] : [] }; });
    const all = [...custs, ...extra];
    if (all.length) {
      html += `<p class="hint" style="margin:0 0 6px"><b>${all.length === 1 ? 'Customer found.' : `${all.length}${custs.length === 50 ? '+' : ''} customers match.`}</b> Tap the customer, then pick <b>Repairs</b> or <b>Sales</b>.</p><div class="list">${all.slice(0, 10).map(custCard).join('')}</div>`;
      if (!tagHit && open.length && !custs.length) html += `<p class="hint" style="margin:12px 0 0"><b>Repairs that match:</b></p><div class="list">${open.map(row).join('')}</div>`;
    } else if (list.length) {
      html += `<div class="list">${list.map(row).join('')}</div>`;
    } else {
      html = `<p class="empty">Nobody found for "${esc(qv)}". New customer? <a href="#/customer/new">Add them</a>.</p>`;
    }
    out.innerHTML = html;
    if ($('.backbar')) $('.backbar').hidden = false;
  } catch (e) { oops(e); }
}
// At a glance: what this customer has going on, as color-coded boxes that open the right list
function glanceHtml(g, c) {
  if (!g) return '';
  const room = g.credit_limit != null ? g.credit_limit - g.owed : null;
  const box = (n, label, sub, cls, href) => `<a class="glance ${n ? cls : 'c-n zero'}" href="${href}"><b>${n}</b><span>${label}</span>${sub ? `<small>${sub}</small>` : ''}</a>`;
  return `<div class="glancebar">
    ${box(g.open_sales, 'Open sales', 'not finished', 'c-g', `#/customer/${c.id}`)}
    ${box(g.open_orders, 'Sales orders', g.orders_fillable ? `<b>${g.orders_fillable}</b> ready to fill` : '', 'c-b', `#/customer/${c.id}`)}
    ${box(g.open_estimates, 'Estimates', 'still good', 'c-y', `#/customer/${c.id}`)}
    ${box(g.parts_in, 'Parts in', 'call the customer', 'c-k', '#/orders')}
    ${box(g.parts_ordered, 'Parts on order', '', 'c-k', '#/orders')}
    ${box(g.repairs_open, 'Work orders', g.repairs_ready ? `<b>${g.repairs_ready}</b> ready for pickup` : 'in the shop', 'c-y', `#/repairs/customer/${c.id}`)}
    <a class="glance ${g.past_due > 0 ? 'c-r' : g.owed > 0 ? 'c-o' : 'c-n zero'}" href="#/owed"><b>${money(g.past_due)}</b><span>Past due</span><small>over 30 days · owes ${money(g.owed)} in all</small></a>
    <a class="glance ${room == null ? 'c-n zero' : room <= 0 ? 'c-r' : 'c-g'}" href="#/customer/${c.id}"><b>${g.credit_limit == null ? 'None' : money(g.credit_limit)}</b><span>Credit limit</span><small>${room == null ? 'no limit set' : room < 0 ? `over by ${money(-room)}` : `${money(room)} left`}</small></a>
  </div>`;
}

// Customer picked on the home screen: two big tiles, Repairs or Sales
async function openCustChoice(cid) {
  const my = ++findSeq;
  let d;
  let g = null;
  try { [d, g] = await Promise.all([custBoardData(cid), isCounter() ? GET(`/customers/${cid}/glance`).catch(() => null) : null]); } catch (e) { return oops(e); }
  if (my !== findSeq) return;
  app.cache.glance = g;
  app.cache.boardCust = d.c;
  app.cache.findData = d;
  if (!isCounter()) return showCustView('repairs'); // techs go straight to repairs
  const c = d.c;
  app.alertSeen = app.alertSeen || {};
  app.alertSeen[c.id + '@' + location.hash] = true; // the note shows in this box instead
  document.querySelector('.alertpop')?.remove();
  const el = document.createElement('div');
  el.className = 'alertpop choicepop';
  el.innerHTML = `<div class="choicebox" role="dialog" aria-modal="true" aria-labelledby="choiceh">
    <button class="sm closex" data-act="alertclose" aria-label="Close">✕</button>
    <h2 id="choiceh">${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}</h2>
    <p class="mut" style="margin:-4px 0 12px">${esc(c.phones.map(p => fmtPhone(p.phone)).join(' · '))}</p>
    ${c.alert_note ? `<div class="alerttext sm" style="margin-bottom:14px"><b>Note:</b> ${esc(c.alert_note)}</div>` : ''}
    ${glanceHtml(g, c)}
    <div class="choicetiles">
      <button class="big c-y" data-act="custview" data-v="repairs">Repairs<small><b>${d.mine.length}</b> machine${d.mine.length === 1 ? '' : 's'} in the shop${d.myOrders.length ? ` · <b>${d.myOrders.length}</b> special order${d.myOrders.length === 1 ? '' : 's'}` : ''}</small></button>
      <button class="big c-g" data-act="custview" data-v="sales">Sales<small>New sale, estimate, what they bought${c.account_owed > 0 ? ` · owes <b>${money(c.account_owed)}</b>` : ''}</small></button>
    </div></div>`;
  document.body.append(el);
  el.querySelector('.big').focus();
}
async function showCustView(v) {
  ACT.alertclose();
  const out = $('#wofind'), d = app.cache.findData;
  if (!out || !d) return;
  $('.findhelp') && ($('.findhelp').hidden = true);
  const c = d.c;
  const tabs = isCounter() ? `<div class="subnav" style="margin:0 0 10px"><a href="#" data-act="custview" data-v="repairs" ${v === 'repairs' ? 'aria-current="page"' : ''}>Repairs</a><a href="#" data-act="custview" data-v="sales" ${v === 'sales' ? 'aria-current="page"' : ''}>Sales</a></div>` : '';
  if ($('.backbar')) $('.backbar').hidden = false;
  if (v === 'repairs') { out.innerHTML = tabs + custBoardHtml(d, null, true); return; }
  out.innerHTML = tabs + `<div class="custboard inline"><p class="empty">Loading…</p></div>`;
  try {
    const sales = await GET('/sales?which=customer&customer_id=' + c.id);
    if (!document.contains(out)) return;
    const openList = sales.filter(s => s.status === 'open');
    const done = sales.filter(s => s.status !== 'open');
    out.innerHTML = tabs + `<div class="custboard inline">
      <div class="bar" style="margin:0 0 4px"><h3 style="margin:0">${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}</h3>${pill(CONTACT[c.contact_pref])}${c.ag_status && AG[c.ag_status] ? pill(AG[c.ag_status]) : ''}</div>
      <div class="acts" style="justify-content:flex-start;margin:6px 0 12px">
        <button class="pri" data-act="newsale" data-cust="${c.id}" style="min-height:56px;font-size:18px">+ New sale</button>
        <button class="c-y" data-act="newsale" data-kind="estimate" data-cust="${c.id}">+ Estimate</button>
        <button class="c-b" data-act="newsale" data-kind="order" data-cust="${c.id}">+ Sales order</button>
        <a class="btnlink" href="#/order/new/${c.id}" style="background:var(--ck);color:#fff;border-color:var(--ck)">+ Special order</a>
        <a class="btnlink" href="#/customer/${c.id}">Customer page</a><a class="btnlink" href="#/bought/${c.id}">Sales report: what they bought</a></div>
      ${glanceHtml(app.cache.glance, c)}
      ${c.account_owed > 0 ? `<div class="warn c-o"><b>Owes ${money(c.account_owed)} on account</b>${c.credit_limit !== null ? ` · credit limit ${money(c.credit_limit)}` : ''}. <a href="#/owed">See charges</a></div>` : ''}
      ${agWarn(c)}
      ${openList.length ? `<h3>Not finished · estimates · sales orders</h3><div class="list" style="margin:6px 0 14px">${openList.map(saleRow).join('')}</div>` : ''}
      <h3>What they bought</h3><div class="list" style="margin-top:6px">${done.slice(0, 15).map(saleRow).join('') || '<p class="empty">No sales yet.</p>'}</div>
      ${done.length > 15 ? `<p class="hint"><a href="#/customer/${c.id}">See all ${done.length} on the customer page</a></p>` : ''}
    </div>`;
  } catch (e) { oops(e); }
}
function customerSearch(input, targetSel, linkFn) {
  clearTimeout(searchT);
  const qv = input.value.trim();
  searchT = setTimeout(async () => {
    if (qv.length < 2) { $(targetSel).innerHTML = ''; return; }
    try {
      const list = await GET('/customers?q=' + encodeURIComponent(qv));
      if (input.value.trim() !== qv) return;
      $(targetSel).innerHTML = list.length ? list.map(c => `<div><p><b>${esc(c.name)}</b>${c.company ? ' · ' + esc(c.company) : ''}<small>${esc(c.phones.map(p => fmtPhone(p.phone)).join(' · '))}${c.ag_status === 'expired' ? ' · <span style="color:var(--cr)">Ag/Timber expired</span>' : ''}</small></p>${linkFn(c)}</div>`).join('')
        : '<p class="empty">No customer found.</p>';
    } catch (e) { oops(e); }
  }, 250);
}

// ---------- Customers ----------

async function pageCustomers() {
  loading('#/customers');
  const recent = await GET('/customers');
  frame('#/customers', `<div class="bar"><h2>Customers</h2>${isCounter() ? '<a class="btnlink" href="#/customer/new" style="background:var(--y);color:#fff;border-color:var(--y)">+ New customer</a>' : ''}</div>
    <label>Search by phone number, name, company, email or serial number<input id="cs" data-act-input="clist" autocomplete="off"></label>
    <div id="clist" class="list" style="margin-top:14px">${custRows(recent)}</div>`);
  $('#cs').focus();
}
const custRows = list => list.map(c => `<a class="${c.ag_status === 'expired' ? 'c-r' : CONTACT[c.contact_pref][1]}" href="#/customer/${c.id}"><b>${esc(c.name)}${c.company ? ' · ' + esc(c.company) : ''}</b>
  <span>${esc(c.phones.map(p => fmtPhone(p.phone)).join(' · '))}</span>${c.ag_status && AG[c.ag_status] ? pill(AG[c.ag_status]) : ''}</a>`).join('') || '<p class="empty">No customers found.</p>';

async function pageCustomer(id) {
  loading('#/customers');
  const c = await GET('/customers/' + id);
  app.cache.cust = c;
  const ag = AG[c.ag_status];
  frame('#/customers', `<div class="bar"><h2>${esc(c.name)}</h2>${pill(CONTACT[c.contact_pref])}${ag ? pill(ag) : ''}
      ${isCounter() ? `<a class="btnlink" href="#/customer/${c.id}/edit">Edit</a>` : ''}<a class="btnlink" href="#/checkin/${c.id}" style="background:var(--y);color:#fff;border-color:var(--y)">Check in a repair</a></div>
    ${agWarn(c)}
    <div class="grid2"><div>
      <div id="custglance"></div>
      ${custTopPanels(c)}
      <div class="panel" style="margin-top:16px"><h3>Contact</h3>
        <dl class="sum">${c.phones.map((p, i) => `<dt>${esc(p.label)}${i === 0 ? ' (account #)' : ''}</dt><dd><a href="tel:${p.phone}">${fmtPhone(p.phone)}</a></dd>`).join('')}
        ${c.company ? `<dt>Company</dt><dd>${esc(c.company)}</dd>` : ''}${c.email ? `<dt>Email</dt><dd>${esc(c.email)}</dd>` : ''}${c.address ? `<dt>Address</dt><dd>${esc(c.address)}</dd>` : ''}</dl>
        <p style="margin:8px 0 0">Receipts and invoices: ${rcptPills(c)}</p>
        <p style="margin:6px 0 0">Monthly statement: ${stmtPills(c)}</p>
        ${c.notes ? `<div class="note">${esc(c.notes)}</div>` : ''}
      </div>
      <div class="panel" style="margin-top:16px"><h3>Ag/Timber exemption</h3>
        ${c.ag_number || c.ag_expires ? `<p>Number <b class="mono">${esc(c.ag_number || 'not entered')}</b> · expires <b>${c.ag_expires ? fmtDate(c.ag_expires) : 'not entered'}</b></p>` : '<p class="empty">No Ag/Timber card on file.</p>'}
        ${c.has_ag_doc ? (c.ag_doc_type === 'application/pdf'
          ? `<p><a class="btnlink" href="/api/customers/${c.id}/ag-doc" target="_blank" rel="noopener">Open the card (PDF)</a></p>`
          : `<a href="/api/customers/${c.id}/ag-doc" target="_blank" rel="noopener"><img class="docimg" src="/api/customers/${c.id}/ag-doc?t=${Date.parse(c.updated_at)}" alt="Ag/Timber card"></a>`) : ''}
        ${isCounter() ? `<div class="acts" style="justify-content:flex-start">
          <label class="btnlink" style="cursor:pointer">${c.has_ag_doc ? 'Replace' : 'Add'} photo or PDF of the card<input type="file" accept="image/*,application/pdf" data-act-change="agdoc" hidden></label>
          ${c.has_ag_doc ? `<a class="btnlink" href="/api/customers/${c.id}/ag-doc?download=1">Download</a><button data-act="agdel">Remove picture</button>` : ''}
          <a class="btnlink" href="#/customer/${c.id}/edit">Change number or date</a></div>` : ''}
      </div>
    </div><div>
      <div class="panel"><h3>Equipment</h3>
        ${c.units.length ? `<div class="list">${c.units.map(u => {
          const war = u.warranty_until ? (u.warranty_until >= today() ? ['Under warranty until ' + fmtDate(u.warranty_until), 'c-g'] : ['Warranty ended ' + fmtDate(u.warranty_until), 'c-n']) : null;
          return `<a href="#" data-act="unitedit" data-id="${u.id}" class="${war ? war[1] : ''}"><b>${esc([u.brand, u.model || u.description].filter(Boolean).join(' ') || 'Machine')}</b><span>${u.serial ? 'Serial ' + esc(u.serial) : 'No serial'}${u.purchased_on ? ' · bought ' + fmtDate(u.purchased_on) : ''}</span>${war ? pill(war) : ''}</a>${unitOwnerHtml(u)}`;
        }).join('')}</div>` : '<p class="empty">No equipment on file.</p>'}
        ${c.sold_units && c.sold_units.length ? `<p class="hint" style="margin-bottom:0"><b>Sold to someone else:</b> ${c.sold_units.map(x => `${esc([x.brand, x.model || x.description].filter(Boolean).join(' '))}${x.serial ? ' (' + esc(x.serial) + ')' : ''} to <a href="#/customer/${x.to_customer}">${esc(x.to_name || 'new owner')}</a> ${fmtDate(x.transferred_on)}`).join(' · ')}</p>` : ''}
        <div id="unitform"></div>
        <div class="acts" style="justify-content:flex-start"><button data-act="unitedit" data-id="">+ Add equipment</button></div>
      </div>
      <div id="custorders"></div>
      <div id="custsales"></div>
      <div id="custold"></div>
      <div class="panel" style="margin-top:16px"><h3>Repairs</h3>
        ${c.repairs.length ? `<div class="list">${c.repairs.map(w => `<a class="${STAT[w.status][1]}" href="#/repair/${w.id}"><b>#${w.number} · tag ${esc(w.tag_label)}</b><span>${esc(w.unit_text)} · ${fmtDate(w.created_at)}</span>${pill(STAT[w.status])}</a>`).join('')}</div>` : '<p class="empty">No repairs yet.</p>'}
      </div>
      ${c.claims.length ? `<div class="panel" style="margin-top:16px"><h3>Warranty claims</h3><div class="list">${c.claims.map(k => `<a class="${CLAIM[k.status][1]}" href="#/claim/${k.id}"><b>W-${k.number} · ${esc(k.brand)} ${esc(k.model)}</b>${pill(CLAIM[k.status])}</a>`).join('')}</div></div>` : ''}
    </div></div>`);
  if (isCounter()) GET(`/customers/${c.id}/glance`).then(g => { const b = $('#custglance'); if (b) b.innerHTML = glanceHtml(g, c); }).catch(() => {});
  customerSalesPanel(c);
  customerOldPanel(c);
  custAlert(c);
  customerOrdersPanel(c);
}

function unitForm(u) {
  u = u || {};
  return `<form class="form" data-form="unit" data-id="${u.id || ''}" style="margin-top:14px;max-width:none"><fieldset><legend>${u.id ? 'Edit machine' : 'Add a machine'}</legend>
    <div class="row"><label>Brand<input name="brand" list="brands2" value="${esc(u.brand)}"></label><label>Model<input name="model" value="${esc(u.model)}"></label></div>
    <div class="row"><label>Description<input name="description" value="${esc(u.description)}" placeholder="e.g. 50 in zero-turn"></label><label>Serial number<input name="serial" value="${esc(u.serial)}" autocapitalize="characters"></label></div>
    <div class="row"><label>Date bought<input type="date" name="purchased_on" value="${esc(u.purchased_on || '')}"></label><label>Warranty until<input type="date" name="warranty_until" value="${esc(u.warranty_until || '')}"></label></div>
    <label>Notes<textarea name="notes">${esc(u.notes)}</textarea></label>
    <datalist id="brands2">${BRANDS.map(b => `<option value="${b}">`).join('')}</datalist>
    <div class="acts"><button type="button" data-act="unitcancel">Cancel</button><button class="pri">Save machine</button></div></fieldset></form>
    ${u.id && isCounter() ? `<div class="xferbox"><h4 style="margin:0 0 6px">Sold it to someone else?</h4>
      <p class="hint" style="margin-top:0">Move this machine to the new owner. Its past repairs stay in this customer's file.</p>
      <div class="row"><label>Find the new owner (name, phone)<input id="xferq" data-act-input="xfersearch" autocomplete="off" placeholder="Type a name or phone"></label>
        <label>Date they bought it<input type="date" id="xferdate" value="${today()}"></label></div>
      <label>Note (optional)<input id="xfernote" placeholder="e.g. Sold privately, new owner checked it in"></label>
      <div id="xferres" class="pick"></div>
      <p class="hint">No file yet for the new owner? <a href="#/customer/new">Add the customer</a> first, then come back.</p></div>` : ''}`;
}

function unitOwnerHtml(u) {
  const t = (u.transfers || []).slice(-1)[0];
  return t ? `<small class="xferline">Came from ${t.from_id ? `<a href="#/customer/${t.from_id}">${esc(t.from || 'previous owner')}</a>` : esc(t.from || 'previous owner')} · ${fmtDate(t.on)}${u.earlier_repairs ? ` · ${u.earlier_repairs.length} earlier repair${u.earlier_repairs.length === 1 ? '' : 's'}: ${u.earlier_repairs.slice(0, 4).map(w => `<a href="#/repair/${w.id}">#${w.number}</a>`).join(' ')}` : ''}</small>` : '';
}

function pageCustomerEdit(id) {
  const c = id ? app.cache.cust && app.cache.cust.id === id ? app.cache.cust : null : null;
  if (id && !c) return GET('/customers/' + id).then(x => { app.cache.cust = x; pageCustomerEdit(id); });
  if (!isCounter()) { location.hash = id ? '#/customer/' + id : '#/customers'; return; }
  const sd = app.settings.statement_defaults || { print: true };
  const rd = app.settings.receipt_defaults || { print: true };
  const v = c || { phones: [], contact_pref: 'text', stmt_print: !!sd.print, stmt_text: !!sd.text, stmt_email: !!sd.email, rcpt_print: !!rd.print, rcpt_text: !!rd.text, rcpt_email: !!rd.email };
  const ph = [0, 1, 2].map(i => v.phones[i] || { phone: '', label: ['Cell', 'Work', 'Home'][i] });
  frame('#/customers', `<div class="bar"><h2>${c ? 'Edit ' + esc(c.name) : 'New customer'}</h2></div>
    <form class="form" data-form="cust" data-id="${c ? c.id : ''}">
      <fieldset><legend>Name</legend><div class="row"><label>Customer name<input name="name" required value="${esc(v.name)}" autocomplete="off"></label><label>Company (optional)<input name="company" value="${esc(v.company)}"></label></div></fieldset>
      <fieldset><legend>Phone numbers</legend><p class="hint" style="margin-top:0">The first number is their account number. Up to 3.</p>
        ${ph.map((p, i) => `<div class="row"><label>Phone ${i + 1}${i === 0 ? ' (required)' : ''}<input name="phone${i}" type="tel" inputmode="tel" value="${esc(fmtPhone(p.phone))}" ${i === 0 ? 'required' : ''}></label>
          <label>Type<select name="label${i}">${['Cell', 'Work', 'Home', 'Other'].map(l => `<option ${l === p.label ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>`).join('')}
      </fieldset>
      <fieldset><legend>How do they want to hear from us?</legend>
        <div class="status-btns">${Object.entries(CONTACT).map(([k, m]) => `<label class="chk ${m[1]}" style="background:var(--ct);border-radius:10px;padding:6px 12px;color:var(--ink)"><input type="radio" name="contact_pref" value="${k}" ${v.contact_pref === k ? 'checked' : ''}> ${m[0]}</label>`).join('')}</div>
        <div class="row" style="margin-top:12px"><label>Email<input name="email" type="email" value="${esc(v.email)}" autocapitalize="off"></label><label>Address<input name="address" value="${esc(v.address)}"></label></div>
      </fieldset>
      <fieldset><legend>Receipts and invoices</legend>
        <p class="hint" style="margin-top:0">Tick how they get receipts (paid sales) and invoices (charged to their account). More than one is fine.</p>
        ${checkRow(RCPT, 'rcpt_', { print: v.rcpt_print, text: v.rcpt_text, email: v.rcpt_email })}
      </fieldset>
      <fieldset><legend>Monthly statement (charge accounts)</legend>
        <p class="hint" style="margin-top:0">Tick how their statement goes out on the 1st. More than one is fine.</p>
        <div class="status-btns">${Object.entries(STMT).map(([k, m]) => `<label class="chk ${m[1]} radiobtn"><input type="checkbox" name="stmt_${k}" ${v['stmt_' + k] ? 'checked' : ''}> ${m[0]}</label>`).join('')}</div>
      </fieldset>
      <fieldset><legend>Ag/Timber exemption</legend>
        <div class="row"><label>Ag/Timber number<input name="ag_number" value="${esc(v.ag_number)}" autocapitalize="characters"></label><label>Expires<input type="date" name="ag_expires" value="${esc(v.ag_expires || '')}"></label></div>
        <p class="hint">Add a photo or PDF of the card from the customer page after saving.</p>
      </fieldset>
      <fieldset><legend>Notes</legend><textarea name="notes">${esc(v.notes)}</textarea></fieldset>
      <p class="err" id="err"></p>
      <div class="acts" style="justify-content:flex-start"><button class="pri">Save customer</button><a class="btnlink" href="${c ? '#/customer/' + c.id : '#/customers'}">Cancel</a></div>
    </form>`);
}

// Photos are shrunk before sending so they upload fast on shop Wi-Fi
function readDoc(file) {
  return new Promise((resolve, reject) => {
    if (file.type === 'application/pdf') {
      if (file.size > 5 * 1024 * 1024) return reject(new Error('That PDF is over 5 MB.'));
      const fr = new FileReader();
      fr.onload = () => resolve({ type: 'application/pdf', data: String(fr.result).split(',')[1] });
      fr.onerror = () => reject(new Error('Could not read the file.'));
      return fr.readAsDataURL(file);
    }
    if (!file.type.startsWith('image/')) return reject(new Error('Use a photo or a PDF.'));
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const s = Math.min(1, 1600 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url);
      resolve({ type: 'image/jpeg', data: cv.toDataURL('image/jpeg', 0.78).split(',')[1] });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open that picture. Try taking it again.')); };
    img.src = url;
  });
}

// ---------- Warranty claims ----------

async function pageClaims(filter) {
  loading('#/warranty');
  const all = await GET('/claims');
  const counts = Object.fromEntries(Object.keys(CLAIM).map(k => [k, all.filter(c => c.status === k)]));
  const list = filter && CLAIM[filter] ? counts[filter] : all;
  frame('#/warranty', `<div class="bar"><h2>Warranty claims</h2></div>
    <div class="stats">${Object.entries(CLAIM).map(([k, m]) => `<a class="stat ${m[1]}" href="#/warranty/${filter === k ? '' : k}" aria-pressed="${filter === k}" style="text-decoration:none"><span>${m[0]}</span><b>${counts[k].length}</b><small>${money(counts[k].reduce((s, c) => s + Number(k === 'paid' ? c.paid_amount ?? c.amount : c.amount), 0))}</small></a>`).join('')}</div>
    <p class="hint">Start a claim from a repair so the parts and hours fill in. Claims are filed on each manufacturer's website; open a claim to copy each field.</p>
    <div class="list" style="margin-top:12px">${list.map(k => `<a class="${CLAIM[k.status][1]}" href="#/claim/${k.id}"><b>W-${k.number} · ${esc(k.customer_name || '')}</b><span>${esc(k.brand)} ${esc(k.model)}${k.serial ? ' · ' + esc(k.serial) : ''}${k.wo_tag ? ' · tag ' + k.wo_tag : ''}</span><span>${money(k.amount)}</span>${pill(CLAIM[k.status])}</a>`).join('') || '<p class="empty">No claims here.</p>'}</div>`);
}

async function pageClaim(id) {
  loading('#/warranty');
  const k = await GET('/claims/' + id);
  app.cache.claim = k;
  const site = (app.settings.warranty_sites || {})[k.brand];
  const brands = [...new Set([...Object.keys(app.settings.warranty_sites || {}), ...BRANDS, k.brand].filter(Boolean))];
  const cp = (name, label, val, area) => `<div class="cpy"><label>${label}${area ? `<textarea name="${name}">${esc(val)}</textarea>` : `<input name="${name}" value="${esc(val ?? '')}">`}</label><button type="button" class="sm" data-act="copy" data-f="${name}">Copy</button></div>`;
  frame('#/warranty', `<div class="bar"><h2>Warranty claim W-${k.number}</h2>${pill(CLAIM[k.status])}</div>
    <p class="mut" style="margin-top:-6px">${esc(k.customer_name || '')}${k.wo_id ? ` · <a href="#/repair/${k.wo_id}">repair #${k.wo_number}, tag ${k.wo_tag}</a>` : ''}</p>
    <div class="grid2"><form class="form" data-form="claim" style="max-width:none">
      <fieldset><legend>Claim details (copy into the manufacturer website)</legend>
        <div class="row"><label>Brand<select name="brand">${brands.map(b => `<option ${b === k.brand ? 'selected' : ''}>${esc(b)}</option>`).join('')}</select></label><div></div></div>
        ${cp('model', 'Model', k.model)}${cp('serial', 'Serial number', k.serial)}
        <div class="row"><label>Date bought<input type="date" name="purchased_on" value="${esc(k.purchased_on || '')}"></label><label>Date it failed<input type="date" name="failed_on" value="${esc(k.failed_on || '')}"></label></div>
        ${cp('complaint', 'Complaint', k.complaint, 1)}${cp('cause', 'Cause', k.cause, 1)}${cp('correction', 'Correction', k.correction, 1)}${cp('parts', 'Parts used', k.parts, 1)}
        <div class="row">${cp('labor_hours', 'Labor hours', k.labor_hours)}${cp('amount', 'Claim amount ($)', k.amount)}</div>
        <label>Inside notes (not sent)<textarea name="notes">${esc(k.notes)}</textarea></label>
        <div class="acts"><button type="button" data-act="copyall">Copy everything</button><button class="pri">Save</button></div>
      </fieldset></form>
      <div><div class="panel"><h3>File it</h3>
        ${site ? `<p><a class="btnlink" href="${esc(site)}" target="_blank" rel="noopener" style="background:var(--y);color:#fff;border-color:var(--y)">Open ${esc(k.brand)} warranty website</a></p>`
          : `<div class="warn c-o">No website saved for ${esc(k.brand || 'this brand')}. ${isMgr() ? '<a href="#/settings/warranty">Add it in Settings</a>.' : 'Ask a manager to add it in Settings.'}</div>`}
        <ol class="steps" style="padding-left:20px"><li>Open the website and sign in (we don't store website passwords).</li><li>Copy each field from here and paste it in.</li><li>Type the manufacturer's claim number below and tap <b>Submitted</b>.</li></ol>
        <form class="form" data-form="claimstatus" style="max-width:none">
          <div class="row"><label>Manufacturer claim number<input name="claim_ref" value="${esc(k.claim_ref)}"></label><label>Amount paid ($)<input name="paid_amount" inputmode="decimal" value="${k.paid_amount ?? ''}"></label></div>
          <div class="status-btns" style="margin-top:10px">${Object.entries(CLAIM).map(([s, m]) => `<button class="${m[1]}" name="status" value="${s}" aria-pressed="${k.status === s}">${m[0]}</button>`).join('')}</div>
        </form>
        <p class="hint">${k.submitted_on ? 'Submitted ' + fmtDate(k.submitted_on) + '. ' : ''}${k.paid_on ? 'Paid ' + fmtDate(k.paid_on) + '.' : ''}</p>
      </div></div></div>`);
}

function claimText() {
  const f = formData($('[data-form=claim]'));
  return [['Brand', f.brand], ['Model', f.model], ['Serial', f.serial], ['Purchased', f.purchased_on], ['Failed', f.failed_on], ['Complaint', f.complaint],
    ['Cause', f.cause], ['Correction', f.correction], ['Parts', f.parts], ['Labor hours', f.labor_hours], ['Amount', f.amount]]
    .filter(x => x[1]).map(([a, b]) => `${a}: ${b}`).join('\n');
}

async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch {
    const ta = document.createElement('textarea'); ta.value = t; document.body.append(ta); ta.select();
    document.execCommand('copy'); ta.remove();
  }
  toast('Copied. Paste it into the website.');
}

// ---------- Settings ----------

const SET_TABS = [['me', 'My PIN', 0], ['device', 'This device', 0], ['staff', 'Staff', 1], ['shop', 'Shop', 1], ['warranty', 'Warranty websites', 1], ['import', 'Bring in Flyntlok data', 1], ['activity', 'Activity', 1]];

async function pageSettings(tab) {
  const tabs = SET_TABS.filter(t => !t[2] || isMgr());
  if (!tabs.some(t => t[0] === tab)) tab = 'me';
  loading('#/settings');
  const S = app.settings;
  let body = '';
  if (tab === 'me') {
    body = `<form class="form" data-form="mypin"><fieldset><legend>Change my PIN</legend>
      <div class="row"><label>Current PIN<input name="old_pin" type="password" inputmode="numeric" required autocomplete="current-password"></label>
      <label>New PIN (4 to 6 numbers)<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4,6}" required autocomplete="new-password"></label></div>
      <p class="err" id="err"></p><button class="pri">Change PIN</button></fieldset></form>`;
  }
  if (tab === 'device') body = deviceTab();
  if (tab === 'staff') {
    app.staff = await GET('/staff');
    body = `<div class="list">${app.staff.map(s => `<a href="#" data-act="staffedit" data-id="${s.id}" class="${s.active ? esc(s.color) : 'c-n'}"><b>${esc(s.name)}</b><span>${ROLE[s.role]}${s.active ? '' : ' · turned off'}${s.locked_until && new Date(s.locked_until) > new Date() ? ' · locked out' : ''}</span></a>`).join('')}</div>
      <div id="staffform"></div><div class="acts" style="justify-content:flex-start"><button class="pri" data-act="staffedit" data-id="">+ Add a person</button></div>
      <p class="hint">Technicians: repairs, notes, parts and claims. Counter: also customers and cancelling repairs. Manager: also staff, settings and imports. Owner: everything, plus the full data download.</p>`;
  }
  if (tab === 'shop') {
    body = `<form class="form" data-form="shop"><fieldset><legend>Repair tags</legend>
        <div class="row"><label>Lowest tag number<input name="tmin" inputmode="numeric" value="${S.tags?.min ?? 1000}"></label><label>Highest tag number<input name="tmax" inputmode="numeric" value="${S.tags?.max ?? 9999}"></label></div></fieldset>
      <fieldset><legend>Reports</legend><label>Report emails (one per line, owner and manager)<textarea name="emails">${esc((S.report_emails || []).join('\n'))}</textarea></label>
        <p class="hint">Daily report emails start with the sales phase.</p></fieldset>
      <fieldset><legend>Shared devices</legend><label>Sign out after this many minutes with no use (0 = never)<input name="idle" inputmode="numeric" value="${S.idle_lock_minutes ?? 15}"></label></fieldset>
      <fieldset><legend>Sales</legend>
        <div class="row"><label>Sales tax rate (%)<input name="taxrate" inputmode="decimal" value="${S.sales_tax_rate ?? 8.25}"></label>
          <label>Cash kept in the drawer ($)<input name="float" inputmode="decimal" value="${S.drawer_float ?? 200}"></label>
          <label>Card machine company<input name="cardco" value="${esc(S.card_processor ?? 'Gravity')}"></label></div>
        <div class="row"><label>Credit card fee (%)<input name="cardfee" inputmode="decimal" value="${S.card_fee_percent ?? 3}"></label>
          <label>Add the fee when the sale is over ($)<input name="cardover" inputmode="decimal" value="${S.card_fee_over ?? 500}"></label></div>
        <div class="row"><label>Shop labor rate: customer pays per hour ($)<input name="shoprate" inputmode="decimal" value="${S.shop_labor_rate ?? 110}"></label>
        <label>Labor on used machines: cost per hour ($)<input name="usedrate" inputmode="decimal" value="${S.used_labor_rate ?? 95}"></label></div>
        <p class="hint">The fee shows as its own line on the invoice. It is never added for debit cards. Set the fee to 0 to turn it off.</p>
        <label>New customers get receipts and invoices by</label>
        <div style="margin:6px 0 10px">${checkRow(RCPT, 'rd_', S.receipt_defaults || { print: true })}</div>
        <label>New customers' statements go out by</label>
        <div class="status-btns" style="margin:6px 0 10px">${Object.entries(STMT).map(([k, m]) => `<label class="chk ${m[1]} radiobtn"><input type="checkbox" name="sd_${k}" ${(S.statement_defaults || { print: true })[k] ? 'checked' : ''}> ${m[0]}</label>`).join('')}</div>
        <label>Lenders (one per line)<textarea name="lenders">${esc((S.lenders || []).join('\n'))}</textarea></label>
        <p class="hint">Brenham is 8.25% (6.25% state, 1.5% city, 0.5% county). Confirm with the accountant. A new rate applies to new sales.</p></fieldset>
      <fieldset><legend>Warranty labor rate</legend><label>Dollars per hour on claims<input name="rate" inputmode="decimal" value="${S.warranty_labor_rate ?? 0}"></label></fieldset>
      <p class="err" id="err"></p><button class="pri">Save</button>
      ${app.me.role === 'owner' ? `<fieldset style="margin-top:20px"><legend>Your own copy of the data</legend><p class="hint" style="margin-top:0">Render backs up the database every day. This also gives you a file you keep.</p><a class="btnlink" href="/api/export">Download all shop data</a></fieldset>` : ''}</form>`;
  }
  if (tab === 'warranty') {
    const sites = { ...Object.fromEntries(BRANDS.map(b => [b, ''])), ...(S.warranty_sites || {}) };
    body = `<form class="form" data-form="sites"><fieldset><legend>Where each brand's claims are filed</legend>
      ${Object.entries(sites).map(([b, u]) => `<label>${esc(b)}<input name="site_${esc(b)}" value="${esc(u)}" placeholder="https://" inputmode="url" autocapitalize="off"></label>`).join('')}
      <div class="row" style="margin-top:12px"><label>Add a brand<input name="newbrand" placeholder="Brand name"></label><label>Its website<input name="newsite" placeholder="https://" autocapitalize="off"></label></div>
      <p class="err" id="err"></p><button class="pri">Save websites</button></fieldset></form>`;
  }
  if (tab === 'import') {
    body = `<div class="form"><fieldset><legend>Bring in customers and equipment from Flyntlok</legend>
      <ol class="steps" style="padding-left:20px"><li>In Flyntlok, export customers to a CSV file (a spreadsheet file). Do equipment/units as a second file.</li>
        <li>Pick the customers file below. Nothing is saved until you look at the preview and tap <b>Import now</b>.</li>
        <li>Then do the equipment file. Machines are matched to customers by customer number or phone.</li>
        <li>Then past invoices and repair orders (one row per line item is best). They show on each customer's page under <b>Flyntlok history</b>. A big file can be done one year at a time.</li>
        <li>Then inventory. Parts already here are updated by part number, not added twice.</li></ol>
      <p class="hint">If a file's columns aren't recognized, send Claude only the top row (the column names), never the customer rows.</p>
      <div class="row"><label>What's in the file?<select id="impkind"><option value="customers">1. Customers</option><option value="units">2. Equipment (units)</option><option value="history">3. Past invoices and repair orders</option><option value="items">4. Inventory (parts and stock)</option></select></label>
        <label>File (Excel .xlsx or CSV)<input type="file" id="impfile" accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-act-change="impfile"></label></div>
      <p class="hint">Running the same file again updates people instead of adding them twice.</p>
      <div id="impout"></div></fieldset></div>`;
  }
  if (tab === 'activity') {
    const rows = await GET('/audit');
    body = `<div class="scroll"><table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>${rows.map(a => `<tr><td>${fmtWhen(a.at)}</td><td>${esc(a.staff_name || '')}</td><td>${esc(a.action.replace(/_/g, ' '))}</td><td>${esc(a.detail)}</td></tr>`).join('')}</tbody></table></div>`;
  }
  frame('#/settings', `<div class="bar"><h2>Settings</h2></div><nav class="subnav" aria-label="Settings">${tabs.map(t => `<a href="#/settings/${t[0]}" ${t[0] === tab ? 'aria-current="page"' : ''}>${t[1]}</a>`).join('')}</nav>${body}`);
}

function staffForm(s) {
  const v = s || { role: 'tech', color: 'c-b', active: true };
  return `<form class="form" data-form="staff" data-id="${s ? s.id : ''}" style="margin-top:14px"><fieldset><legend>${s ? 'Edit ' + esc(s.name) : 'Add a person'}</legend>
    <div class="row"><label>Name<input name="name" required value="${esc(v.name)}"></label>
      <label>Job<select name="role">${Object.entries(ROLE).filter(([k]) => k !== 'owner' || app.me.role === 'owner' || v.role === 'owner').map(([k, t]) => `<option value="${k}" ${v.role === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Color<select name="color">${Object.entries(COLORS).map(([k, t]) => `<option value="${k}" ${v.color === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
    <label>${s ? 'New PIN (leave empty to keep theirs)' : 'PIN (4 to 6 numbers)'}<input name="pin" inputmode="numeric" pattern="[0-9]{4,6}" ${s ? '' : 'required'} autocomplete="off"></label>
    ${s ? `<label class="chk"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> Can sign in</label>` : ''}
    ${s && s.locked_until && new Date(s.locked_until) > new Date() ? '<label class="chk"><input type="checkbox" name="unlock" checked> Unlock (too many wrong PINs)</label>' : ''}
    <p class="err" id="err"></p>
    <div class="acts"><button type="button" data-act="staffcancel">Cancel</button><button class="pri">Save</button></div></fieldset></form>`;
}

function devKind() {
  const ua = navigator.userAgent;
  if (/iPad|Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return 'ipad';
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  if (/Android/.test(ua)) return 'android';
  if (/Windows/.test(ua)) return 'windows';
  if (/Mac/.test(ua)) return 'mac';
  return 'other';
}
const DEV = {
  ipad: ['iPad', ['Open this page in <b>Safari</b>.', 'Tap the <b>Share</b> button (square with an arrow).', 'Tap <b>Add to Home Screen</b>, then <b>Add</b>.', 'The Brenham Repair logo is now on the home screen. Open it from there.']],
  iphone: ['iPhone', ['Open this page in <b>Safari</b>.', 'Tap <b>Share</b> (square with an arrow) at the bottom.', 'Scroll down, tap <b>Add to Home Screen</b>, then <b>Add</b>.']],
  android: ['Android', ['Tap <b>Add to home screen</b> below. If there is no button, open the <b>⋮</b> menu in Chrome.', 'Tap <b>Install app</b> or <b>Add to Home screen</b>.', 'The Brenham Repair icon is on your home screen and in your apps.']],
  windows: ['Windows computer', ['Tap <b>Add to this computer</b> below. Or, in Edge or Chrome, open the <b>⋯</b> menu, then <b>Apps</b> (Edge) or <b>Cast, save and share</b> (Chrome), then <b>Install</b>.', 'Pick <b>Pin to taskbar</b> and <b>Create desktop shortcut</b>.', 'To open it every time the computer starts (Edge): open <b>edge://apps</b>, find Brenham Repair, tap <b>⋯</b>, and turn on <b>Start app when you sign in</b>.']],
  mac: ['Mac', ['In Safari: <b>File</b>, then <b>Add to Dock</b>. In Chrome: <b>⋮</b>, then <b>Cast, save and share</b>, then <b>Install</b>.']],
  other: ['This device', ['Use your browser menu to add this page to the home screen or install it.']]
};

let installEv = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEv = e; });

function deviceTab() {
  const k = devKind();
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const paper = localStorage.getItem('br_paper') || 'letter';
  const place = localStorage.getItem('br_place') || 'office';
  return `<div class="grid2"><div class="panel"><h3>Put Brenham Repair on this ${DEV[k][0]}</h3>
      <div class="devtile"><img src="/img/icon-192.png" alt=""><div>${installed ? '<p class="tagok" style="color:var(--ok)">Already added. You are using the app.</p>' : ''}
        ${!installed && installEv ? `<button class="pri" data-act="install">${k === 'windows' || k === 'mac' ? 'Add to this computer' : 'Add to home screen'}</button>` : ''}</div></div>
      <div class="steps"><ol>${DEV[k][1].map(s => `<li>${s}</li>`).join('')}</ol></div>
      <details><summary>Steps for other devices</summary>${Object.entries(DEV).filter(([x]) => x !== k && x !== 'other').map(([, d]) => `<p><b>${d[0]}</b></p><ol>${d[1].map(s => `<li>${s}</li>`).join('')}</ol>`).join('')}</details>
    </div>
    <form class="panel form" data-form="printset" style="max-width:none"><h3>Printing from this device</h3>
      <label>Where is this device used?<select name="place">${[['office', 'Shop office'], ['home', 'Home'], ['road', 'On the road (truck, field)']].map(([v, t]) => `<option value="${v}" ${place === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label style="margin-top:10px">Paper<select name="paper">${[['letter', 'Regular paper (letter)'], ['80', 'Receipt printer 80 mm (3 in)'], ['58', 'Small receipt printer 58 mm (2 in)']].map(([v, t]) => `<option value="${v}" ${paper === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <div class="warn c-b"><b>Email or text instead of printing.</b> Receipts and repair tickets have an <b>Email or text (PDF)</b> button. It makes a PDF and opens this device's share menu: pick <b>Mail</b> to email it or <b>Messages</b> to text it. On a shop iPad, sign in to Mail with the shop's email account once (Settings, Mail, Accounts) so emails come from the shop.</div>
      <p class="hint">Printing uses the device's own print screen: on iPad and iPhone, AirPrint; on Android, the printer's app or Mopria; on Windows, any installed printer. On the road, a small Bluetooth receipt printer with an app works best.</p>
      <div class="acts" style="justify-content:flex-start"><button class="pri">Save</button><button type="button" data-act="testprint">Print a test page</button></div></form></div>`;
}

function printDoc(html) {
  const pa = $('#printarea');
  const paper = localStorage.getItem('br_paper') || 'letter';
  pa.className = paper === 'letter' ? 'fletter' : 'f' + paper;
  pa.innerHTML = html;
  setTimeout(() => window.print(), 100);
}
// Email or text a PDF: make it, then open the device's share menu (Mail, Messages…).
// Two taps on purpose: iPads only open the share menu straight from a tap.
async function sendPdf(url, fileName, who) {
  toast('Making the PDF…');
  let file;
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Could not make the PDF.');
    file = new File([await res.blob()], fileName, { type: 'application/pdf' });
  } catch (e) { return oops(e); }
  app.cache.pdf = { file, url };
  const canShare = navigator.canShare && navigator.canShare({ files: [file] });
  const box = document.createElement('div');
  box.className = 'sheet';
  box.innerHTML = `<div class="sheetin" role="dialog" aria-label="Send PDF"><h3>PDF is ready: ${esc(fileName)}</h3>
    ${who && (who.phone || who.email) ? `<p>Send to <b>${esc(who.name || '')}</b>: ${who.phone ? `text <b>${esc(fmtPhone(who.phone))}</b>` : ''}${who.phone && who.email ? ' or ' : ''}${who.email ? `email <b>${esc(who.email)}</b>` : ''}${who.pref ? ` · prefers ${pill(CONTACT[who.pref])}` : ''}</p>` : ''}
    ${canShare ? `<p class="hint">Tap <b>Send</b>, then pick <b>Mail</b> to email it or <b>Messages</b> to text it.</p>
      <button class="pri" data-act="pdfshare" style="min-height:60px;font-size:19px">Send (Mail or Messages)</button>`
      : '<p class="hint">This device can\'t send files from the app. Open the PDF, then use the browser\'s share or save button.</p>'}
    <div class="acts"><button data-act="pdfopen">Open the PDF</button><button data-act="pdfclose">Close</button></div></div>`;
  document.body.appendChild(box);
}

const PICKUP_TXT = { pickup: 'We pick it up', deliver: 'We deliver it back', both: 'We pick it up and deliver it back' };
function woTicket(w) {
  const S = app.settings.shop || {};
  return `<div class="pr"><img class="plogo" src="/img/logo.jpg" alt=""><p class="pc">${esc(S.address)}<br>${esc(S.phone)}</p>
    <p class="pc"><span class="bigtag">${esc(w.tag_label)}</span></p><h2>Repair #${w.number}</h2>
    <table><tr><td>Customer</td><td>${esc(w.customer_name)}</td></tr><tr><td>Phone</td><td>${esc(fmtPhone(w.customer_phone))}</td></tr>
    <tr><td>Machine</td><td>${esc(w.unit_text)}</td></tr>${w.serial ? `<tr><td>Serial</td><td>${esc(w.serial)}</td></tr>` : ''}
    <tr><td>Checked in</td><td>${fmtWhen(w.created_at)}</td></tr>${w.promised_on ? `<tr><td>Promised</td><td>${fmtDate(w.promised_on)}</td></tr>` : ''}
    ${w.po_number ? `<tr><td>PO</td><td>${esc(w.po_number)}</td></tr>` : ''}${w.pickup ? `<tr><td>Pickup / delivery</td><td>${esc(PICKUP_TXT[w.pickup])}${w.pickup_note ? ' · ' + esc(w.pickup_note) : ''}</td></tr>` : ''}
    ${w.estimate_first ? `<tr><td>Estimate</td><td><b>Call with an estimate before doing the work</b>${w.estimate != null ? ' · ' + money(w.estimate) : ''}</td></tr>` : ''}
    ${w.salesperson_name ? `<tr><td>Salesperson</td><td>${esc(w.salesperson_name)}</td></tr>` : ''}${w.tech_name ? `<tr><td>Mechanic</td><td>${esc(w.tech_name)}</td></tr>` : ''}</table>
    <h2>Problem</h2><p>${esc(w.problem)}</p><p class="pc" style="margin-top:12px">Hours: ${esc(S.hours)}</p></div>`;
}

// ---------- Flyntlok import ----------

async function runImport(commit) {
  const out = $('#impout');
  const kind = $('#impkind').value;
  const csv = app.cache.importCsv;
  if (!csv) return;
  out.innerHTML = `<p class="mut">${commit ? 'Importing…' : 'Reading the file…'}</p>`;
  try {
    const r = await POST('/import/' + kind, app.cache.importXlsx ? { xlsx: csv, commit } : { csv, commit });
    const sample = kind === 'customers'
      ? r.sample.map(c => `<tr><td>${esc(c.name)}</td><td>${esc(c.phones.map(fmtPhone).join(', '))}</td><td>${esc(c.email)}</td><td>${esc(c.ag_number)}${c.ag_expires ? ' · ' + fmtDate(c.ag_expires) : ''}</td></tr>`).join('')
      : kind === 'units' ? r.sample.map(u => `<tr><td>${esc(u.brand)} ${esc(u.model || u.description)}</td><td>${esc(u.serial)}</td><td>${esc(u.customer_ref || fmtPhone(u.phone))}</td><td>${fmtDate(u.purchased_on)}</td></tr>`).join('')
      : kind === 'history' ? r.sample.map(l => `<tr><td>${OLDDOC[l.doc_type]} ${esc(l.doc_no)}</td><td>${fmtDate(l.doc_date)}</td><td>${esc(l.customer_ref || l.customer_name || fmtPhone(l.phone || ''))}</td><td>${esc([l.part_no, l.description].filter(Boolean).join(' · '))}</td><td class="n">${l.qty} × ${money(l.price)}</td></tr>`).join('')
      : r.sample.map(i => `<tr><td class="mono">${esc(i.part_no)}</td><td>${esc(i.description)}</td><td>${esc(i.brand)}</td><td class="n">list ${i.list_price != null ? money(i.list_price) : '–'} · cost ${i.cost != null ? money(i.cost) : '–'}</td><td class="n">${i.on_hand ?? '–'} on hand</td></tr>`).join('');
    out.innerHTML = `${commit ? `<div class="warn c-g"><b>Done.</b> ${r.added} added, ${r.updated} updated${r.skipped ? `, ${r.skipped} skipped` : ''}.</div>` : `<div class="warn c-b">Found <b>${r.rows}</b> rows${r.documents ? ` (${r.documents} invoices and repair orders)` : ''}. Columns recognized: ${esc(r.columns_found.join(', '))}.</div>`}
      ${!commit ? `<p><b>First rows, as they will be saved:</b></p><div class="scroll"><table><tbody>${sample}</tbody></table></div>` : ''}
      ${r.problems.length ? `<details ${commit ? '' : 'open'}><summary>${r.problems.length} row${r.problems.length === 1 ? '' : 's'} to look at</summary><ul>${r.problems.map(p => `<li>Line ${p.line}: ${esc(p.problem)}</li>`).join('')}</ul></details>` : ''}
      ${!commit ? '<div class="acts" style="justify-content:flex-start"><button class="pri" data-act="impgo">Import now</button></div>' : ''}`;
  } catch (e) { out.innerHTML = `<div class="warn c-r">${esc(e.message)}</div>`; }
}

// ---------- Taps and forms ----------

const ACT = {
  partuse: (d, btn) => {
    const form = btn.closest('form'), el = form.querySelector('[data-partfind]');
    const i = (app.cache.partHits || []).find(x => x.id === Number(d.id)); if (!i) return;
    el.value = i.part_no || el.value;
    partUse(form, el, i);
  },
  reload: () => location.reload(),
  // Loads the newest version of the app and fresh data (no browser button in the home-screen app)
  hardrefresh: async () => {
    toast('Refreshing…');
    try { const r = await navigator.serviceWorker?.getRegistration(); await r?.update(); } catch { /* still reload */ }
    location.reload();
  },
  pickname: async d => {
    app.login = { id: d.id ? Number(d.id) : null, pin: '' };
    if (app.practice && app.login.id) { // practice copy: tap your name, no PIN
      try { app.me = await POST('/login', { staff_id: app.login.id, pin: '' }); return afterLogin(); } catch (e) { return renderLogin(e.message); }
    }
    renderLogin();
  },
  pin: d => { if (app.login.pin.length < 6) app.login.pin += d.n; renderLogin(); if (app.login.pin.length === 6) doLogin(); },
  pinback: () => { app.login.pin = app.login.pin.slice(0, -1); renderLogin(); },
  pingo: () => doLogin(),
  lock: () => lock(),
  status: async d => {
    const w = app.cache.wo;
    try { await PATCH('/work-orders/' + w.id, { status: d.s }); toast(STAT[d.s][0]); refresh(); } catch (e) { oops(e); }
  },
  pickup: async () => {
    const w = app.cache.wo;
    if (!confirm(`Mark tag ${w.tag_label} picked up? Charge the customer in Flyntlok.`)) return;
    try { await PATCH('/work-orders/' + w.id, { status: 'picked_up' }); toast(`Picked up. Tag ${w.tag_label} is free.`); location.hash = '#/repairs'; } catch (e) { oops(e); }
  },
  cancelwo: async () => {
    const w = app.cache.wo;
    if (!confirm('Cancel this repair? The tag becomes free.')) return;
    try { await PATCH('/work-orders/' + w.id, { status: 'cancelled' }); location.hash = '#/repairs'; } catch (e) { oops(e); }
  },
  reopen: async () => {
    const w = app.cache.wo;
    try { await PATCH('/work-orders/' + w.id, { status: 'in_repair' }); refresh(); } catch (e) { oops(e); }
  },
  linewar: async (d, el) => { try { await PATCH('/lines/' + d.id, { warranty: el.checked }); refresh(); } catch (e) { oops(e); } },
  linedel: async d => { if (!confirm('Remove this line?')) return; try { await api('DELETE', '/lines/' + d.id); refresh(); } catch (e) { oops(e); } },
  printwo: () => printDoc(woTicket(app.cache.wo)),
  sendwo: () => { const w = app.cache.wo; sendPdf(`/api/work-orders/${w.id}/ticket.pdf`, `Brenham-Repair-tag-${w.tag_label}.pdf`, { name: w.customer_name, phone: w.customer_phone, email: w.customer_email, pref: w.contact_pref }); },
  pdfshare: async () => {
    const f = app.cache.pdf?.file;
    if (!f) return;
    try { await navigator.share({ files: [f], title: f.name }); document.querySelector('.sheet')?.remove(); } catch (e) { if (e.name !== 'AbortError') toast('Could not open the share menu. Tap Open the PDF instead.'); }
  },
  pdfopen: () => { const f = app.cache.pdf?.file; if (f) window.open(URL.createObjectURL(f), '_blank'); },
  pdfclose: () => document.querySelector('.sheet')?.remove(),
  newclaim: async () => {
    try { const k = await POST('/claims', { wo_id: app.cache.wo.id }); location.hash = '#/claim/' + k.id; } catch (e) { oops(e); }
  },
  pickcust: d => { location.hash = '#/checkin/' + d.id; },
  unitedit: d => {
    const u = d.id ? app.cache.cust.units.find(x => x.id === Number(d.id)) : null;
    $('#unitform').innerHTML = unitForm(u);
    $('#unitform').scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  unitcancel: () => { $('#unitform').innerHTML = ''; },
  agdel: async () => {
    if (!confirm('Remove the card picture?')) return;
    try { await api('DELETE', `/customers/${app.cache.cust.id}/ag-doc`); refresh(); } catch (e) { oops(e); }
  },
  copy: d => copyText($(`[data-form=claim] [name=${d.f}]`).value),
  copyall: () => copyText(claimText()),
  staffedit: d => {
    const s = d.id ? app.staff.find(x => x.id === Number(d.id)) : null;
    $('#staffform').innerHTML = staffForm(s);
    $('#staffform').scrollIntoView({ behavior: 'smooth', block: 'center' });
  },
  staffcancel: () => { $('#staffform').innerHTML = ''; },
  install: async () => { if (!installEv) return; installEv.prompt(); await installEv.userChoice; installEv = null; route(); },
  testprint: () => printDoc(`<div class="pr"><img class="plogo" src="/img/logo.jpg" alt=""><h2 class="pc">Test page</h2><p class="pc">If you can read this, printing works from this device.</p><p class="pc">${new Date().toLocaleString()}</p></div>`),
  impgo: () => runImport(true),
  practicereset: async () => {
    if (!confirm('Erase everything in the PRACTICE copy and start over with fresh sample data?')) return;
    try { await POST('/practice/reset'); app.me = null; location.hash = '#/'; toast('Practice copy reset'); showLogin(); } catch (e) { oops(e); }
  }
};

const FORM = {
  setup: async f => {
    try { app.me = await POST('/setup', f); await afterLogin(); } catch (e) { $('#err').textContent = e.message; }
  },
  // Find button or Enter: open the repair if there's one clear match
  taglookup: f => { clearTimeout(searchT); findRepairs((f.q || '').trim(), true); },
  wo: async f => {
    const w = app.cache.wo;
    try { await PATCH('/work-orders/' + w.id, { ...f, estimate_first: !!f.estimate_first }); toast('Saved'); refresh(); } catch (e) { oops(e); }
  },
  line: async f => {
    try { await POST(`/work-orders/${app.cache.wo.id}/lines`, f); refresh(); } catch (e) { oops(e); }
  },
  note: async f => {
    try { await POST(`/work-orders/${app.cache.wo.id}/notes`, f); refresh(); } catch (e) { oops(e); }
  },
  checkin: async (f, form) => {
    const c = app.cache.checkin.c;
    const btn = form.querySelector('button.pri'); btn.disabled = true;
    try {
      const tag = tagFrom(f.tag, f.tag_y);
      if (!tag) { $('#err').textContent = 'Type the tag number from the paper tag.'; btn.disabled = false; $('[name=tag]').focus(); return; }
      if (!String(f.serial || '').trim()) { $('#err').textContent = 'Type the serial number. If the machine has none, type NA.'; btn.disabled = false; $('#cserial').focus(); return; }
      const body = { ...f, customer_id: c.id, tag };
      delete body.tag_y;
      if (f.unit_id) { delete body.save_unit; }
      const w = await POST('/work-orders', body);
      toast(`Checked in on tag ${w.tag_label}`);
      if (f.print) { const full = await GET('/work-orders/' + w.id); printDoc(woTicket(full)); }
      location.hash = '#/repair/' + w.id;
    } catch (e) { $('#err').textContent = e.message; btn.disabled = false; }
  },
  cust: async (f, form) => {
    const id = form.dataset.id;
    const phones = [0, 1, 2].map(i => ({ phone: f['phone' + i], label: f['label' + i] })).filter(p => p.phone.trim());
    const body = { name: f.name, company: f.company, email: f.email, address: f.address, notes: f.notes, contact_pref: f.contact_pref, ag_number: f.ag_number, ag_expires: f.ag_expires, phones, stmt_print: !!f.stmt_print, stmt_text: !!f.stmt_text, stmt_email: !!f.stmt_email, rcpt_print: !!f.rcpt_print, rcpt_text: !!f.rcpt_text, rcpt_email: !!f.rcpt_email };
    try {
      const c = id ? await PATCH('/customers/' + id, body) : await POST('/customers', body);
      toast('Customer saved'); location.hash = '#/customer/' + c.id;
    } catch (e) { $('#err').textContent = e.message; }
  },
  unit: async (f, form) => {
    const id = form.dataset.id;
    try {
      if (id) await PATCH('/units/' + id, f); else await POST('/units', { ...f, customer_id: app.cache.cust.id });
      toast('Machine saved'); refresh();
    } catch (e) { oops(e); }
  },
  claim: async f => {
    try { await PATCH('/claims/' + app.cache.claim.id, f); toast('Claim saved'); refresh(); } catch (e) { oops(e); }
  },
  claimstatus: async (f, _form, submitter) => {
    const k = app.cache.claim;
    const body = { ...formData($('[data-form=claim]')), claim_ref: f.claim_ref, paid_amount: f.paid_amount };
    if (submitter && submitter.name === 'status') body.status = submitter.value;
    try { await PATCH('/claims/' + k.id, body); toast('Claim ' + CLAIM[body.status || k.status][0].toLowerCase()); refresh(); } catch (e) { oops(e); }
  },
  mypin: async (f, form) => {
    try { await POST('/my-pin', f); toast('PIN changed'); form.reset(); $('#err').textContent = ''; } catch (e) { $('#err').textContent = e.message; }
  },
  staff: async (f, form) => {
    const id = form.dataset.id;
    const body = { name: f.name, role: f.role, color: f.color };
    if (f.pin) body.pin = f.pin;
    if (id) { body.active = f.active; if (f.unlock) body.unlock = true; }
    try { if (id) await PATCH('/staff/' + id, body); else await POST('/staff', { ...body, pin: f.pin }); toast('Saved'); refresh(); } catch (e) { $('#err').textContent = e.message; }
  },
  shop: async f => {
    try {
      app.settings = await PUT('/settings', {
        tags: { min: Number(f.tmin), max: Number(f.tmax) }, report_emails: f.emails.split(/[\s,;]+/).filter(Boolean),
        idle_lock_minutes: Number(f.idle), warranty_labor_rate: Number(f.rate),
        sales_tax_rate: Number(f.taxrate), drawer_float: Number(f.float), card_processor: f.cardco, card_fee_percent: Number(f.cardfee), card_fee_over: Number(f.cardover), used_labor_rate: Number(f.usedrate), shop_labor_rate: Number(f.shoprate), statement_defaults: { print: !!f.sd_print, text: !!f.sd_text, email: !!f.sd_email }, receipt_defaults: { print: !!f.rd_print, text: !!f.rd_text, email: !!f.rd_email }, lenders: f.lenders.split('\n').map(x => x.trim()).filter(Boolean)
      });
      startIdle(); toast('Settings saved');
    } catch (e) { $('#err').textContent = e.message; }
  },
  sites: async f => {
    const sites = {};
    for (const [k, v] of Object.entries(f)) if (k.startsWith('site_')) sites[k.slice(5)] = v.trim();
    if (f.newbrand.trim()) sites[f.newbrand.trim()] = f.newsite.trim();
    try { app.settings = await PUT('/settings', { warranty_sites: sites }); toast('Websites saved'); refresh(); } catch (e) { $('#err').textContent = e.message; }
  },
  printset: f => { localStorage.setItem('br_paper', f.paper); localStorage.setItem('br_place', f.place); toast('Print settings saved for this device'); }
};

document.addEventListener('click', e => {
  const jump = e.target.closest('[data-href]');
  // A link or button inside a tappable row does its own thing
  const inner = e.target.closest('a, button, input, select, label, [data-act]');
  if (jump && !(inner && inner !== jump && jump.contains(inner))) { e.preventDefault(); location.hash = jump.dataset.href; return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.tagName === 'INPUT' && el.type !== 'checkbox' && el.type !== 'button') return;
  if (el.tagName === 'A' || el.tagName === 'BUTTON' || el.closest('a')) e.preventDefault();
  const fn = ACT[el.dataset.act];
  if (fn) fn(el.dataset, el);
});

document.addEventListener('submit', e => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const fn = FORM[form.dataset.form];
  if (fn) fn(formData(form), form, e.submitter);
});

document.addEventListener('input', e => {
  const t = e.target.dataset.actInput;
  if (t === 'wofind') {
    clearTimeout(searchT);
    const qv = e.target.value.trim();
    searchT = setTimeout(() => findRepairs(qv, false), 250);
  }
  if (t === 'chainhint') refreshChainHint(e.target);
  if (t === 'mxguess') { const b = $('#mxbox [name=bar_size]'); if (b) refreshChainHint(b); }
  if (t === 'mxguess' || t === 'mpbrand') {
    clearTimeout(mpT);
    const f = e.target.closest('form');
    const txt = `${f.querySelector('[name=brand]')?.value || ''} ${f.querySelector('[name=unit_text]')?.value || ''}`;
    mpT = setTimeout(() => (isSawText(txt) ? ($('#mpbox').innerHTML = '') : loadModelParts('#mpbox', txt, 'info')), 350);
  }
  if (t === 'mxguess' && isSawText(e.target.value)) {
    const cb = $('#mxbox [name=is_saw]');
    if (cb && !cb.checked) { cb.checked = true; $('#mxbox .mxsaw').hidden = false; }
  }
  if (t === 'csearch') customerSearch(e.target, '#cresults', c => `<button class="sm pri" data-act="pickcust" data-id="${c.id}">Pick</button>`);
  if (t === 'clist') {
    clearTimeout(searchT);
    const qv = e.target.value.trim();
    searchT = setTimeout(async () => { try { $('#clist').innerHTML = custRows(await GET('/customers?q=' + encodeURIComponent(qv))); } catch (er) { oops(er); } }, 250);
  }
  if (t === 'tagcheck') checkTagBox();
});

// Check the serial number as it's typed: on another customer's file, already on this customer, or on an open repair
let serialT;
function serialCheckBox() {
  clearTimeout(serialT);
  const box = $('#cserial'), out = $('#serialmsg'), c = app.cache.checkin && app.cache.checkin.c;
  if (!box || !out || !c) return;
  serialT = setTimeout(async () => {
    const v = box.value.trim();
    const okBox = $('#serialok');
    if (!v || /^(n\/?a|none|no serial)$/i.test(v)) { out.innerHTML = v ? '<p class="hint" style="margin:4px 0">No serial number: it will show as NA.</p>' : ''; okBox.hidden = true; return; }
    try {
      const unitId = Number(($('[name=unit_id]') || {}).value) || '';
      const r = await GET(`/serial-check?serial=${encodeURIComponent(v)}&customer_id=${c.id}&unit_id=${unitId}`);
      if (box.value.trim() !== v) return;
      const msgs = [
        ...r.open.map(w => `<div class="warn c-r"><b>Already on open repair #${w.number}</b> (tag ${esc(w.tag_label)}, ${esc(w.customer_name)}). <a href="#/repair/${w.id}">Open it</a></div>`),
        ...r.others.map(u => `<div class="warn c-r"><b>Owned by someone else:</b> this serial is on <a href="#/customer/${u.customer_id}">${esc(u.customer_name)}</a>'s file (${esc([u.brand, u.model || u.description].filter(Boolean).join(' '))}). If it was sold, move the machine to this customer from that file.</div>`),
        ...r.mine.map(u => `<div class="warn c-y"><b>Already on this customer's file:</b> ${esc([u.brand, u.model || u.description].filter(Boolean).join(' '))}. Pick it from "Pick a machine on file" instead of adding it again.</div>`)];
      out.innerHTML = msgs.join('') || '<p class="tagok" style="color:var(--ok);margin:4px 0">Serial number checked: not on any other file or open repair.</p>';
      okBox.hidden = !(r.open.length || r.others.length);
    } catch { out.innerHTML = ''; }
  }, 350);
}
document.addEventListener('input', e => { if (e.target.id === 'cserial') serialCheckBox(); });

// Is the tag in the check-in box free? Runs as they type and when Y- is tapped
function checkTagBox() {
  clearTimeout(searchT);
  const box = $('#tagin'), y = $('[name=tag_y]');
  if (!box) return;
  // Typed a Y? Move it to the Y- button
  if (/^[yY]/.test(box.value)) { y.checked = true; box.value = box.value.replace(/^[yY]\s*-?\s*/, ''); }
  const tag = tagFrom(box.value, y.checked);
  searchT = setTimeout(async () => {
    const m = $('#tagmsg');
    if (!m) return;
    if (!tag) { m.textContent = ''; return; }
    try {
      const r = await GET('/tags/' + tag);
      if (!document.contains(m)) return;
      m.style.color = r.free ? 'var(--ok)' : 'var(--red)';
      m.textContent = r.free ? `Tag ${r.label} is free.` : `Tag ${r.label} is already on ${r.repair.customer_name}'s repair #${r.repair.number}.`;
    } catch { m.textContent = ''; }
  }, 300);
}

document.addEventListener('focusin', e => {
  if (e.target.matches('input[name=tag], #tl')) setTimeout(() => e.target.select(), 0);
});

document.addEventListener('change', async e => {
  const t = e.target.dataset.actChange;
  if (t === 'unitpick') {
    $('#newunit').hidden = !!e.target.value;
    const u = (app.cache.checkin?.c?.units || []).find(x => x.id === Number(e.target.value));
    if ($('#cserial')) { $('#cserial').value = u ? u.serial || '' : ''; serialCheckBox(); }
    $('#mxbox').innerHTML = machineExtrasHtml(u || {}, u ? [u.brand, u.model, u.description].join(' ') : '');
    if (u && !isSawText([u.brand, u.model, u.description].join(' '))) loadModelParts('#mpbox', [u.brand, u.model, u.description].join(' '), 'info'); else $('#mpbox').innerHTML = '';
  }
  if (t === 'chainhint') refreshChainHint(e.target);
  if (t === 'mxsaw') e.target.closest('.mx').querySelector('.mxsaw').hidden = !e.target.checked;
  if (t === 'mxpower') e.target.closest('.mx').querySelector('.mxbatt').hidden = !['battery', 'electric'].includes(e.target.value);
  if (t === 'tagcheck') checkTagBox();
  if (t === 'pickupsel') $('#pickupnote').hidden = !e.target.value;
  if (t === 'billedhrs') { try { await POST(`/lines/${e.target.dataset.id}/billed`, { qty: e.target.value }); toast('Billed hours saved'); refresh(); } catch (er) { oops(er); refresh(); } }
  if (t === 'agdoc') {
    const file = e.target.files[0];
    if (!file) return;
    try {
      toast('Uploading…');
      const doc = await readDoc(file);
      await PUT(`/customers/${app.cache.cust.id}/ag-doc`, doc);
      toast('Card saved'); refresh();
    } catch (er) { oops(er); }
  }
  if (t === 'impfile') {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 25 * 1024 * 1024) return oops(new Error('That file is over 25 MB.'));
    app.cache.importXlsx = /\.xlsx$/i.test(file.name);
    if (app.cache.importXlsx) {
      const bytes = new Uint8Array(await file.arrayBuffer()); let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      app.cache.importCsv = btoa(bin);
    } else app.cache.importCsv = await file.text();
    runImport(false);
  }
  if (e.target.id === 'impkind' && app.cache.importCsv) runImport(false);
});

const setOnline = () => { $('#offline').hidden = navigator.onLine; };
window.addEventListener('online', setOnline);
window.addEventListener('offline', setOnline);
setOnline();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

boot();

// Counter note and credit limit
ACT.alertclose = () => document.querySelector('.alertpop')?.remove();
document.addEventListener('keydown', e => { if (e.key === 'Escape') ACT.alertclose(); });
window.addEventListener('hashchange', () => ACT.alertclose());
Object.assign(FORM, {
  custalert: async f => { try { await api('PUT', `/customers/${app.cache.cust.id}/alert`, f); toast('Note saved'); refresh(); } catch (e) { oops(e); } },
  custlimit: async f => { try { await api('PUT', `/customers/${app.cache.cust.id}/credit-limit`, f); toast('Credit limit saved'); refresh(); } catch (e) { oops(e); } }
});
ACT.custalertclear = async () => {
  if (!confirm('Remove the counter note?')) return;
  try { await api('PUT', `/customers/${app.cache.cust.id}/alert`, { alert_note: '' }); refresh(); } catch (e) { oops(e); }
};
ACT.showalert = () => { const c = app.cache.boardCust; if (c) { app.alertSeen = {}; custAlert(c); } };
ACT.findcust = d => openCustChoice(Number(d.id));
ACT.custview = d => showCustView(d.v);

// ---------- New update available ----------
// The page loaded with this version; the server says which one is live now.
const MY_VERSION = (document.querySelector('script[src*="app.js?v="]')?.getAttribute('src').match(/v=([0-9a-z]+)/) || [])[1] || '';
function refreshBtn() {
  return app.updateReady
    ? '<button class="update-ready" data-act="hardrefresh" aria-label="Please update: a new update is available">⬆ Please update – new update available</button>'
    : '<button data-act="hardrefresh" aria-label="Refresh">↻ Refresh</button>';
}
async function checkForUpdate() {
  if (app.updateReady || !MY_VERSION) return;
  try {
    const r = await fetch('/version', { cache: 'no-store' });
    const { version } = await r.json();
    if (version && version !== MY_VERSION) {
      app.updateReady = true;
      document.querySelectorAll('[data-act=hardrefresh]').forEach(b => { b.outerHTML = refreshBtn(); });
    }
  } catch { /* offline: try again later */ }
}
setInterval(checkForUpdate, 3 * 60 * 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForUpdate(); });
setTimeout(checkForUpdate, 5000);
// Back: the screen you came from; home if there is none. On home, close the open customer.
ACT.goback = () => {
  const h = location.hash || '#/';
  if ((h === '#/' || h === '#' || h === '') && $('#wofind')) {
    findSeq++; $('#wofind').innerHTML = ''; $('#tl').value = ''; $('.findhelp') && ($('.findhelp').hidden = false); $('.backbar').hidden = true; $('#tl').focus();
    return;
  }
  if ((app.navDepth || 0) > 0 && history.length > 1) { app.navDepth -= 2; history.back(); } else location.hash = '#/';
};
ACT.cofform = () => { const c = app.cache.cust; const nm = c.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, ''); sendPdf(`/api/customers/${c.id}/card-form.pdf`, `Card-on-file-${nm}.pdf`, { name: c.name, phone: c.phones[0]?.phone, email: c.email, pref: c.contact_pref }); };
ACT.cofremove = async () => { if (!confirm('Remove the card on file? Also remove the card in Gravity.')) return; try { await api('PUT', `/customers/${app.cache.cust.id}/card-on-file`, { remove: true }); toast('Card on file removed'); refresh(); } catch (e) { oops(e); } };
FORM.cofsave = async f => { try { await api('PUT', `/customers/${app.cache.cust.id}/card-on-file`, f); toast('Card on file saved'); refresh(); } catch (e) { oops(e); } };
ACT.chainadd = async d => {
  try {
    const it = await findItemByPart(d.pn);
    await POST(`/work-orders/${app.cache.wo.id}/lines`, { kind: 'part', part_no: it ? it.part_no : d.pn, description: it ? partName(it) : d.desc, qty: 1, price: it ? it.list_price : 0, item_id: it ? it.id : null });
    toast(it ? `Added ${it.description}` : 'Added. Not in inventory: type the price on the line.');
    refresh();
  } catch (e) { oops(e); }
};
ACT.mpaddwo = async d => {
  const r = (app.cache.mpRows || []).find(x => x.id === Number(d.id)); if (!r) return;
  try {
    await POST(`/work-orders/${app.cache.wo.id}/lines`, { kind: 'part', part_no: r.part_no, description: r.description, qty: r.qty, price: r.item_id ? r.list_price : 0, item_id: r.item_id || null });
    toast(r.item_id ? 'Added' : 'Added. Not in inventory: type the price on the line.');
    refresh();
  } catch (e) { oops(e); }
};

// ---------- Flyntlok history on the customer page ----------
const OLDDOC = { invoice: 'Invoice', repair: 'Repair order', estimate: 'Estimate' };
async function customerOldPanel(c) {
  let docs;
  try { docs = await GET(`/customers/${c.id}/old-history`); } catch { return; }
  const box = $('#custold');
  if (!box || !docs.length) return;
  const one = d => `<details class="olddoc"><summary><span><b>${OLDDOC[d.doc_type]} ${esc(d.doc_no)}</b><br><small class="mut">${d.doc_date ? fmtDate(d.doc_date) : 'no date'}${d.unit_text ? ' · ' + esc(d.unit_text) : ''}</small></span> <span class="n">${money(d.total)}</span></summary>
    ${d.serial ? `<p class="mut" style="margin:4px 0">Serial ${esc(d.serial)}${d.tech ? ' · ' + esc(d.tech) : ''}</p>` : d.tech ? `<p class="mut" style="margin:4px 0">${esc(d.tech)}</p>` : ''}
    ${d.notes.map(n => `<div class="note">${esc(n)}</div>`).join('')}
    ${d.lines.length ? `<div class="scroll"><table class="wtbl"><tbody>${d.lines.map(l => `<tr><td>${l.part_no ? `<span class="mono">${esc(l.part_no)}</span> ` : ''}${esc(l.description)}</td><td class="n">${Number(l.qty)} × ${money(l.price)}</td><td class="n">${money(l.line_total)}</td></tr>`).join('')}</tbody></table></div>` : ''}</details>`;
  box.innerHTML = `<div class="panel" style="margin-top:16px"><h3>Flyntlok history <small class="mut">(${docs.length} from the old system)</small></h3>
    <input type="search" placeholder="Search this history: part, serial, model…" data-act-input="oldfind" style="margin-bottom:8px">
    <div id="oldlist">${docs.slice(0, 40).map(one).join('')}${docs.length > 40 ? `<p class="hint">Showing the newest 40. Search to find older ones.</p>` : ''}</div></div>`;
  app.cache.oldDocs = { docs, one };
}
document.addEventListener('input', e => { if (e.target.dataset.actInput === 'oldfind') oldFind(e.target); });
function oldFind(el) {
  const { docs, one } = app.cache.oldDocs || {}; if (!docs) return;
  const q = el.value.trim().toLowerCase();
  const hit = !q ? docs.slice(0, 40) : docs.filter(d => [d.doc_no, d.unit_text, d.serial, d.tech, ...d.notes, ...d.lines.map(l => l.part_no + ' ' + l.description)].join(' ').toLowerCase().includes(q)).slice(0, 100);
  $('#oldlist').innerHTML = hit.map(one).join('') || '<p class="empty">Nothing matches.</p>';
}

// ---------- Move a machine to its new owner ----------
document.addEventListener('input', e => {
  if (e.target.dataset.actInput !== 'xfersearch') return;
  const me = app.cache.cust && app.cache.cust.id;
  customerSearch(e.target, '#xferres', c => c.id === me ? '<small class="mut">Owner now</small>' : `<button class="sm pri" data-act="xferpick" data-id="${c.id}" data-name="${esc(c.name)}">Move to ${esc(c.name)}</button>`);
});
ACT.xferpick = async d => {
  const f = $('#unitform [data-form=unit]'); const uid = f && f.dataset.id;
  const u = app.cache.cust.units.find(x => x.id === Number(uid));
  const what = [u.brand, u.model || u.description].filter(Boolean).join(' ') || 'this machine';
  if (!confirm(`Move ${what}${u.serial ? ' (serial ' + u.serial + ')' : ''} from ${app.cache.cust.name} to ${d.name}?\n\nThe warranty date stays with the machine. Check the brand's rules: some warranties don't carry over to a second owner.`)) return;
  try {
    await POST(`/units/${uid}/transfer`, { customer_id: Number(d.id), transferred_on: $('#xferdate').value, note: $('#xfernote').value });
    toast(`Moved to ${d.name}`); location.hash = '#/customer/' + d.id;
  } catch (e) { oops(e); }
};

// ---------- Labor timer ----------
const hms = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60); return `${h}:${String(m).padStart(2, '0')}`; };
const clockHtml = t => `<b class="tclock" data-start="${Date.now() - t.seconds * 1000}">${hms(t.seconds)}</b>`;
setInterval(() => document.querySelectorAll('.tclock').forEach(el => { el.textContent = hms((Date.now() - Number(el.dataset.start)) / 1000); }), 10000);
async function loadMyTimer() { try { app.myTimer = app.me ? await GET('/timers/mine') : null; } catch { app.myTimer = null; } }
function timerBar() {
  const t = app.myTimer;
  if (!t || location.hash === '#/repair/' + t.wo_id) return '';
  return `<div class="timerbar"><span>⏱ Your labor timer is running on <a href="#/repair/${t.wo_id}"><b>tag ${esc(t.tag_label)}</b> · ${esc(t.customer_name)} · ${esc(t.unit_text)}</a> ${clockHtml(t)}</span>
    <button class="stopbtn" data-act="timerstop" data-id="${t.id}">Stop</button></div>`;
}
async function loadTimerBox(woId) {
  let list; try { list = await GET(`/work-orders/${woId}/timers`); } catch { return; }
  const box = $('#timerbox'); if (!box) return;
  const running = list.filter(t => !t.stopped_at);
  const mine = running.find(t => t.staff_id === app.me.id);
  const logged = list.filter(t => t.stopped_at && Number(t.hours) > 0);
  const total = logged.reduce((a, t) => a + Number(t.hours), 0);
  box.innerHTML = `<div class="timerpanel ${mine ? 'on' : ''}">
    ${mine ? `<div class="tnow"><span>⏱ Your timer is running ${clockHtml(mine)}</span><button class="stopbtn big" data-act="timerstop" data-id="${mine.id}">Stop labor timer</button></div>`
      : `<button class="startbtn" data-act="timerstart" data-id="${woId}">▶ Start labor timer</button>`}
    ${running.filter(t => t !== mine).map(t => `<p class="mut" style="margin:6px 0 0">${esc(t.staff_name)} is on it now · ${clockHtml(t)}${isMgr() ? ` <button class="sm" data-act="timerstop" data-id="${t.id}">Stop theirs</button>` : ''}</p>`).join('')}
    ${logged.length ? `<p class="mut" style="margin:6px 0 0">Timer hours on this repair: <b>${Math.round(total * 10) / 10}</b> (${[...new Set(logged.map(t => t.staff_name))].map(esc).join(', ')})</p>` : ''}
  </div>`;
}
ACT.timerstart = async d => {
  try {
    const r = await POST(`/work-orders/${d.id}/timer`, {});
    if (r.stopped_other_hours) toast(`Stopped your other timer: ${r.stopped_other_hours} h added there`);
    await loadMyTimer(); refresh();
  } catch (e) { oops(e); }
};
ACT.timerstop = async d => {
  let t = app.myTimer && app.myTimer.id === Number(d.id) ? app.myTimer : null;
  if (!t) { try { const wo = app.cache.wo; t = wo ? (await GET(`/work-orders/${wo.id}/timers`)).find(x => x.id === Number(d.id)) : null; } catch { /* */ } }
  if (!t) return;
  const sec = (Date.now() - new Date(t.started_at)) / 1000;
  const hrs = Math.max(0.1, Math.ceil(sec / 360 - 1e-9) / 10);
  const long = sec > 10 * 3600 && isMgr();
  document.querySelector('.alertpop')?.remove();
  const el = document.createElement('div');
  el.className = 'alertpop choicepop';
  el.innerHTML = `<form class="choicebox" data-form="timerdone" data-id="${t.id}" role="dialog" aria-modal="true">
    <h2 style="margin-top:0">Stop labor timer</h2>
    <p>Tag <b>${esc(t.tag_label)}</b> · ${esc(t.customer_name)} · ${esc(t.unit_text)}<br>${esc(t.staff_name)} started ${fmtWhen(t.started_at)}. Running <b>${hms(sec)}</b>.</p>
    ${long ? '<div class="warn c-o">This ran over 10 hours. Was it left on overnight? Fix the hours below.</div>' : ''}
    <div class="row">${isMgr() ? `<label>Hours to add (manager can change)<input name="hours" inputmode="decimal" value="${hrs}" required></label>` : `<input type="hidden" name="hours" value="${hrs}"><div><small class="mut">Hours to add</small><div class="tclock" style="margin:0">${hrs} h</div></div>`}<label>What was done (optional)<input name="note" placeholder="e.g. Diagnose, replace carb"></label></div>
    <p class="hint">Rounded up to the next 6 minutes. The hours go on the repair as labor. Mark it warranty there if it's warranty work.${isMgr() ? '' : ' Only a manager can change the hours.'} A timer still running at closing time (5:00 PM, noon on Saturday) stops on its own.</p>
    <div class="acts" style="justify-content:flex-start"><button class="pri" style="min-height:56px;font-size:18px">Add ${hrs} h to the repair</button><button type="button" data-act="timerclose">Keep it running</button>${isMgr() || sec <= 300 ? `<button type="button" data-act="timerdiscard" data-id="${t.id}">Started by mistake: throw it away</button>` : ''}</div></form>`;
  document.body.appendChild(el);
  el.querySelector('input[name=hours]:not([type=hidden])')?.addEventListener('input', e => { el.querySelector('button.pri').textContent = `Add ${e.target.value || 0} h to the repair`; });
};
ACT.timerclose = () => document.querySelector('.alertpop')?.remove();
ACT.timerdiscard = async d => {
  if (!confirm('Throw this timer away? No hours are added.')) return;
  try { await POST(`/timers/${d.id}/stop`, { discard: true }); document.querySelector('.alertpop')?.remove(); toast('Timer thrown away'); await loadMyTimer(); refresh(); } catch (e) { oops(e); }
};
FORM.timerdone = async (f, form) => {
  try {
    const r = await POST(`/timers/${form.dataset.id}/stop`, { hours: f.hours, note: f.note });
    document.querySelector('.alertpop')?.remove(); toast(`${r.hours} h added to the repair`); await loadMyTimer(); refresh();
  } catch (e) { oops(e); }
};

// ---------- My jobs: the repairs assigned to me ----------
async function pageMine() {
  loading('#/mine');
  const [wos] = await Promise.all([GET('/work-orders'), loadMyTimer()]);
  const order = w => [w.promised_on && w.promised_on < today() && w.status !== 'ready' ? 0 : 1, w.promised_on || '9999', w.created_at];
  const sort = l => l.sort((a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1].localeCompare(y[1]) || x[2].localeCompare(y[2]); });
  const mine = sort(wos.filter(w => w.tech_id === app.me.id));
  const free = sort(wos.filter(w => !w.tech_id && w.status !== 'ready'));
  const t = app.myTimer;
  const row = (w, take) => `<div class="jobrow">${boardCard(w)}<div class="jobacts">
      ${t && t.wo_id === w.id ? `<button class="stopbtn" data-act="timerstop" data-id="${t.id}">Stop timer ${clockHtml(t)}</button>`
        : take ? `<button class="pri" data-act="takejob" data-id="${w.id}">Take this job</button>` : `<button class="startbtn sm2" data-act="timerstart" data-id="${w.id}">▶ Start timer</button>`}</div></div>`;
  const groups = BOARD.map(s => [s, mine.filter(w => w.status === s)]).filter(g => g[1].length);
  frame('#/mine', `<div class="bar"><h2>My jobs</h2><span class="mut">${mine.length} assigned to ${esc(app.me.name)}</span></div>
    ${groups.length ? groups.map(([s, l]) => `<h3 class="jobh ${STAT[s][1]}">${STAT[s][0]} <span>${l.length}</span></h3>${l.map(w => row(w, false)).join('')}`).join('')
      : '<p class="empty">No repairs assigned to you right now.</p>'}
    <h3 class="jobh" style="margin-top:24px">Not assigned yet <span>${free.length}</span></h3>
    ${free.map(w => row(w, true)).join('') || '<p class="empty">Every open repair has a tech.</p>'}`);
}
ACT.takejob = async d => { try { await PATCH('/work-orders/' + d.id, { tech_id: app.me.id }); toast('It\'s yours'); refresh(); } catch (e) { oops(e); } };


// ---------- Keyboard: Tab, Enter and Space work everywhere ----------
// A selector that finds the same control again after the screen is redrawn
function focusKey(el) {
  if (!el || el === document.body) return null;
  if (el.classList.contains('cellin')) el = el.closest('td') || el;
  if (el.id) return '#' + CSS.escape(el.id);
  let k = el.tagName.toLowerCase();
  if (el.classList[0]) k += '.' + CSS.escape(el.classList[0]);
  for (const a of ['data-act', 'data-id', 'data-url', 'data-f', 'data-k', 'data-key', 'data-m', 'data-i', 'data-v', 'data-edit', 'data-cust', 'data-kind', 'name', 'href', 'value']) {
    const v = el.getAttribute(a);
    if (v != null && !(a === 'value' && !['checkbox', 'radio'].includes(el.type))) k += `[${a}="${CSS.escape(v)}"]`;
  }
  return k;
}
function findFocus(k) { try { return document.querySelector(k); } catch { return null; } }
// Things that are tapped but aren't buttons or links get a place in the Tab order
function keysFix() {
  for (const el of document.querySelectorAll('[data-act]:not(a,button,input,select,textarea,label,option,form,[tabindex]), [data-href]:not(a,[tabindex])')) { el.tabIndex = 0; if (!el.getAttribute('role')) el.setAttribute('role', 'button'); }
  for (const el of document.querySelectorAll('td.ed:not([tabindex]), table[data-sort] thead th[data-k]:not([tabindex])')) el.tabIndex = 0;
}
let keysT = 0;
new MutationObserver(() => { cancelAnimationFrame(keysT); keysT = requestAnimationFrame(() => { keysFix(); modalFocus(); }); }).observe(document.documentElement, { childList: true, subtree: true });
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const openModal = () => [...document.querySelectorAll('[aria-modal="true"]')].filter(m => m.offsetParent !== null || m.getClientRects().length).pop();
// When a pop-up opens, the focus goes into it
function modalFocus() {
  const m = openModal();
  if (!m || m.contains(document.activeElement)) return;
  const first = m.querySelector('[autofocus]') || m.querySelector(FOCUSABLE);
  if (first) first.focus({ preventScroll: true });
}
// The cells of a sheet next to this one (for Tab and the arrow keys)
function cellNext(td, dir) {
  const all = [...(td.closest('table') || document).querySelectorAll('td.ed')];
  return all[all.indexOf(td) + dir] || null;
}
function cellVertical(td, dir) {
  const tr = td.parentElement; let r = dir > 0 ? tr.nextElementSibling : tr.previousElementSibling;
  while (r) { const c = r.children[td.cellIndex]; if (c && c.matches('td.ed')) return c; r = dir > 0 ? r.nextElementSibling : r.previousElementSibling; }
  return null;
}
document.addEventListener('keydown', e => {
  const t = e.target;
  // Tab stays inside an open pop-up
  if (e.key === 'Tab') {
    const m = openModal();
    if (m) {
      const f = [...m.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null);
      if (f.length && (e.shiftKey ? t === f[0] || !m.contains(t) : t === f[f.length - 1] || !m.contains(t))) { e.preventDefault(); (e.shiftKey ? f[f.length - 1] : f[0]).focus(); }
    }
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // A sheet cell that has the focus: Enter or F2 opens it, typing starts over with what's typed, arrows move
  if (t.matches && t.matches('td.ed')) {
    const mv = { ArrowRight: () => cellNext(t, 1), ArrowLeft: () => cellNext(t, -1), ArrowDown: () => cellVertical(t, 1), ArrowUp: () => cellVertical(t, -1) }[e.key];
    if (mv) { const n = mv(); if (n) { e.preventDefault(); n.focus(); } return; }
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); t.click(); return; }
    if (e.key.length === 1 && e.key !== ' ') { e.preventDefault(); t.click(); const inp = t.querySelector('.cellin'); if (inp && inp.type !== 'date') inp.value = e.key; return; }
    return;
  }
  // Enter or Space on something that acts like a button
  if ((e.key === 'Enter' || e.key === ' ') && t.matches && t.matches('[role=button]:not(button):not(a), table[data-sort] thead th[data-k]')) { e.preventDefault(); t.click(); }
});
Object.assign(ACT, {
  skipmain: () => { const m = $('#main'); const f = [...m.querySelectorAll(FOCUSABLE)].find(x => x.offsetParent !== null && !x.closest('.backbar')); if (f) f.focus(); }
});
