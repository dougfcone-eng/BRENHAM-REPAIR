'use strict';
// ---------- Demos & rentals: shop machines lent or rented to customers ----------
const RENT_ST = { available: ['Ready to go', 'c-g'], out: ['Out', 'c-b'], shop: ['In the shop', 'c-o'], retired: ['No longer in the fleet', 'c-n'] };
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

async function pageRentals() {
  if (!isCounter()) { location.hash = '#/'; return; }
  loading('#/sales');
  const d = app.cache.rent = await GET('/rentals' + (app.cache.rentAll ? '?all=1' : ''));
  const count = s => d.units.filter(u => u.status === s).length;
  const card = u => {
    const days = rentDays(u.out_on);
    return `<a href="#/rental/${u.id}" class="rentcard ${RENT_ST[u.status][1]}">
      <span class="rtag">${esc(u.tag)}</span>
      <b>${esc(rentWhat(u))}</b>
      <span>${u.serial ? `S/N ${esc(u.serial)} · ` : ''}${hr(u.hours)} hrs${u.owner === 'rental' ? ' · shop-owned rental' : ' · demo'}</span>
      ${u.status === 'out' ? `<span class="rout">Out to <b>${esc(u.customer_name || u.renter_name || 'not filled in')}</b>${u.out_on ? ` since ${fmtDate(u.out_on)} (${days} day${days === 1 ? '' : 's'})` : ''}</span>` : ''}
      ${swapNote(u)}${u.waits ? `<span class="rwait">${u.waits} waiting</span>` : ''}
      ${pill(RENT_ST[u.status])}</a>`;
  };
  const anyWaits = d.waits.filter(w => !w.unit_id);
  frame('#/sales', `${salesNav('#/rentals')}
    <div class="bar"><h2>Demos & rentals</h2>
      <span class="mut">${count('available')} ready · ${count('out')} out · ${count('shop')} in the shop</span>
      ${isMgr() ? '<button data-act="rentedit" data-id="">+ Add a unit</button>' : ''}</div>
    <div id="rentform"></div>
    <div class="rentgrid">${d.units.map(card).join('') || '<p class="empty">No demo or rental units yet. A manager can add them, or bring in your demo spreadsheet below.</p>'}</div>
    <div class="panel" style="margin-top:16px"><h3 style="margin-top:0">Waiting for the first one available</h3>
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
  frame('#/sales', `${salesNav('#/rentals')}
    <div class="bar"><h2><span class="rtag">${esc(u.tag)}</span> ${esc(rentWhat(u))}</h2>${pill(RENT_ST[u.status])}
      ${isMgr() ? `<button data-act="rentedit" data-id="${u.id}">Change unit details</button>` : ''}</div>
    <div id="rentform"></div>
    <div class="panel"><p style="margin:0">${u.model_no ? `Model <b>${esc(u.model_no)}</b> · ` : ''}${u.serial ? `Serial <b class="mono">${esc(u.serial)}</b> · ` : ''}<b>${hr(u.hours)}</b> hours on the meter · ${u.owner === 'rental' ? 'Shop-owned rental' : 'Demo'}</p>
      ${swapNote(u) ? `<p style="margin:6px 0 0">${swapNote(u)}</p>` : ''}${u.notes ? `<p class="mut" style="margin:6px 0 0">${esc(u.notes)}</p>` : ''}</div>

    ${u.status === 'out' ? `<form class="form panel" data-form="rentin" style="max-width:none;margin-top:14px"><h3 style="margin-top:0">Check it back in</h3>
        <p>Out to <b>${esc(u.customer_name || u.renter_name || 'not filled in')}</b>${u.out_on ? ` since ${fmtDate(u.out_on)}` : ''} at <b>${hr(u.hours_out)}</b> hours · ${esc(BILLING[u.billing] || '')}</p>
        <div class="row"><label>Date back<input type="date" name="in_on" value="${today()}"></label><label>Hours on the meter now<input name="hours_in" inputmode="decimal" required placeholder="${hr(u.hours_out)} or more"></label>
          <label>Invoice number (if any)<input name="invoice_no"></label></div>
        <p style="margin:6px 0"><b>How did it come back?</b></p>
        <div class="rentret">${Object.entries(RETURN).map(([k, v]) => `<label class="${RET_C[k]}"><input type="radio" name="return_status" value="${k}" ${k === 'good' ? 'checked' : ''}> ${esc(v)}</label>`).join('')}</div>
        <div class="row"><label>Billing<select name="billing">${opts(BILLING, u.billing)}</select></label><label>Notes (what was done, damage, mud…)<input name="notes" placeholder="Sharpened blades, topped off oil"></label></div>
        <p class="hint">Service needed or Repair needed puts it in the shop until someone taps Ready to go.</p>
        <button class="pri" style="min-height:58px;font-size:18px">Check in ${esc(u.tag)}</button></form>` : ''}

    ${u.status === 'shop' ? `<div class="panel c-o" style="margin-top:14px"><p style="margin-top:0"><b>In the shop.</b> When the work is done, put it back on the board.</p><button class="pri" data-act="rentready" style="min-height:56px;font-size:18px">Ready to go out again</button></div>` : ''}

    ${u.status === 'available' ? `<form class="form panel" data-form="rentout" style="max-width:none;margin-top:14px"><h3 style="margin-top:0">Check it out</h3>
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

    <div class="panel" style="margin-top:14px"><h3 style="margin-top:0">Every trip out <small class="mut">(${closed.length} trips · ${hr(Math.round(totalHrs * 10) / 10)} hours used)</small></h3>
      <div class="scroll"><table class="wtbl rentlog"><thead><tr><th>Renter</th><th>Came back</th><th>Out</th><th>In</th><th class="n">Hrs out</th><th class="n">Hrs in</th><th class="n">Used</th><th>Invoice</th><th>Notes</th>${isMgr() ? '<th></th>' : ''}</tr></thead><tbody>
      ${u.history.map(t => `<tr class="${t.open ? 'open' : ''}"><td>${t.customer_id ? `<a href="#/customer/${t.customer_id}">${esc(t.customer_name || t.renter_name)}</a>` : esc(t.renter_name || '–')}</td>
        <td>${t.open ? pill(['Still out', 'c-b']) : t.return_status ? pill([RETURN[t.return_status], RET_C[t.return_status]]) : '–'}</td>
        <td>${t.out_on ? fmtDate(t.out_on) : '–'}</td><td>${t.in_on ? fmtDate(t.in_on) : '–'}</td><td class="n">${hr(t.hours_out)}</td><td class="n">${hr(t.hours_in)}</td>
        <td class="n">${used(t) == null ? '–' : used(t) < 0 ? '<span title="Hours in is less than hours out" style="color:var(--cr)">check</span>' : hr(Math.round(used(t) * 10) / 10)}</td>
        <td>${esc(t.invoice_no || '')}</td><td>${esc(t.notes || '')}${t.billing && t.billing !== 'no_charge' ? ` <small class="mut">(${esc(BILLING[t.billing])})</small>` : ''}</td>
        ${isMgr() ? `<td><button class="sm" data-act="renttripfix" data-id="${t.id}">Fix</button></td>` : ''}</tr>
        <tr id="rtf${t.id}" hidden><td colspan="10"></td></tr>`).join('') || '<tr><td colspan="10" class="mut">No trips yet.</td></tr>'}
      </tbody></table></div><p class="hint">Only a manager can fix a trip's hours or dates. Every fix is kept in Activity.</p></div>`);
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
  rentready: async () => { try { await POST(`/rentals/${app.cache.rentUnit.id}/ready`, {}); toast('Back on the board'); refresh(); } catch (e) { oops(e); } },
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
      <div class="row"><label>Invoice<input name="invoice_no" value="${esc(t.invoice_no || '')}"></label><label>Notes<input name="notes" value="${esc(t.notes || '')}"></label></div>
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
    try { const r = await POST(`/rentals/${u.id}/in`, f); toast(r.status === 'shop' ? `${u.tag} checked in and sent to the shop` : `${u.tag} checked in, ready to go`); refresh(); } catch (e) { oops(e); }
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
