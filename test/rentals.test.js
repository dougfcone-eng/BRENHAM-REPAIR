'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseDemoWorkbook } = require('../server/rentals');
const D = s => new Date(s + 'T00:00:00Z');

test('demo workbook: summary sheet, tag sheets and handhelds', () => {
  const r = parseDemoWorkbook([
    { sheet: 'DEMO MOWERS', data: [
      ['1495', '3', 'Status', "Renter's Name", 'Date Out', 'Hours OUT', 'Billing Status', 'Repair Status (if needed)', 'WAIT LIST(1st available)'],
      ['#1', '52" FAKE CAT (NEW)', 'Available', null, null, 9.5, null, null, null],
      ['#2', '61" FAKE CAT (BRC)', 'Out', 'Renter B', D('2026-12-20'), 330, 'No Charge', null, 'Waiter A']] },
    { sheet: 'Tag #1', data: [
      [null, null, 'FAKE-52', 'S#FAKE001'],
      ['NAME', 'RETURN STATUS OF MOWER', 'DATE OUT', 'DATE IN', 'HOURS OUT', 'HOURS IN', 'INOICE NUMBER (IF NEEDED)', 'Notes'],
      ['Renter A', 'Good', D('2026-03-25'), D('2026-03-26'), 0.5, 4.7, null, null],
      ['Renter B', 'Service Needed', D('2026-05-09'), '0p', 4.7, 9.5, 153955, 'Sharpened Blades'],
      [null, null, null, null, null, null, null, null]] },
    { sheet: 'Tag #2', data: [
      [null, null, 'FAKE-61', 'FAKE002', null, 'Swap Unit Out @ 800hrs', null, 'BRC OWNED / Commercial Rental'],
      ['NAME', 'RETURN STATUS OF MOWER', 'DATE OUT', 'DATE IN', 'HOURS OUT', 'HOURS IN', 'INVOICE NUMBER (IF NEEDED)', 'Notes'],
      ['Renter A', 'Repair Needed', D('2026-09-21'), D('2026-09-28'), 300, 330, 144750, 'wheel bearings']] },
    { sheet: 'DEMO 2-STROKE', data: [
      ['MODEL', 'Serial#', 'Status', "Renter's Name", 'Date Out', 'Date In', 'Billing Status', 'Repair Status (if needed)', 'WAIT LIST(1st available)'],
      ['FAKE-TRIM', 'FAKESN1', 'Out', 'Renter A', D('2026-08-07'), null, 'No Charge', null, null]] }
  ], { 'Tag #1': { 4: 'FFF2CC' } });
  const [u1, u2, h] = r.units;
  assert.deepEqual(r.units.map(u => u.tag), ['#1', '#2', '2-STROKE 1']);
  assert.equal(u1.model_no, 'FAKE-52');
  assert.equal(u1.serial, 'FAKE001');
  assert.equal(u1.hours, 9.5);
  assert.equal(u1.trips.length, 2);
  assert.deepEqual(u1.trips[1], { role: 'r3', renter_name: 'Renter B', return_status: 'service', out_on: '2026-05-09', in_on: null, hours_out: 4.7, hours_in: 9.5, invoice_no: '153955', notes: 'Sharpened Blades', end_unit: '' });
  assert.equal(u1.trips[0].role, '', 'rows with no color get no role');
  assert.equal(u2.owner, 'rental');
  assert.equal(u2.swap_at, 800);
  assert.equal(u2.status, 'out');
  assert.equal(u2.trips.length, 2);
  assert.equal(u2.trips[1].open, true);
  assert.equal(u2.trips[1].renter_name, 'Renter B');
  assert.equal(u2.trips[1].out_on, '2026-12-20');
  assert.deepEqual(u2.waits, ['Waiter A']);
  assert.equal(h.kind, 'handheld');
  assert.equal(h.trips[0].open, true);
});
