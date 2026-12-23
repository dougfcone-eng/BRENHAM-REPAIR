'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const src = fs.readFileSync(require.resolve('../server/purchasing.js'), 'utf8');

test('supplier upload formats put columns in the order each supplier asks for', () => {
  assert.match(src, /item_qty_comment: \{[^}]*cols: \['part', 'qty', 'comment'\]/);
  assert.match(src, /qty_item: \{[^}]*cols: \['qty', 'part'\]/);
  assert.match(src, /item_qty: \{[^}]*cols: \['part', 'qty'\]/);
});
test('supplier list has the line limits', () => {
  const sql = fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8');
  assert.match(sql, /\('Texas Outdoor Power', 'item_qty_comment', 1000,/);
  assert.match(sql, /\('The Toro Company', 'item_qty_comment', 500,/);
  assert.match(sql, /\('Rotary', 'qty_item',/);
});
test('Scag and Lightbourn files start with their template headings', () => {
  const sql = fs.readFileSync(require.resolve('../server/schema.sql'), 'utf8');
  assert.match(sql, /header = 'Item Number,Quantity'[^;]*name = 'Scag'/);
  assert.match(sql, /format = 'qty_item', header = 'Quantity,Item #'[^;]*name = 'Lightbourn'/);
});
