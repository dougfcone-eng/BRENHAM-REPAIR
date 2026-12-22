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
  id: ['unitid', 'equipmentid', 'machineid', 'id', 'stockno', 'stocknumber'],
  customer_name: ['company', 'customer', 'customername', 'owner', 'ownername', 'soldto'],
  received_on: ['datereceived', 'received', 'receiveddate', 'receivedon'],
  source: ['source', 'leadsource', 'salesource'],
  notes: ['descriptionlong', 'notes', 'longdescription'],
  year: ['year', 'modelyear'],
  cost: ['cost', 'unitcost', 'dealercost'],
  sold_price: ['net', 'soldprice', 'saleprice', 'sellprice', 'price', 'amount'],
  counter_person: ['counterperson', 'salesperson', 'soldby', 'salesrep'],
  invoice_no: ['invoice', 'invoiceno', 'invoicenumber', 'soldoninvoice'],
  classification: ['classification', 'class', 'category'],
  condition: ['unitstate', 'state', 'condition', 'newused'],
  customer_id: ['customerid', 'customerno', 'customernumber', 'custid', 'custno', 'accountnumber', 'owner id', 'ownerid'],
  phone: ['phone', 'customerphone', 'mobile', 'cell'],
  brand: ['brand', 'make', 'manufacturer', 'mfg', 'mfr'],
  model: ['model', 'modelnumber', 'modelno'],
  description: ['description', 'desc', 'unit', 'equipment', 'name'],
  serial: ['serial', 'serialnumber', 'serialno', 'sn', 'vin'],
  purchased_on: ['sold', 'purchasedate', 'purchased', 'solddate', 'datesold', 'saledate', 'deliverydate'],
  warranty_until: ['warrantyexpiration', 'warrantyend', 'warrantyuntil', 'warrantyexpires', 'warrantydate']
};

function mapHeaders(headers, fields) {
  const map = {};
  const used = new Set();
  const n = headers.map(h => norm(String(h || '').replace(/#/g, 'no')));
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
      brand: brandName(r.brand),
      model: r.model || '',
      description: r.description || '',
      serial: r.serial || '',
      purchased_on: isoDate(r.purchased_on),
      warranty_until: isoDate(r.warranty_until),
      customer_name: r.customer_name || '', received_on: isoDate(r.received_on), source: r.source || '', notes: r.notes || '',
      year: r.year || '', cost: money(r.cost), sold_price: money(r.sold_price), counter_person: r.counter_person || '', invoice_no: r.invoice_no || '',
      classification: /^un-?classified$/i.test(r.classification || '') ? '' : r.classification || '',
      condition: /^u|used/i.test(r.condition || '') ? 'used' : 'new'
    });
  }
  return { headers, mapped: Object.keys(map), units: out, problems };
}


// Past invoices and repair orders. One row per line item (or one row per document).
const HISTORY_FIELDS = {
  doc_no: ['invoiceno', 'invoicenumber', 'invoice', 'invoiceid', 'workorderno', 'workordernumber', 'workorder', 'workorderid', 'repairorder', 'repairorderno', 'rono', 'ro', 'ticket', 'ticketno', 'documentnumber', 'documentno', 'docno', 'ordernumber', 'orderno', 'salesorder', 'number'],
  doc_type: ['type', 'documenttype', 'doctype', 'transactiontype', 'kind'],
  date: ['date', 'invoicedate', 'datecompleted', 'completeddate', 'closeddate', 'datesold', 'saledate', 'created', 'createddate', 'dateopened', 'opendate'],
  customer_id: ['customerid', 'customerno', 'customernumber', 'custid', 'custno', 'accountnumber', 'accountno', 'account'],
  phone: ['phone', 'customerphone', 'mobile', 'cell', 'phonenumber'],
  customer_name: ['customer', 'customername', 'name', 'billto'],
  unit: ['unit', 'equipment', 'model', 'machine', 'unitdescription', 'equipmentdescription'],
  serial: ['serial', 'serialnumber', 'serialno', 'sn', 'vin'],
  part_no: ['partno', 'partnumber', 'part', 'sku', 'itemno', 'itemnumber', 'item', 'productcode'],
  description: ['description', 'desc', 'itemdescription', 'linedescription', 'partdescription', 'product'],
  qty: ['qty', 'quantity', 'qtysold', 'hours'],
  price: ['price', 'unitprice', 'sellprice', 'rate', 'each'],
  line_total: ['linetotal', 'extended', 'extendedprice', 'extprice', 'amount', 'lineamount'],
  total: ['total', 'invoicetotal', 'grandtotal', 'documenttotal', 'totaldue'],
  notes: ['notes', 'note', 'complaint', 'workdone', 'workperformed', 'correction', 'technotes', 'comments', 'memo'],
  tech: ['tech', 'technician', 'mechanic', 'employee', 'salesperson']
};

