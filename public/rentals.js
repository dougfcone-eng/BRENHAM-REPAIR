'use strict';
// ---------- Demos & rentals: shop machines lent or rented to customers ----------
const RENT_ST = { available: ['Available', 'c-g'], reserved: ['Reserved', 'c-y'], out: ['Out', 'c-b'], shop: ['REPAIR', 'c-r'], retired: ['No longer in the fleet', 'c-n'] };
const BILL_C = { paid: 'c-g', unpaid: 'c-r', no_charge: 'c-n' };
const REP_C = { awaiting: 'c-r', progress: 'c-y', complete: 'c-g' };
// Heading colors from the workbook: the summary sheets are green, and each Tag sheet has its own
const SHEET_GREEN = '#379F30';
const TAG_COLORS = ['#535FC1', '#BB463C', '#5B3F86', '#356854', '#F1A065', '#0ABABE', '#626E7A', '#BFA128'];
const tagColor = u => u.color || TAG_COLORS[((parseInt(String(u.tag).replace(/\D/g, ''), 10) || 1) - 1) % TAG_COLORS.length];
const RET_C = { good: 'c-g', service: 'c-o', repair: 'c-r', other: 'c-n' };
const hr = v => (v == null || v === '' ? '–' : String(Number(v)));
const rentDays = d => (d ? Math.max(0, Math.round((new Date(today()) - new Date(String(d).slice(0, 10))) / 86400000)) : null);
const rentWhat = u => u.description || u.model_no || 'Machine';
function swapNote(u) {
  if (u.swap_at == null || u.hours == null) return '';
  const left = Number(u.swap_at) - Number(u.hours);
  if (left <= 0) return `<b style="color:var(--cr)">Past ${hr(u.swap_at)} hours: time to swap this unit out</b>`;
  if (left <= 50) return `<b style="color:var(--co)">${hr(left)} hours until the ${hr(u.swap_at)}-hour swap</b>`;
  return `<small class="mut">Swap at ${hr(u.swap_at)} hours</small>`;
}

// Sheet tabs across the top, like the workbook: the summary, then one per tag
function rentTabs(units, active) {
  const mowers = units.filter(u => u.kind !== 'handheld'), hand = units.filter(u => u.kind === 'handheld');
  const tab = (href, label, on, cls = '', color = SHEET_GREEN) => `<a href="${href}" class="rtab ${cls}" style="--hc:${color}" ${on ? 'aria-current="page"' : ''}>${label}</a>`;
  return `<nav class="subnav rsheets" aria-label="Sheets">${tab('#/rentals', 'All tags', active === 'all')}${tab('#/rentals/mowers', 'Demo mowers', active === 'mowers')}
    ${mowers.map(u => tab('#/rental/' + u.id, 'Tag ' + esc(u.tag), active === u.id, '', tagColor(u))).join('')}
    ${hand.length ? tab('#/rentals/handheld', 'Demo 2-stroke', active === 'handheld') : ''}${hand.map(u => tab('#/rental/' + u.id, esc(u.tag), active === u.id)).join('')}</nav>`;
}
const rentStatusCell = u => u.status === 'retired' ? `<td class="rst c-n"><b>Retired</b></td>`
  : `<td class="rst ${RENT_ST[u.status][1]}"><select class="rstsel" data-id="${u.id}" data-was="${u.status}" aria-label="Change the status of ${esc(u.tag)}">
      ${['available', 'reserved', 'out', 'shop'].map(k => `<option value="${k}" ${u.status === k ? 'selected' : ''}>${RENT_ST[k][0]}</option>`).join('')}</select></td>`;
