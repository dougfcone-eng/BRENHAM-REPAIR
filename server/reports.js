'use strict';
// Unit sales analysis: machines sold in a date range, with what each cost us and what the customer paid
const express = require('express');
const db = require('./db');
const auth = require('./auth');

module.exports = function reportRoutes({ Bad, wrap, dateOrNull }) {
  const r = express.Router();
  r.get('/reports/unit-sales', auth.requireRole('manager'), wrap(async (req, res) => {
    const from = dateOrNull(req.query.from), to = dateOrNull(req.query.to);
    if (!from || !to) throw new Bad('Pick the from and to dates.');
    if (from > to) throw new Bad('The from date is after the to date.');
    const col = req.query.by === 'received' ? 'u.received_on' : 'u.purchased_on';
    res.json(await db.all(`SELECT u.id, u.customer_id, c.name AS customer_name, u.brand, u.classification, u.model, u.description, u.serial, u.year,
        u.purchased_on, u.received_on, u.condition, u.source, u.cost, u.sold_price, u.counter_person, u.invoice_no, l.sale_id
      FROM units u LEFT JOIN customers c ON c.id = u.customer_id LEFT JOIN sale_lines l ON l.id = u.sale_line_id
      WHERE ${col} BETWEEN $1 AND $2
      ORDER BY lower(u.brand), lower(u.classification), lower(u.model), u.purchased_on, u.id LIMIT 5000`, [from, to]));
  }));
  return r;
};