// Parts and stock
const ITEM_FIELDS = {
  part_no: ['partno', 'partnumber', 'part', 'sku', 'itemno', 'itemnumber', 'item', 'productcode'],
  description: ['description', 'desc', 'itemdescription', 'partdescription', 'name', 'product'],
  brand: ['brand', 'vendor', 'manufacturer', 'mfg', 'mfr', 'make', 'supplier'],
  category: ['category', 'type', 'class', 'itemtype'],
  list_price: ['listprice', 'list', 'msrp', 'retail', 'retailprice', 'price', 'sellprice'],
  cost: ['cost', 'unitcost', 'averagecost', 'avgcost', 'lastcost', 'dealercost'],
  on_hand: ['onhand', 'qtyonhand', 'quantityonhand', 'qoh', 'stock', 'instock', 'qty', 'quantity'],
  reorder_at: ['reorderpoint', 'reorderat', 'reorder', 'minimum', 'min', 'minqty'],
  barcode: ['barcode', 'upc', 'ean'],
  old_part_nos: ['supersedes', 'oldpartnumber', 'oldpartno', 'replaces', 'previouspartnumber']
};

// Flyntlok makes like "Scag Power Equipment" or "Exmark Equipment" become the brand the shop uses
const SHOP_BRANDS = ['Toro', 'Scag', 'Exmark', 'EGO', 'ECHO', 'STIHL', 'Kawasaki', 'Briggs & Stratton', 'Kohler', 'Husqvarna', 'Cub Cadet', 'John Deere'];
function brandName(v) {
  const s = String(v || '').replace(/\s+/g, ' ').trim();
  const hit = SHOP_BRANDS.find(b => new RegExp('^' + b.replace(/[&]/g, '\\&') + '\\b', 'i').test(s));
  return hit || s.replace(/\s+(power\s+)?(equipment|equip\.?|inc\.?|corp\.?|company|co\.?)$/i, '').trim();
}
function money(v) {
  let s = String(v || '').trim();
  if (!s) return null;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[^0-9.]/g, '');
  if (!s || isNaN(Number(s))) return null;
  return Math.round(Number(s) * (neg ? -100 : 100)) / 100;
}
function docType(v, row) {
  const t = String(v || '').toLowerCase();
  if (/estimate|quote/.test(t)) return 'estimate';
  if (/work ?order|repair|service|ro\b/.test(t)) return 'repair';
  if (t) return 'invoice';
  return row.unit || row.serial || row.notes ? 'repair' : 'invoice';
}

function historyFrom(csv) {
  const { headers, map, records } = readRows(csv, HISTORY_FIELDS);
  const out = [], problems = [];
  for (const r of records) {
    if (!r.doc_no) { problems.push({ line: r._line, problem: 'No invoice or repair order number' }); continue; }
    const qty = money(r.qty), price = money(r.price), lt = money(r.line_total);
    out.push({
      line: r._line, doc_no: r.doc_no, doc_type: docType(r.doc_type, r), doc_date: isoDate(r.date),
      customer_ref: r.customer_id || '', phone: phone10(r.phone), customer_name: r.customer_name || '',
      unit_text: r.unit || '', serial: r.serial || '', part_no: r.part_no || '', description: r.description || '',
      qty: qty ?? (r.part_no || r.description ? 1 : 0), price: price ?? (lt != null && qty ? Math.round(lt / qty * 100) / 100 : lt) ?? 0,
      line_total: lt ?? (price != null ? Math.round((qty ?? 1) * price * 100) / 100 : 0), doc_total: money(r.total),
      notes: r.notes || '', tech: r.tech || ''
    });
  }
  return { headers, mapped: Object.keys(map), lines: out, problems };
}

function itemsFrom(csv) {
  const { headers, map, records } = readRows(csv, ITEM_FIELDS);
  const out = [], problems = [];
  for (const r of records) {
    if (!r.part_no && !r.description) { problems.push({ line: r._line, problem: 'No part number or description' }); continue; }
    const cat = String(r.category || '').toLowerCase();
    out.push({
      line: r._line, part_no: r.part_no || '', description: r.description || r.part_no, brand: r.brand || '',
      category: /equip|unit|whole ?good|mower|machine/.test(cat) ? 'equipment' : /labor|service/.test(cat) ? 'service' : /access/.test(cat) ? 'accessory' : 'part',
      list_price: money(r.list_price), cost: money(r.cost), on_hand: money(r.on_hand), reorder_at: money(r.reorder_at),
      barcode: r.barcode || '', old_part_nos: r.old_part_nos || ''
    });
  }
  return { headers, mapped: Object.keys(map), items: out, problems };
}

module.exports = { brandName, parseCsv, customersFrom, unitsFrom, historyFrom, itemsFrom, money, phone10, isoDate };
