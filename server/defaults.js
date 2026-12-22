'use strict';

// Starting values for Settings. Owners and managers can change them in the app.
module.exports = {
  settings: {
    shop: {
      name: 'Brenham Repair Center',
      address: '1404 W Main St, Brenham, TX 77833',
      phone: '(979) 836-0201',
      hours: 'Mon–Fri 8–5, Sat 8–noon'
    },
    tags: { min: 1000, max: 9999 },
    // Where each brand's warranty claims are filed. Fill in the real dealer-portal addresses.
    warranty_sites: {
      Toro: '', Scag: '', Exmark: '', EGO: '', ECHO: '', STIHL: ''
    },
    warranty_labor_rate: 95,
    // What an hour of shop labor counts as when it goes into a used machine
    used_labor_rate: 95,
    // What the customer pays per hour of shop labor (the labor timer uses it). Set the real rate.
    shop_labor_rate: 95,
    report_emails: [],
    idle_lock_minutes: 15,
    // Brenham: 6.25% state + 1.5% city + 0.5% county. Confirm with the accountant.
    sales_tax_rate: 8.25,
    drawer_float: 200,
    // Who runs the shop's credit cards (shown on the payment screen)
    card_processor: 'Gravity',
  // Card fee: percent added when a sale over this amount is paid by credit card (not debit)
  card_fee_percent: 3,
  card_fee_over: 500,
    // Boxes ticked for a new customer's monthly statement
    statement_defaults: { print: true, text: false, email: false },
    receipt_defaults: { print: true, text: false, email: false },
    lenders: ['Sheffield Financial']
  }
};
