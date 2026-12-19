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
