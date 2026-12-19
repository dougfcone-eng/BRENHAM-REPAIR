'use strict';
// Reads customer and equipment exports (CSV) from Flyntlok or any spreadsheet.
// Column names vary, so each field accepts several header spellings.

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(v => v.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some(v => v.trim() !== '')) rows.push(row);
  return rows;
}

const norm = h => String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');

const CUSTOMER_FIELDS = {
  id: ['customerid', 'customerno', 'customernumber', 'custid', 'custno', 'accountnumber', 'accountno', 'account', 'id'],
  name: ['name', 'customername', 'customer', 'fullname', 'displayname'],
  first: ['firstname', 'first', 'fname'],
  last: ['lastname', 'last', 'lname', 'surname'],
  company: ['company', 'companyname', 'business', 'businessname', 'organization'],
  email: ['email', 'emailaddress', 'email1', 'primaryemail'],
  phone1: ['phone', 'mobile', 'mobilephone', 'cell', 'cellphone', 'primaryphone', 'phone1', 'phonenumber'],
  phone2: ['workphone', 'businessphone', 'officephone', 'phone2', 'secondaryphone'],
  phone3: ['homephone', 'phone3', 'otherphone', 'altphone', 'alternatephone'],
  street: ['address', 'address1', 'street', 'streetaddress', 'billingaddress', 'addressline1'],
  street2: ['address2', 'addressline2'],
  city: ['city', 'billingcity'],
  state: ['state', 'billingstate', 'province'],
  zip: ['zip', 'zipcode', 'postalcode', 'billingzip'],
  notes: ['notes', 'note', 'comments', 'memo'],
  ag_number: ['agtimber', 'agtimbernumber', 'agnumber', 'taxexemptnumber', 'exemptnumber', 'taxexemptid', 'agtimberregistration'],
  ag_expires: ['agtimberexpiration', 'agexpiration', 'agexpires', 'exemptexpiration', 'taxexemptexpiration']
};

const UNIT_FIELDS = {
  id: ['unitid', 'equipmentid', 'id', 'stockno', 'stocknumber'],
  customer_id: ['customerid', 'customerno', 'customernumber', 'custid', 'custno', 'accountnumber', 'owner id', 'ownerid'],
  phone: ['phone', 'customerphone', 'mobile', 'cell'],
  brand: ['brand', 'make', 'manufacturer', 'mfg', 'mfr'],
  model: ['model', 'modelnumber', 'modelno'],
  description: ['description', 'desc', 'unit', 'equipment', 'name'],
  serial: ['serial', 'serialnumber', 'serialno', 'sn', 'vin'],
  purchased_on: ['purchasedate', 'purchased', 'solddate', 'datesold', 'saledate', 'deliverydate'],
  warranty_until: ['warrantyexpiration', 'warrantyend', 'warrantyuntil', 'warrantyexpires', 'warrantydate']
};

function mapHeaders(headers, fields) {
  const map = {};
  const used = new Set();
  const n = headers.map(norm);
  for (const [field, names] of Object.entries(fields)) {
    for (const name of names) {
      const i = n.findIndex((h, idx) => h === norm(name) && !used.has(idx));
      if (i >= 0) { map[field] = i; used.add(i); break; }
    }
  }
  return map;
}

function phone10(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') d = d.slice(1);
  return d.length === 10 ? d : '';
}

function isoDate(v) {
  const s = String(v || '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return fmt(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += y < 70 ? 2000 : 1900;
    return fmt(y, +m[1], +m[2]);
  }
  return null;
}
function fmt(y, mo, d) {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return dt.toISOString().slice(0, 10);
}

function readRows(csv, fields) {
  const rows = parseCsv(csv);
  if (!rows.length) return { headers: [], map: {}, records: [] };
  const headers = rows[0];
  const map = mapHeaders(headers, fields);
  const records = rows.slice(1).map((r, i) => {
    const o = { _line: i + 2 };
    for (const [f, idx] of Object.entries(map)) o[f] = String(r[idx] ?? '').trim();
    return o;
  });
  return { headers, map, records };
}

function customersFrom(csv) {
  const { headers, map, records } = readRows(csv, CUSTOMER_FIELDS);
  const out = [];
  const problems = [];
  for (const r of records) {
    const name = r.name || [r.first, r.last].filter(Boolean).join(' ') || r.company;
    if (!name) { problems.push({ line: r._line, problem: 'No name' }); continue; }
    const phones = [];
    for (const k of ['phone1', 'phone2', 'phone3']) {
      const p = phone10(r[k]);
      if (p && !phones.includes(p)) phones.push(p);
      else if (r[k] && !p) problems.push({ line: r._line, problem: `Phone "${r[k]}" is not 10 digits; left off` });
    }
    const cityLine = [r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    out.push({
      line: r._line,
      flyntlok_id: r.id || null,
      name,
      company: r.name || (r.first || r.last) ? r.company || '' : '',
      email: r.email || '',
      address: [r.street, r.street2, cityLine].filter(Boolean).join(', '),
      notes: r.notes || '',
      ag_number: r.ag_number || '',
      ag_expires: isoDate(r.ag_expires),
      phones
    });
  }
  return { headers, mapped: Object.keys(map), customers: out, problems };
}

function unitsFrom(csv) {
  const { headers, map, records } = readRows(csv, UNIT_FIELDS);
  const out = [];
  const problems = [];
  for (const r of records) {
    if (!r.serial && !r.model && !r.description) { problems.push({ line: r._line, problem: 'No serial, model or description' }); continue; }
    out.push({
      line: r._line,
      flyntlok_id: r.id || null,
      customer_ref: r.customer_id || '',
      phone: phone10(r.phone),
      brand: r.brand || '',
      model: r.model || '',
      description: r.description || '',
      serial: r.serial || '',
      purchased_on: isoDate(r.purchased_on),
      warranty_until: isoDate(r.warranty_until)
    });
  }
  return { headers, mapped: Object.keys(map), units: out, problems };
}

module.exports = { parseCsv, customersFrom, unitsFrom, phone10, isoDate };