const rentRepairCell = u => `<td class="rst ${REP_C[u.repair_status] || ''}"><select class="rrepsel" data-id="${u.id}" aria-label="Repair status of ${esc(u.tag)}"><option value=""></option>
  ${Object.entries(app.cache.rent.labels.REPAIR).map(([k, v]) => `<option value="${k}" ${u.repair_status === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></td>`;
const pickSel = (cls, id, field, map, cur, colors, blank) => `<select class="rpick ${colors[cur] || ''}" data-id="${id}" data-f="${field}" aria-label="${field}">${blank ? '<option value=""></option>' : ''}
  ${Object.entries(map).map(([k, v]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
document.addEventListener('change', async e => {
  const el = e.target;
  if (!el.classList.contains('rpick')) return;
  try { await POST(`/rental-trips/${el.dataset.id}/pick`, { [el.dataset.f]: el.value }); toast('Saved'); refresh(); } catch (er) { oops(er); refresh(); }
});
const chip = (text, cls) => (text ? `<span class="chip ${cls || ''}">${esc(text)}</span>` : '');
// Changing Status: Out asks who has it and the hours; Available from Out asks the hours coming back, so the trip log stays right
document.addEventListener('change', async e => {
  const el = e.target;
  if (!el.classList.contains('rstsel')) return;
  const id = el.dataset.id, was = el.dataset.was, to = el.value;
  if (to === was) return;
  try {
    if (to === 'out') { if (was === 'shop') await POST(`/rentals/${id}/status`, { status: 'available' }); location.hash = `#/rental/${id}?out`; return; }
    if (was === 'out') { toast(to === 'shop' ? 'Check it in and pick Service Needed or Repair Needed' : 'Check it in: type the hours coming back'); location.hash = `#/rental/${id}?in${to === 'shop' ? '-shop' : ''}`; return; }
    await POST(`/rentals/${id}/status`, { status: to }); toast('Changed to ' + RENT_ST[to][0]);
    refresh();
  } catch (er) { el.value = was; oops(er); }
});
document.addEventListener('change', async e => {
  const el = e.target;
  if (!el.classList.contains('rrepsel')) return;
  try { await POST(`/rentals/${el.dataset.id}/repair`, { repair_status: el.value }); toast('Repair status saved'); refresh(); } catch (er) { oops(er); }
});

// ---------- Typing in a cell: tap it, type, then Enter or tap away to save (Esc puts it back) ----------
const dval = d => (d ? String(d).slice(0, 10) : '');
// Attributes for an editable cell; nothing when this person can't change it
// A cell that saves with PATCH to url as { f: value }
const edp = (url, f, type, v, can = true, cls = '') => (can ? ` class="ed ${cls}" data-edit="patch" data-url="${url}" data-id="1" data-f="${f}" data-type="${type}" data-v="${esc(v == null ? '' : String(v))}"` : (cls ? ` class="${cls}"` : ''));
// A pulldown or checkbox in a sheet that saves with PATCH to its data-url
document.addEventListener('change', async e => {
  const el = e.target.closest('.sheetpick');
  if (!el) return;
  try { await PATCH(el.dataset.url, { [el.dataset.f]: el.type === 'checkbox' ? el.checked : el.value }); toast('Saved'); } catch (er) { oops(er); }
  refresh();
});
// Boxes or a sheet: each person picks, per screen, and it's saved for them
const viewOf = k => (((app.prefs || {}).views || {})[k]) || 'cards';
const viewSwitch = k => `<div class="viewsw noprint" role="group" aria-label="How to show this"><button data-act="viewset" data-k="${k}" data-v="cards" aria-pressed="${viewOf(k) === 'cards'}">▦ Boxes</button><button data-act="viewset" data-k="${k}" data-v="sheet" aria-pressed="${viewOf(k) === 'sheet'}">☰ Sheet</button></div>`;
Object.assign(ACT, { viewset: async d => { await prefsSave({ views: { ...((app.prefs || {}).views || {}), [d.k]: d.v } }); refresh(); } });
const ed = (kind, id, f, type, v, can = true, cls = '') => (can && id
  ? ` class="ed ${cls}" data-edit="${kind}" data-id="${id}" data-f="${f}" data-type="${type}" data-v="${esc(v == null ? '' : String(v))}"`
  : (cls ? ` class="${cls}"` : ''));
document.addEventListener('click', e => {
  const td = e.target.closest('td.ed');
  if (!td || td.querySelector('.cellin') || e.target.closest('a, select, button')) return;
  e.preventDefault(); e.stopPropagation();
  const type = td.dataset.type, old = td.dataset.v, before = td.innerHTML;
  td.innerHTML = `<input class="cellin" type="${type === 'date' ? 'date' : 'text'}" ${type === 'hours' ? 'inputmode="decimal"' : ''} value="${esc(old)}">`;
  const inp = td.querySelector('input'); inp.focus(); if (inp.select && type !== 'date') inp.select();
  let done = false;
  const save = async keep => {
    if (done) return; done = true;
    if (!keep || inp.value.trim() === old) {
      // Nothing changed: put the cell back as it was and go on (Tab moves to the next cell)
      td.innerHTML = before;
      const go = app.focusNext ? findFocus(app.focusNext) : (keep === 'stay' || !keep ? td : null);
      app.focusNext = null;
      if (go) go.focus();
      return;
    }
    if (!app.focusNext && keep === 'stay') app.focusNext = focusKey(td);
    try {
      if (td.dataset.edit === 'patch') await PATCH(td.dataset.url, { [td.dataset.f]: inp.value.trim() });
      else await POST(td.dataset.edit === 'trip' ? `/rental-trips/${td.dataset.id}/cell` : `/rentals/${td.dataset.id}/cell`, { f: td.dataset.f, v: inp.value.trim() });
      toast('Saved');
    } catch (er) { oops(er); }
    refresh();
  };
  inp.addEventListener('keydown', k => {
    if (k.key === 'Enter') { k.preventDefault(); save('stay'); }
    if (k.key === 'Escape') { k.preventDefault(); save(false); }
    // Tab and Shift+Tab save and go to the next or previous cell of the sheet
    if (k.key === 'Tab') { const n = cellNext(td, k.shiftKey ? -1 : 1); if (n) { k.preventDefault(); app.focusNext = focusKey(n); save(true); } }
  });
  inp.addEventListener('blur', () => save(true));
}, true);

// The Tag sheet columns, shared by each Tag sheet and the All tags sheet. Hours and dates on a finished trip are manager-only.
function tripCols(hand, withTag) {
  const { RETURN, BILLING } = app.cache.rent.labels;
  const L = (k, label, cell, extra = {}) => ({ k, label, cell, ...extra });
  const used = t => (t.hours_in != null && t.hours_out != null ? Number(t.hours_in) - Number(t.hours_out) : null);
  const timeOk = t => t.open || isMgr();
  return [
    ...(withTag ? [L('tag', 'TAG', t => `<td class="rtagc"><a href="#/rental/${t.unit_id}" class="tagchip" style="--hc:${tagColor(t)}">${esc(t.tag)}</a></td>`)] : []),
    L('name', 'NAME', t => `<td${ed('trip', t.id, 'renter_name', 'text', t.renter_name)}>${esc(t.renter_name || '')}${t.customer_id ? ` <a href="#/customer/${t.customer_id}" title="Open customer" aria-label="Open customer">↗</a>` : ''}</td>`),
    L('ret', `RETURN STATUS OF ${hand ? 'UNIT' : 'MOWER'}`, t => `<td class="rst">${t.open ? chip('Still out', 'c-b') : pickSel('', t.id, 'return_status', RETURN, t.return_status || '', RET_C, true)}</td>`),
    L('out', 'DATE OUT', t => `<td${ed('trip', t.id, 'out_on', 'date', dval(t.out_on), timeOk(t))}>${t.out_on ? fmtDate(t.out_on) : ''}</td>`),
    L('in', 'DATE IN', t => `<td${ed('trip', t.id, 'in_on', 'date', dval(t.in_on), !t.open && isMgr())}>${t.in_on ? fmtDate(t.in_on) : ''}</td>`),
    L('hout', 'HOURS OUT', t => `<td${ed('trip', t.id, 'hours_out', 'hours', t.hours_out == null ? '' : hr(t.hours_out), timeOk(t), 'n')}>${t.hours_out == null ? '' : hr(t.hours_out)}</td>`, { n: 1, off: hand }),
    L('hin', 'HOURS IN', t => `<td${ed('trip', t.id, 'hours_in', 'hours', t.hours_in == null ? '' : hr(t.hours_in), !t.open && isMgr(), 'n')}>${t.hours_in == null ? '' : hr(t.hours_in)}${used(t) != null && used(t) < 0 ? ' <span title="Hours in is less than hours out" style="color:var(--cr)">⚠</span>' : ''}</td>`, { n: 1, off: hand }),
    L('used', 'Hours used', t => `<td class="n">${used(t) == null || used(t) < 0 ? '' : hr(Math.round(used(t) * 10) / 10)}</td>`, { n: 1, off: true }),
    L('days', 'Days out', t => `<td class="n">${t.out_on ? (t.in_on ? Math.max(0, Math.round((new Date(dval(t.in_on)) - new Date(dval(t.out_on))) / 86400000)) : rentDays(t.out_on)) : ''}</td>`, { n: 1, off: true }),
    L('invoice', 'INVOICE NUMBER (IF NEEDED)', t => `<td${ed('trip', t.id, 'invoice_no', 'text', t.invoice_no)}>${esc(t.invoice_no || '')}</td>`),
    L('notes', 'Notes', t => `<td${ed('trip', t.id, 'notes', 'text', t.notes)}>${esc(t.notes || '')}</td>`),
    L('end_unit', 'Unit Model # & Serial # (listed at the end of term)', t => `<td${ed('trip', t.id, 'end_unit', 'text', t.end_unit)}>${esc(t.end_unit || '')}</td>`),
    L('billing', 'Billing Status', t => `<td class="rst">${pickSel('', t.id, 'billing', BILLING, t.billing, BILL_C)}</td>`, { off: true }),
    L('role', 'Role', t => `<td class="rst">${roleSel(t)}</td>`)
  ];
}

// Change history on a Tag sheet: every change to the unit and its trips, newest first, kept for good
function rentChanges(u) {
  const list = u.changes || [];
  const when = d => new Date(d).toLocaleString('en-US', { timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `<div class="panel rchanges" style="margin-top:14px"><h3 style="margin-top:0">Change history for ${esc(u.tag)}</h3>
    <p class="hint" style="margin-top:0">Every change made on the Demo mowers sheet or this sheet, newest first, with who made it. It can't be edited or deleted.</p>
    ${list.length ? `<div class="scroll"><table class="wtbl"><thead><tr><th>When</th><th>Who</th><th>Trip</th><th>What changed</th><th>Was</th><th>Now</th></tr></thead><tbody>
      ${list.map(h => `<tr><td style="white-space:nowrap">${when(h.at)}</td><td>${esc(h.staff_name || '')}</td><td>${esc(h.renter_name || '')}</td><td><b>${esc(h.what)}</b></td><td class="mut">${esc(h.from_v)}</td><td>${esc(h.to_v)}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="mut" style="margin:0">No changes yet. Changes made from now on show here.</p>'}</div>`;
}

// ---------- Roles: a trip row has no color until a role is picked. Each person can choose their own color for each role. ----------
const rentRoles = () => (app.cache.rent && app.cache.rent.roles) || [];
const roleColor = k => { const r = rentRoles().find(x => x.k === k); return r ? (((app.prefs || {}).row_colors || {})[k] || r.color) : ''; };
const roleRow = t => (roleColor(t.role) ? ` style="--rowc:${roleColor(t.role)}" data-role="1"` : '');
const roleSel = t => `<select class="rpick rolesel" data-id="${t.id}" data-f="role" aria-label="Role" ${roleColor(t.role) ? `style="background:${roleColor(t.role)}"` : ''}><option value="">No role</option>
  ${rentRoles().map(r => `<option value="${r.k}" ${t.role === r.k ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}${t.role && !rentRoles().some(r => r.k === t.role) ? '<option selected value="">(removed role)</option>' : ''}</select>`;
const rolesBtn = () => `<button class="sm rolesbtn noprint" data-act="rolesopen" aria-expanded="${app.cache.rolesOpen ? 'true' : 'false'}">⚙ Role colors</button>`;
const roleKey = () => `<div class="rolekey">${rentRoles().map(r => `<span class="rolechip" style="background:${roleColor(r.k)}">${esc(r.name)}</span>`).join('')}${rolesBtn()}</div>`;
function rolesPanel() {
  if (!app.cache.rolesOpen) return '';
  const list = app.cache.rolesDraft = app.cache.rolesDraft || rentRoles().map(r => ({ ...r }));
  const mine = (app.prefs || {}).row_colors || {};
  const mgr = isMgr();
  return `<div class="panel colspanel rolespanel noprint"><h3 style="margin-top:0">Role colors</h3>
    <p class="hint" style="margin-top:0">Pick a role on a trip and its row takes that role's color. Rows with no role stay white. Tap a color to change it: your colors are saved for you, on any device you sign in on. Nobody else's colors change.${mgr ? ' As a manager you can also rename, add or remove roles for everyone.' : ''}</p>
    ${list.map((r, i) => `<div class="colrow"><span style="display:flex;gap:10px;align-items:center;flex:1">
        <input type="color" class="rolecolor" data-k="${r.k}" value="${mine[r.k] || r.color}" aria-label="Color for ${esc(r.name)}">
        ${mgr ? `<input class="rolename" data-i="${i}" value="${esc(r.name)}" maxlength="40" aria-label="Role name" style="max-width:260px">` : `<b>${esc(r.name)}</b>`}
        ${mine[r.k] ? `<button class="sm" data-act="rolecolorreset" data-k="${r.k}">Use the shop's color</button>` : ''}</span>
      ${mgr ? `<button class="sm" data-act="roledel" data-i="${i}" ${list.length > 1 ? '' : 'disabled'}>Remove</button>` : ''}</div>`).join('')}
    <div class="acts" style="justify-content:flex-start"><button class="pri" data-act="rolesave">Save</button>${mgr ? `<button data-act="roleadd" ${list.length < 12 ? '' : 'disabled'}>+ Add a role</button>` : ''}<button data-act="rolesopen">Close</button></div></div>`;
}
Object.assign(ACT, {
  rolesopen: () => { app.cache.rolesOpen = !app.cache.rolesOpen; app.cache.rolesDraft = null; refresh(); },
  roleadd: () => { const l = app.cache.rolesDraft; keepRoleNames(); let n = 1; while (l.some(r => r.k === 'r' + n)) n++; l.push({ k: 'r' + n, name: 'Role ' + n, color: '#CFE2F3' }); refresh(); },
  roledel: d => { keepRoleNames(); app.cache.rolesDraft.splice(Number(d.i), 1); refresh(); },
  rolecolorreset: async d => { const rc = { ...((app.prefs || {}).row_colors || {}) }; delete rc[d.k]; await prefsSave({ row_colors: rc }); refresh(); },
  rolesave: async () => {
    keepRoleNames();
    const rc = { ...((app.prefs || {}).row_colors || {}) };
    for (const el of document.querySelectorAll('.rolecolor')) {
      const r = app.cache.rolesDraft.find(x => x.k === el.dataset.k);
      if (r && el.value.toUpperCase() !== String(r.color).toUpperCase()) rc[el.dataset.k] = el.value.toUpperCase(); else delete rc[el.dataset.k];
    }
    try {
      if (isMgr()) app.cache.rent.roles = await PUT('/rental-roles', { roles: app.cache.rolesDraft });
      await prefsSave({ row_colors: rc });
      app.cache.rolesOpen = false; app.cache.rolesDraft = null; toast('Role colors saved'); refresh();
    } catch (e) { oops(e); }
  }
});
function keepRoleNames() { for (const el of document.querySelectorAll('.rolename')) { const r = app.cache.rolesDraft[Number(el.dataset.i)]; if (r) r.name = el.value; } }

// ---------- All tags: every trip from every Tag sheet in one list ----------
async function pageAllTags() {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const [d, trips] = await Promise.all([GET('/rentals' + (app.cache.rentAll ? '?all=1' : '')), GET('/rental-trips')]);
  app.cache.rent = d;
  const f = app.cache.allTagF || '';
  const list = trips.filter(t => !f || (f === 'out' ? t.open : String(t.unit_id) === f));
  const cols = tripCols(false, true);
  const key = 'rent_all';
  const shown = colsShown(key, cols);
  (app.cache.colDefs = app.cache.colDefs || {})[key] = cols;
  frame('#/sales', `${salesNav('#/rentals')}
    <div class="bar"><h2>Demos & rentals</h2><span class="mut">${list.length} trip${list.length === 1 ? '' : 's'}</span>
      <label style="max-width:260px">Show<select id="allf"><option value="">All tags</option><option value="out" ${f === 'out' ? 'selected' : ''}>Out right now</option>
        ${d.units.map(u => `<option value="${u.id}" ${f === String(u.id) ? 'selected' : ''}>${esc(u.kind === 'handheld' ? u.tag : 'Tag ' + u.tag)}</option>`).join('')}</select></label></div>
    ${rentTabs(d.units, 'all')}
    ${roleKey()}${rolesPanel()}
    ${colsPanel(key, cols)}
    <div class="scroll"><table class="wtbl rsheet rentlog ${colsFixed(key)}" data-colkey="${key}" style="${colsWidth(key, shown, isMgr() ? 0 : 0)}--sheethead:${SHEET_GREEN}" data-head="1"><thead><tr>${gearTh(key)}${thCells(key, shown)}</tr></thead><tbody>
      ${list.map((t, i) => `<tr class="${t.open ? 'open' : ''} ${i % 2 ? 'alt' : ''}"${roleRow(t)}><td class="noprint" style="box-shadow:inset 5px 0 0 ${tagColor(t)}"></td>${shown.map(c => c.cell(t)).join('')}</tr>`).join('') || '<tr><td colspan="20" class="mut">No trips yet.</td></tr>'}
    </tbody></table></div>
    <p class="hint">Tap a cell to type in it. Tap a tag to open that unit's sheet. ${isMgr() ? '' : 'Only a manager can change hours or dates on a finished trip.'}</p>`);
}
document.addEventListener('change', e => { if (e.target.id === 'allf') { app.cache.allTagF = e.target.value; refresh(); } });

// Column setup: the gear on the left of a sheet opens a list of its columns to show, hide and reorder.
// Saved for the person signed in, so it follows them to any device. Nobody else's columns change.
function colsLoad(key, cols) {
  const saved = ((app.prefs || {}).sheet_columns || {})[key] || [];
  const byK = Object.fromEntries(cols.map(c => [c.k, c]));
  const out = saved.filter(x => byK[x.k]).map(x => ({ k: x.k, on: !!x.on }));
  for (const c of cols) if (!out.some(x => x.k === c.k)) out.push({ k: c.k, on: !c.off }); // columns added later go at the end
  return out;
}
function colsShown(key, cols) {
  const byK = Object.fromEntries(cols.map(c => [c.k, c]));
  const shown = colsLoad(key, cols).filter(x => x.on).map(x => byK[x.k]);
  return shown.length ? shown : cols.filter(c => !c.off);
}
const gearTh = key => `<th class="noprint gearth"><button class="gear" data-act="colsopen" data-key="${key}" title="Choose and order the columns" aria-label="Choose and order the columns">⚙</button></th>`;
function colsPanel(key, cols) {
  if (app.cache.colsOpen !== key) return '';
  const byK = Object.fromEntries(cols.map(c => [c.k, c]));
  const list = colsLoad(key, cols);
  return `<div class="panel colspanel noprint"><h3 style="margin-top:0">Columns</h3>
    <p class="hint" style="margin-top:0">Check the columns to show. To move a column, drag its heading left or right, or use the arrows here. To make it wider or narrower, drag the right edge of its heading. Saved for you, on any device you sign in on. Nobody else's columns change.</p>
    ${list.map((x, i) => `<div class="colrow"><label class="chk"><input type="checkbox" data-act="colson" data-key="${key}" data-k="${x.k}" ${x.on ? 'checked' : ''}> ${esc(byK[x.k].label)}</label>
      <span><button class="sm" data-act="colsmove" data-key="${key}" data-k="${x.k}" data-d="-1" ${i ? '' : 'disabled'} aria-label="Move up">▲</button><button class="sm" data-act="colsmove" data-key="${key}" data-k="${x.k}" data-d="1" ${i < list.length - 1 ? '' : 'disabled'} aria-label="Move down">▼</button></span></div>`).join('')}
    <div class="acts" style="justify-content:flex-start"><button class="pri" data-act="colsopen" data-key="${key}">Done</button><button data-act="colsreset" data-key="${key}">Back to the spreadsheet's columns</button></div></div>`;
}
// Spreadsheet-style headings: drag a heading left or right to move the column, drag its right edge to resize it.
// Works with a finger or a mouse. Saved for the person signed in.
const colW = key => (((app.prefs || {}).sheet_widths || {})[key]) || {};
// With saved widths the table is exactly as wide as its columns (gear 44px, plus the buttons column)
// Narrowest a column can be and still read well (the gear and button columns keep their own widths)
const colMin = k => (!k ? 0 : k === 'status' || k === 'ret' ? 130 : k === 'tag' || k === 'days' ? 70 : k === 'hours' || k === 'hout' || k === 'hin' || k === 'used' ? 90 : 110);
const colsWidth = (key, shown, extra) => { const w = colW(key); if (!Object.keys(w).length) return '';
  return `width:${44 + extra + shown.reduce((n, c) => n + (w[c.k] || 140), 0)}px;`; };
const colsFixed = key => (Object.keys(colW(key)).length ? 'fixedcols' : '');
const thCells = (key, shown) => shown.map(c => { const w = colW(key)[c.k];
  return `<th data-k="${c.k}" class="mv${c.n ? ' n' : ''}${c.wait ? ' waith' : ''}" ${w ? `style="width:${w}px"` : ''}><span class="thl">${esc(c.label)}</span><span class="colgrip" aria-hidden="true"></span></th>`; }).join('');
async function prefsSave(patch) {
  try { app.prefs = await PUT('/my-prefs', { sheet_columns: (app.prefs || {}).sheet_columns || {}, sheet_widths: (app.prefs || {}).sheet_widths || {}, row_colors: (app.prefs || {}).row_colors || {}, views: (app.prefs || {}).views || {}, ...patch }); } catch (e) { oops(e); }
}
let colDrag = null;
document.addEventListener('pointerdown', e => {
  const th = e.target.closest('table[data-colkey] th[data-k]');
  if (!th || e.button > 0) return;
  const table = th.closest('table'), key = table.dataset.colkey;
  const grip = e.target.closest('.colgrip');
  colDrag = { th, table, key, grip: !!grip, x0: e.clientX, w0: th.getBoundingClientRect().width, moved: false, id: e.pointerId };
  if (grip) {
    // Fix every column at its current width first, so only this one changes
    if (!table.classList.contains('fixedcols')) { let tw = 0; for (const h of table.querySelectorAll('thead th')) { const w = Math.max(h.getBoundingClientRect().width, colMin(h.dataset.k)); tw += w; h.style.width = w + 'px'; } table.style.width = tw + 'px'; table.classList.add('fixedcols'); }
    e.preventDefault();
  }
  th.setPointerCapture?.(e.pointerId);
});
document.addEventListener('pointermove', e => {
  const d = colDrag; if (!d || e.pointerId !== d.id) return;
  const dx = e.clientX - d.x0;
  if (d.grip) {
    d.moved = true; d.th.style.width = Math.max(Math.min(colMin(d.th.dataset.k), 60), Math.min(900, d.w0 + dx)) + 'px';
    d.table.style.width = [...d.table.querySelectorAll('thead th')].reduce((n, h) => n + parseFloat(h.style.width || h.getBoundingClientRect().width), 0) + 'px';
    return;
  }
  if (!d.moved && Math.abs(dx) < 10) return;
  d.moved = true; d.th.classList.add('dragging');
  for (const h of d.table.querySelectorAll('thead th[data-k]')) h.classList.remove('dropl', 'dropr');
  const over = [...d.table.querySelectorAll('thead th[data-k]')].find(h => { const r = h.getBoundingClientRect(); return e.clientX >= r.left && e.clientX < r.right; });
  d.over = over && over !== d.th ? over : null;
  if (d.over) { const r = d.over.getBoundingClientRect(); d.after = e.clientX > r.left + r.width / 2; d.over.classList.add(d.after ? 'dropr' : 'dropl'); }
});
const colDragEnd = async e => {
  const d = colDrag; if (!d || e.pointerId !== d.id) return;
  colDrag = null;
  d.th.classList.remove('dragging');
  for (const h of d.table.querySelectorAll('thead th[data-k]')) h.classList.remove('dropl', 'dropr');
  if (!d.moved) return;
  window.__colDragged = Date.now(); // the click that follows a drag does nothing
  if (d.grip) {
    const all = { ...((app.prefs || {}).sheet_widths || {}) };
    const m = {};
    for (const h of d.table.querySelectorAll('thead th[data-k]')) m[h.dataset.k] = Math.round(h.getBoundingClientRect().width);
    all[d.key] = m;
    await prefsSave({ sheet_widths: all });
    return;
  }
  if (!d.over || e.type === 'pointercancel') return;
  // New order: the full list (hidden columns too), with the dragged column moved next to the one it was dropped on
  const panelCols = app.cache.colDefs?.[d.key];
  if (!panelCols) return;
  const l = colsLoad(d.key, panelCols);
  const from = l.findIndex(x => x.k === d.th.dataset.k);
  const [item] = l.splice(from, 1);
  let to = l.findIndex(x => x.k === d.over.dataset.k);
  if (d.after) to++;
  l.splice(to, 0, item);
  const all = { ...((app.prefs || {}).sheet_columns || {}) }; all[d.key] = l;
  await prefsSave({ sheet_columns: all });
  refresh();
};
document.addEventListener('pointerup', colDragEnd);
document.addEventListener('pointercancel', colDragEnd);
document.addEventListener('click', e => { if (window.__colDragged && Date.now() - window.__colDragged < 400 && e.target.closest('table[data-colkey] thead')) { e.stopPropagation(); e.preventDefault(); } }, true);

async function colsSave(key, list) {
  const all = { ...((app.prefs || {}).sheet_columns || {}) };
  if (list) all[key] = list; else delete all[key];
  await prefsSave({ sheet_columns: all });
  refresh();
}
// The panel's current list (in screen order) is read back from the page, so it holds every column
const colsFromPanel = () => [...document.querySelectorAll('.colspanel [data-act=colson]')].map(c => ({ k: c.dataset.k, on: c.checked }));
Object.assign(ACT, {
  colsopen: d => { app.cache.colsOpen = app.cache.colsOpen === d.key ? null : d.key; refresh(); },
  colson: d => {
    const l = colsFromPanel();
    if (!l.some(x => x.on)) { toast('Keep at least one column.'); refresh(); return; }
    colsSave(d.key, l);
  },
  colsmove: d => {
    const l = colsFromPanel(), i = l.findIndex(x => x.k === d.k), j = i + Number(d.d);
    if (i < 0 || j < 0 || j >= l.length) return;
    [l[i], l[j]] = [l[j], l[i]];
    colsSave(d.key, l);
  },
  colsreset: async d => { const w = { ...((app.prefs || {}).sheet_widths || {}) }; delete w[d.key]; await prefsSave({ sheet_widths: w }); toast('Columns back to the spreadsheet layout'); colsSave(d.key, null); }
});

async function pageRentals(which) {
  if (!which || which === 'all') return pageAllTags();
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const d = app.cache.rent = await GET('/rentals' + (app.cache.rentAll ? '?all=1' : ''));
  const hand = which === 'handheld';
  const list = d.units.filter(u => (u.kind === 'handheld') === hand);
  const count = s => list.filter(u => u.status === s).length;
  const B = d.labels.BILLING;
  const who = u => (u.status === 'out' ? `${esc(u.customer_name || u.renter_name || '')}${u.customer_id ? ` <a href="#/customer/${u.customer_id}" title="Open customer" aria-label="Open customer">↗</a>` : ''}` : '');
  const act = u => `<td class="noprint">${u.status === 'out' ? `<a class="btnlink sm c-b" href="#/rental/${u.id}?in">Check in</a>` : u.status === 'available' || u.status === 'reserved' ? `<a class="btnlink sm" href="#/rental/${u.id}?out">Check out</a>` : ''}</td>`;
  const C = (k, label, cell, extra = {}) => ({ k, label, cell, ...extra });
  const outDate = u => (u.status === 'out' && u.out_on ? fmtDate(u.out_on) : '');
  const cols = hand ? [
    C('model', 'MODEL', u => `<td${ed('unit', u.id, 'model_no', 'text', u.model_no, isMgr())}><a href="#/rental/${u.id}"><b>${esc(u.model_no || u.description)}</b></a></td>`),
    C('serial', 'Serial#', u => `<td${ed('unit', u.id, 'serial', 'text', u.serial, isMgr(), 'mono')}>${esc(u.serial)}</td>`),
    C('status', 'Status', rentStatusCell),
    C('renter', "Renter's Name", u => `<td${ed('trip', u.status === 'out' && u.trip_id, 'renter_name', 'text', u.renter_name)}>${who(u)}</td>`),
    C('out', 'Date Out', u => `<td${ed('trip', u.status === 'out' && u.trip_id, 'out_on', 'date', dval(u.out_on))}>${outDate(u)}</td>`),
    C('in', 'Date In', u => `<td>${u.status !== 'out' && u.last_trip?.in_on ? fmtDate(u.last_trip.in_on) : ''}</td>`),
    C('billing', 'Billing Status', u => `<td class="rst">${u.status === 'out' && u.trip_id ? pickSel('', u.trip_id, 'billing', B, u.billing, BILL_C) : ''}</td>`),
    C('repair', 'Repair Status (if needed)', rentRepairCell),
    C('wait', 'WAIT LIST (1st available)', u => `<td>${esc(u.wait_names || '')}</td>`, { wait: 1 }),
    C('days', 'Days out', u => `<td class="n">${u.status === 'out' && u.out_on ? rentDays(u.out_on) : ''}</td>`, { off: true, n: 1 }),
    C('notes', 'Unit notes', u => `<td${ed('unit', u.id, 'notes', 'text', u.notes, isMgr())}>${esc(u.notes || '')}</td>`, { off: true })
  ] : [
    C('tag', 'Tag', u => `<td class="rtagc"><a href="#/rental/${u.id}" class="tagchip" style="--hc:${tagColor(u)}">${esc(u.tag)}</a></td>`),
    C('unit', 'Unit', u => `<td${ed('unit', u.id, 'description', 'text', u.description, isMgr())}>${esc(rentWhat(u))}${u.swap_at != null && u.hours != null && Number(u.swap_at) - Number(u.hours) <= 50 ? `<br>${swapNote(u)}` : ''}</td>`),
    C('status', 'Status', rentStatusCell),
    C('renter', "Renter's Name", u => `<td${ed('trip', u.status === 'out' && u.trip_id, 'renter_name', 'text', u.renter_name)}>${who(u)}</td>`),
    C('out', 'Date Out', u => `<td${ed('trip', u.status === 'out' && u.trip_id, 'out_on', 'date', dval(u.out_on))}>${outDate(u)}</td>`),
    C('hours', 'Hours OUT', u => u.status === 'out' ? `<td${ed('trip', u.trip_id, 'hours_out', 'hours', hr(u.hours_out), true, 'n')}>${hr(u.hours_out)}</td>` : `<td${ed('unit', u.id, 'hours', 'hours', u.hours == null ? '' : hr(u.hours), isMgr(), 'n')}>${hr(u.hours)}</td>`, { n: 1 }),
    C('billing', 'Billing Status', u => `<td class="rst">${u.status === 'out' && u.trip_id ? pickSel('', u.trip_id, 'billing', B, u.billing, BILL_C) : ''}</td>`),
    C('repair', 'Repair Status (if needed)', rentRepairCell),
    C('wait', 'WAIT LIST (1st available)', u => `<td>${esc(u.wait_names || '')}</td>`, { wait: 1 }),
    C('model', 'Model #', u => `<td${ed('unit', u.id, 'model_no', 'text', u.model_no, isMgr())}>${esc(u.model_no || '')}</td>`, { off: true }),
    C('serial', 'Serial #', u => `<td${ed('unit', u.id, 'serial', 'text', u.serial, isMgr(), 'mono')}>${esc(u.serial || '')}</td>`, { off: true }),
    C('days', 'Days out', u => `<td class="n">${u.status === 'out' && u.out_on ? rentDays(u.out_on) : ''}</td>`, { off: true, n: 1 }),
    C('owner', 'Demo or rental', u => `<td>${u.owner === 'rental' ? 'BRC owned rental' : 'Demo'}</td>`, { off: true }),
    C('notes', 'Unit notes', u => `<td${ed('unit', u.id, 'notes', 'text', u.notes, isMgr())}>${esc(u.notes || '')}</td>`, { off: true })
  ];
  const tkey = hand ? 'rent_hand' : 'rent_mowers';
  const shown = colsShown(tkey, cols);
  (app.cache.colDefs = app.cache.colDefs || {})[tkey] = cols;
  const rows = list.map((u, i) => `<tr class="${i % 2 ? 'alt' : ''}"><td class="noprint"></td>${shown.map(c => c.cell(u)).join('')}${act(u)}</tr>`).join('');
  const anyWaits = d.waits.filter(w => !w.unit_id);
  frame('#/sales', `${salesNav('#/rentals')}
    <div class="bar"><h2>Demos & rentals</h2><span class="mut">${count('available')} available · ${count('reserved')} reserved · ${count('out')} out · ${count('shop')} in REPAIR</span>
      ${isMgr() ? '<button data-act="rentedit" data-id="">+ Add a unit</button>' : ''}</div>
    ${rentTabs(d.units, hand ? 'handheld' : 'mowers')}
    <div id="rentform"></div>
    ${colsPanel(tkey, cols)}
    <div class="scroll"><table class="wtbl rsheet ${colsFixed(tkey)}" data-colkey="${tkey}" style="${colsWidth(tkey, shown, 160)}--sheethead:${SHEET_GREEN}" data-head="1"><thead><tr>${gearTh(tkey)}${thCells(tkey, shown)}<th class="noprint actth" style="width:160px"></th></tr></thead>
      <tbody>${rows || '<tr><td colspan="20" class="mut">No units yet. A manager can add them, or bring in your demo spreadsheet below.</td></tr>'}</tbody></table></div>
    <p class="hint">This sheet is how things stand now. Tap a cell to type in it. Every change made here is kept for good in that unit's Change history on its Tag sheet. Tap a tag, or its tab at the top, to open it.${isMgr() ? '' : ' Only a manager can change a unit\'s details.'}</p>
    <div class="panel" style="margin-top:16px"><h3 style="margin-top:0">Wait list for the first one available</h3>
      ${anyWaits.length ? `<div class="list">${anyWaits.map(w => `<div class="c-y" style="display:flex;gap:10px;align-items:center;justify-content:space-between"><span><b>${esc(w.customer_name || w.renter_name)}</b>${w.note ? ' · ' + esc(w.note) : ''} <small class="mut">since ${fmtDate(w.created_at)}</small></span><button class="sm" data-act="rentwaitdel" data-id="${w.id}">Remove</button></div>`).join('')}</div>` : '<p class="mut" style="margin:0">Nobody.</p>'}
      ${rentWaitForm('')}</div>
    <p class="hint"><label class="chk" style="display:inline-flex"><input type="checkbox" data-act="rentall" ${app.cache.rentAll ? 'checked' : ''}> Show units no longer in the fleet</label></p>
    ${isMgr() ? `<details class="panel" style="margin-top:16px"><summary><b>Bring in your demo spreadsheet</b> (Excel .xlsx)</summary>
      <p class="hint">The summary sheet (#1, #2… with Status) and the "Tag #1", "Tag #2"… sheets with each trip. Units are matched by tag, so running it twice does not double the trips. Renters are matched to customers by name.</p>
      <label>Excel file<input type="file" id="rentfile" accept=".xlsx"></label><div id="rentimp"></div></details>` : ''}`);
}

function rentWaitForm(unitId) {
  return `<form data-form="rentwait" data-unit="${unitId}" style="margin-top:10px"><div class="row">
    <label>Add someone to the wait list: phone or name<input class="rentcs" data-act-input="rentcust" data-target="#rwres${unitId}" autocomplete="off" placeholder="Start typing, or just type their name"></label>
    <label>Note<input name="note" placeholder="Wants it Saturday…"></label></div><input type="hidden" name="customer_id"><input type="hidden" name="renter_name">
    <div id="rwres${unitId}" class="pick"></div><button>Add to the wait list</button></form>`;
}

async function pageRental(id) {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const u = app.cache.rentUnit = await GET('/rentals/' + id);
  const { RETURN, BILLING } = (app.cache.rent || await GET('/rentals')).labels;
  app.cache.rentLabels = { RETURN, BILLING };
  const used = t => (t.hours_in != null && t.hours_out != null ? Number(t.hours_in) - Number(t.hours_out) : null);
  const closed = u.history.filter(t => !t.open);
  const totalHrs = closed.reduce((n, t) => n + Math.max(0, used(t) || 0), 0);
  const waits = u.wait_list;
  const opts = (o, cur) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
  if (!app.cache.rent) app.cache.rent = await GET('/rentals');
  const hand = u.kind === 'handheld';
  const lcols = tripCols(hand);
  const lkey = hand ? 'rent_log_hand' : 'rent_log';
  const lshown = colsShown(lkey, lcols);
  (app.cache.colDefs = app.cache.colDefs || {})[lkey] = lcols;
  const want = (location.hash.split('?')[1] || '');
  frame('#/sales', `${salesNav('#/rentals')}
    <div class="bar"><h2>Demos & rentals</h2>${isMgr() ? `<button data-act="rentedit" data-id="${u.id}">Change unit details</button>` : ''}</div>
    ${rentTabs(app.cache.rent.units, u.id)}
    <div id="rentform"></div>
    <div class="rsheethead" style="--hc:${hand ? SHEET_GREEN : tagColor(u)}"><span class="rtag">${esc(u.kind === 'handheld' ? u.tag : 'Tag ' + u.tag)}</span>
      <b>${esc(u.model_no || u.description)}</b>${u.serial ? `<span class="mono">S# ${esc(u.serial)}</span>` : ''}${u.description && u.model_no && u.description !== u.model_no ? `<span>${esc(u.description)}</span>` : ''}
      <span>${hr(u.hours)} hours</span><span>${u.owner === 'rental' ? 'BRC owned / Commercial rental' : 'Demo'}</span>${pill(RENT_ST[u.status])}
      ${swapNote(u) ? `<span>${swapNote(u)}</span>` : ''}${u.notes ? `<span class="mut">${esc(u.notes)}</span>` : ''}</div>
    ${roleKey()}${rolesPanel()}
    ${colsPanel(lkey, lcols)}
    <div class="scroll"><table class="wtbl rsheet rentlog ${colsFixed(lkey)}" data-colkey="${lkey}" style="${colsWidth(lkey, lshown, isMgr() ? 80 : 0)}--sheethead:${hand ? SHEET_GREEN : tagColor(u)}" data-head="1"><thead><tr>${gearTh(lkey)}${thCells(lkey, lshown)}${isMgr() ? '<th class="noprint actth" style="width:80px"></th>' : ''}</tr></thead><tbody>
      ${u.history.map((t, i) => `<tr class="${t.open ? 'open' : ''} ${i % 2 ? 'alt' : ''}"${roleRow(t)}><td class="noprint"></td>${lshown.map(c => c.cell(t)).join('')}
        ${isMgr() ? `<td class="noprint"><button class="sm" data-act="renttripfix" data-id="${t.id}">Fix</button></td>` : ''}</tr>
        <tr id="rtf${t.id}" hidden><td colspan="20"></td></tr>`).join('') || '<tr><td colspan="20" class="mut">No trips yet.</td></tr>'}
      </tbody></table></div>
    <p class="hint">${closed.length} trips · ${hr(Math.round(totalHrs * 10) / 10)} hours used. Only a manager can fix a trip's hours or dates. Every change is kept in the Change history below.</p>
    ${u.status === 'out' ? `<form class="form panel" data-form="rentin" style="max-width:none;margin-top:14px"><h3 style="margin-top:0">Check it back in</h3>
        <p>Out to <b>${esc(u.customer_name || u.renter_name || 'not filled in')}</b>${u.out_on ? ` since ${fmtDate(u.out_on)}` : ''} at <b>${hr(u.hours_out)}</b> hours · ${esc(BILLING[u.billing] || '')}</p>
        <div class="row"><label>Date back<input type="date" name="in_on" value="${today()}"></label><label>Hours on the meter now<input name="hours_in" inputmode="decimal" required placeholder="${hr(u.hours_out)} or more"></label>
          <label>Invoice number (if any)<input name="invoice_no"></label></div>
        <p style="margin:6px 0"><b>How did it come back?</b></p>
        <div class="rentret">${Object.entries(RETURN).map(([k, v]) => `<label class="${RET_C[k]}"><input type="radio" name="return_status" value="${k}" ${k === 'good' ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div>
        <div class="row"><label>Billing<select name="billing">${opts(BILLING, u.billing)}</select></label><label>Notes (what was done, damage, mud…)<input name="notes" placeholder="Sharpened blades, topped off oil"></label></div>
        <p class="hint">Service Needed or Repair Needed marks it REPAIR until someone changes it to Available.</p>
        <button class="pri" style="min-height:58px;font-size:18px">Check in ${esc(u.tag)}</button></form>` : ''}

    ${u.status === 'shop' ? `<div class="panel c-o" style="margin-top:14px"><p style="margin-top:0"><b>In for REPAIR</b>${u.repair_status ? ` · ${esc(app.cache.rent.labels.REPAIR[u.repair_status])}` : ''}. When the work is done, change it to Available.</p><button class="pri" data-act="rentready" style="min-height:56px;font-size:18px">Change to Available</button></div>` : ''}

    ${u.status === 'available' || u.status === 'reserved' ? `<form class="form panel" data-form="rentout" style="max-width:none;margin-top:14px"><h3 style="margin-top:0">Check it out</h3>
        ${waits.length ? `<p class="warn c-y">On the wait list: ${waits.map(w => `<b>${esc(w.customer_name || w.renter_name)}</b>${w.unit_id ? '' : ' (first available)'}`).join(', ')}</p>` : ''}
        <label>Customer: phone or name<input class="rentcs" data-act-input="rentcust" data-target="#rores" autocomplete="off" placeholder="Start typing, or just type their name"></label>
        <input type="hidden" name="customer_id"><input type="hidden" name="renter_name"><div id="rores" class="pick"></div>
        <div class="row"><label>Date out<input type="date" name="out_on" value="${today()}"></label><label>Hours on the meter now<input name="hours_out" inputmode="decimal" required value="${u.hours == null ? '' : hr(u.hours)}"></label>
          <label>Billing<select name="billing">${opts(BILLING, 'no_charge')}</select></label></div>
        <label>Notes<input name="notes" placeholder="Trying it before buying, needs it back Friday…"></label>
        <button class="pri" style="min-height:58px;font-size:18px">Check out ${esc(u.tag)}</button></form>` : ''}

    <div class="panel" style="margin-top:14px"><h3 style="margin-top:0">Wait list for ${esc(u.tag)}</h3>
      ${waits.filter(w => w.unit_id).map(w => `<p style="display:flex;justify-content:space-between;gap:10px"><span><b>${esc(w.customer_name || w.renter_name)}</b>${w.note ? ' · ' + esc(w.note) : ''}</span><button class="sm" data-act="rentwaitdel" data-id="${w.id}">Remove</button></p>`).join('') || '<p class="mut" style="margin:0">Nobody waiting for this one.</p>'}
      ${rentWaitForm(u.id)}</div>
    ${rentChanges(u)}`);
  if (want) document.querySelector(want.startsWith('in') ? '[data-form=rentin]' : '[data-form=rentout]')?.scrollIntoView({ block: 'start' });
  if (want === 'in-shop') { const r = document.querySelector('[name=return_status][value=service]'); if (r) r.checked = true; }
  document.querySelector(want.startsWith('in') ? '[name=hours_in]' : want === 'out' ? '[data-form=rentout] .rentcs' : 'x')?.focus();
}

function rentUnitForm(u) {
  const v = u || { kind: 'mower', owner: 'demo' };
  return `<form class="form panel" data-form="rentunit" data-id="${u ? u.id : ''}" style="max-width:none;margin:0 0 14px"><h3 style="margin-top:0">${u ? 'Change ' + esc(u.tag) : 'Add a demo or rental unit'}</h3>
    <div class="row"><label>Tag<input name="tag" required value="${esc(v.tag || '')}" placeholder="#9"></label><label>What it is<input name="description" value="${esc(v.description || '')}" placeholder='61" Tiger Cat II'></label>
      <label>Kind<select name="kind"><option value="mower" ${v.kind === 'mower' ? 'selected' : ''}>Mower</option><option value="handheld" ${v.kind === 'handheld' ? 'selected' : ''}>Handheld (trimmer, blower, saw)</option></select></label></div>
    <div class="row"><label>Model number<input name="model_no" value="${esc(v.model_no || '')}"></label><label>Serial number<input name="serial" value="${esc(v.serial || '')}"></label>
      <label>Whose<select name="owner"><option value="demo" ${v.owner === 'demo' ? 'selected' : ''}>Demo (new, will be sold)</option><option value="rental" ${v.owner === 'rental' ? 'selected' : ''}>Shop-owned rental</option></select></label></div>
    <div class="row"><label>Hours on the meter<input name="hours" inputmode="decimal" value="${v.hours == null ? '' : hr(v.hours)}"></label><label>Swap the unit out at (hours)<input name="swap_at" inputmode="decimal" value="${v.swap_at == null ? '' : hr(v.swap_at)}" placeholder="e.g. 800"></label></div>
    <label>Notes<input name="notes" value="${esc(v.notes || '')}"></label>
    ${u ? `<label class="chk"><input type="checkbox" name="retired" ${u.status === 'retired' ? 'checked' : ''} ${u.status === 'out' ? 'disabled' : ''}> No longer in the fleet (sold or swapped out)</label>` : ''}
    <div class="acts" style="justify-content:flex-start"><button class="pri">Save</button><button type="button" data-act="rentformclose">Cancel</button></div></form>`;
}

// Customer pick on the check-out and wait-list forms: pick from the list, or the typed name is kept as is
document.addEventListener('input', e => {
  const el = e.target;
  if (el.dataset.actInput !== 'rentcust') return;
  const form = el.closest('form');
  form.customer_id.value = ''; form.renter_name.value = el.value.trim();
  customerSearch(el, el.dataset.target, c => `<button type="button" class="sm pri" data-act="rentpick" data-id="${c.id}" data-name="${esc(c.name)}">Pick</button>`);
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'rentfile') return;
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return oops(new Error('That file is over 5 MB.'));
  const bytes = new Uint8Array(await file.arrayBuffer()); let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  app.cache.rentXlsx = btoa(bin);
  rentImport(false);
});
async function rentImport(go) {
  const out = $('#rentimp');
  out.innerHTML = '<p class="mut">Reading…</p>';
  try {
    const r = await POST('/rentals/import', { xlsx: app.cache.rentXlsx, go });
    if (!go) {
      out.innerHTML = `<p>Found <b>${r.units} units</b> and <b>${r.trips} trips</b>.</p>
        <div class="scroll"><table class="wtbl"><thead><tr><th>Tag</th><th>Machine</th><th>Serial</th><th>Now</th><th class="n">Hours</th><th class="n">Trips</th></tr></thead><tbody>
        ${r.list.map(u => `<tr><td><b>${esc(u.tag)}</b></td><td>${esc(u.what)}</td><td class="mono">${esc(u.serial)}</td><td>${esc(RENT_ST[u.status][0])}</td><td class="n">${hr(u.hours)}</td><td class="n">${u.trips}</td></tr>`).join('')}</tbody></table></div>
        ${r.problems.length ? `<p class="warn c-o">${r.problems.map(esc).join('<br>')}</p>` : ''}
        <p class="hint">Dates the spreadsheet has typed wrong (like "0p" or "6/3/0225") come in blank. A manager can fill them in with Fix.</p>
        <button class="pri" data-act="rentimpgo">Bring these in</button>`;
    } else {
      out.innerHTML = `<p class="warn c-g">${r.added} units added${r.updated ? `, ${r.updated} already here` : ''}. ${r.trips_added} trips brought in, ${r.matched} matched to a customer.${r.kept.length ? ` Kept the trips already in the system for ${r.kept.map(esc).join(', ')}.` : ''}</p>`;
      app.cache.rentXlsx = null;
      setTimeout(refresh, 1500);
    }
  } catch (er) { out.innerHTML = ''; oops(er); }
}

Object.assign(ACT, {
  rentpick: (d, el) => {
    const form = el.closest('form');
    form.customer_id.value = d.id; form.renter_name.value = d.name;
    const inp = form.querySelector('.rentcs'); inp.value = d.name;
    form.querySelector('.pick').innerHTML = `<p class="mut">Picked <b>${esc(d.name)}</b>.</p>`;
  },
  rentall: () => { app.cache.rentAll = !app.cache.rentAll; refresh(); },
  rentedit: d => {
    $('#rentform').innerHTML = rentUnitForm(d.id ? app.cache.rentUnit : null);
    $('#rentform').scrollIntoView({ behavior: 'smooth' });
  },
  rentformclose: () => { $('#rentform').innerHTML = ''; },
  rentreadyid: async d => { try { await POST(`/rentals/${d.id}/ready`, {}); toast('Back to available'); refresh(); } catch (e) { oops(e); } },
  rentready: async () => { try { await POST(`/rentals/${app.cache.rentUnit.id}/status`, { status: 'available' }); toast('Changed to Available'); refresh(); } catch (e) { oops(e); } },
  rentwaitdel: async d => { try { await api('DELETE', '/rental-waits/' + d.id); refresh(); } catch (e) { oops(e); } },
  rentimpgo: () => rentImport(true),
  renttripfix: d => {
    const t = app.cache.rentUnit.history.find(x => x.id === Number(d.id));
    const { RETURN, BILLING } = app.cache.rentLabels;
    const row = $('#rtf' + t.id); row.hidden = !row.hidden;
    const o = (m, cur) => Object.entries(m).map(([k, v]) => `<option value="${k}" ${k === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
    row.firstElementChild.innerHTML = `<form class="form" data-form="renttrip" data-id="${t.id}" style="max-width:none;margin:6px 0">
      <div class="row"><label>Renter<input name="renter_name" value="${esc(t.renter_name)}"></label><label>Date out<input type="date" name="out_on" value="${t.out_on ? String(t.out_on).slice(0, 10) : ''}"></label>
        <label>Date in<input type="date" name="in_on" value="${t.in_on ? String(t.in_on).slice(0, 10) : ''}" ${t.open ? 'disabled' : ''}></label></div>
      <div class="row"><label>Hours out<input name="hours_out" inputmode="decimal" value="${t.hours_out == null ? '' : hr(t.hours_out)}"></label><label>Hours in<input name="hours_in" inputmode="decimal" value="${t.hours_in == null ? '' : hr(t.hours_in)}" ${t.open ? 'disabled' : ''}></label>
        <label>Came back<select name="return_status" ${t.open ? 'disabled' : ''}><option value="">–</option>${o(RETURN, t.return_status)}</select></label><label>Billing<select name="billing">${o(BILLING, t.billing)}</select></label></div>
      <div class="row"><label>Invoice<input name="invoice_no" value="${esc(t.invoice_no || '')}"></label><label>Notes<input name="notes" value="${esc(t.notes || '')}"></label><label>Unit model # & serial # (end of term)<input name="end_unit" value="${esc(t.end_unit || '')}"></label></div>
      <button class="pri">Save the fix</button></form>`;
  }
});
Object.assign(FORM, {
  rentout: async f => {
    try { await POST(`/rentals/${app.cache.rentUnit.id}/out`, f); toast(`${app.cache.rentUnit.tag} checked out`); refresh(); } catch (e) { oops(e); }
  },
  rentin: async f => {
    const u = app.cache.rentUnit;
    if (u.hours_out != null && Number(f.hours_in) - Number(u.hours_out) > 200 && !confirm(`That is ${hr(Number(f.hours_in) - Number(u.hours_out))} hours on one trip. Is the meter reading right?`)) return;
    try { const r = await POST(`/rentals/${u.id}/in`, f); toast(r.status === 'shop' ? `${u.tag} checked in and marked REPAIR` : `${u.tag} checked in, Available`); refresh(); } catch (e) { oops(e); }
  },
  rentwait: async (f, form) => {
    try { await POST('/rental-waits', { ...f, unit_id: form.dataset.unit || null }); toast('Added to the wait list'); refresh(); } catch (e) { oops(e); }
  },
  rentunit: async (f, form) => {
    try { const id = form.dataset.id; const r = id ? await PATCH('/rentals/' + id, f) : await POST('/rentals', f); toast('Saved'); if (!id) location.hash = '#/rental/' + r.id; else refresh(); } catch (e) { oops(e); }
  },
  renttrip: async (f, form) => {
    try { await PATCH('/rental-trips/' + form.dataset.id, f); toast('Fixed'); refresh(); } catch (e) { oops(e); }
  }
});
