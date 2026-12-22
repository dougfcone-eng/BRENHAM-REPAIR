'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fl = require('../server/flyntlok');

test('phone numbers become 10 digits', () => {
  assert.equal(fl.phone10('(979) 555-0101'), '9795550101');
  assert.equal(fl.phone10('1-979-555-0101'), '9795550101');
  assert.equal(fl.phone10('555-0101'), '');
});

test('dates in US and ISO formats', () => {
  assert.equal(fl.isoDate('12/31/2025'), '2025-12-31');
  assert.equal(fl.isoDate('2025-03-05'), '2025-03-05');
  assert.equal(fl.isoDate('2/30/2025'), null);
  assert.equal(fl.isoDate(''), null);
});

test('CSV with quotes, commas and line breaks', () => {
  const rows = fl.parseCsv('a,b\n"x, y","he said ""hi""\nbye"\r\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'he said "hi"\nbye']]);
});

test('customer columns are recognized', () => {
  const csv = 'Customer ID,First Name,Last Name,Mobile Phone,Work Phone,Email,Tax Exempt Number,Ag Expiration\n' +
    'F1,Sam,Test,979-555-0100,(979) 555-0100,s@example.com,AG1,1/31/2026\n,,,,,,,\nF2,,,12,,,,\n';
  const r = fl.customersFrom(csv);
  assert.equal(r.customers.length, 1);
  const c = r.customers[0];
  assert.equal(c.name, 'Sam Test');
  assert.deepEqual(c.phones, ['9795550100']);
  assert.equal(c.ag_expires, '2026-01-31');
  assert.ok(r.problems.some(p => p.problem === 'No name'));
});

test('equipment columns are recognized', () => {
  const r = fl.unitsFrom('Customer ID,Make,Model,Serial Number,Purchase Date\nF1,Toro,TimeCutter,ABC123,03/15/2025\n');
  assert.equal(r.units[0].brand, 'Toro');
  assert.equal(r.units[0].serial, 'ABC123');
  assert.equal(r.units[0].customer_ref, 'F1');
  assert.equal(r.units[0].purchased_on, '2025-03-15');
});

test('history lines: # columns, money, returns, repair orders', () => {
  const csv = 'Invoice #,Type,Date,Customer #,Part #,Description,Qty,Unit Price,Ext Price,Work Performed\n' +
    'WO-1,Work Order,3/14/2024,F1,119-8820,Deck belt,1,$64.99,$64.99,Belt\n' +
    'INV-2,,6/1/2024,F1,89914P,Blade,(1),$25.00,($25.00),\n,,,,,,,,,\n';
  const r = fl.historyFrom(csv);
  assert.equal(r.lines.length, 2);
  assert.equal(r.lines[0].doc_type, 'repair');
  assert.equal(r.lines[0].customer_ref, 'F1');
  assert.equal(r.lines[0].part_no, '119-8820');
  assert.equal(r.lines[1].doc_type, 'invoice');
  assert.equal(r.lines[1].line_total, -25);
  assert.equal(fl.money('$2,150.00'), 2150);
});

test('inventory columns and categories', () => {
  const r = fl.itemsFrom('Part Number,Description,List Price,Avg Cost,Qty On Hand,Category\nA1,Filter,$19.99,$11,4,Parts\nM1,Mower,"$3,499.00",,1,Whole Goods\n');
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].list_price, 19.99);
  assert.equal(r.items[1].category, 'equipment');
  assert.equal(r.items[1].cost, null);
});

test('sold machines and unit sales columns', () => {
  const r = fl.unitsFrom('Model,VIN,Year,Sold,Customer,Counter Person,Invoice,Net,Cost,Make,Unit State\nRDS691GKA523A3,X1,2026,9/21/2026,Sam Test,Pat,179252,"$7,199.00","$6,450.00",Exmark Equipment,U\n');
  const u = r.units[0];
  assert.equal(u.brand, 'Exmark');
  assert.equal(u.serial, 'X1');
  assert.equal(u.purchased_on, '2026-09-21');
  assert.equal(u.customer_name, 'Sam Test');
  assert.equal(u.sold_price, 7199);
  assert.equal(u.cost, 6450);
  assert.equal(u.condition, 'used');
  const s = fl.unitsFrom('Source,ID,Company,Make,Model,Serial Number,Date Sold,Date Received\nWalk-in,53196,Sam Test,Exmark Equipment,RDS691GKA523A3,X2,2026-10-19,2026-09-19\n').units[0];
  assert.equal(s.flyntlok_id, '53196');
  assert.equal(s.received_on, '2026-09-19');
  assert.equal(s.source, 'Walk-in');
});

test('Flyntlok make names become shop brands', () => {
  assert.equal(fl.brandName('Scag Power Equipment'), 'Scag');
  assert.equal(fl.brandName('Exmark Equipment   '), 'Exmark');
  assert.equal(fl.brandName('Stihl Inc'), 'STIHL');
  assert.equal(fl.brandName('Ariens Company'), 'Ariens');
  assert.equal(fl.unitsFrom('Make,Model,Serial,Customer\nScag Power Equipment,SFZ52,S1,Sam\n').units[0].brand, 'Scag');
});
