# Brenham Repair shop manager

Shop and accounting software for Brenham Repair Center (outdoor power equipment sales and repair, Brenham, TX). It is planned to replace Flyntlok.

## What's here

- `prototype/index.html`: the clickable demo. It is one self-contained page that runs in a browser with made-up sample data. Nothing in it connects to QuickBooks, sends texts or stores real customer data.

## Plan

The real version is built in steps:

1. **January 2 pilot:** server, staff logins with PINs, customer and equipment import from Flyntlok, repairs with tag numbers, Ag/Timber cards and warranty claims. It runs alongside Flyntlok.
2. **Sales and QuickBooks Online:** invoices, cash drawer and deposits, synced to QuickBooks once Intuit approves the app.
3. **Card payments and texting:** QuickBooks Payments, plus customer texts once the carriers approve the number.
4. **Switch off Flyntlok:** after offline mode is tested and 2 to 4 weeks of running side by side.

## Rules for this project

- Never put real customer data in the prototype.
- Never collect or store card numbers. Card and ACH payments go through QuickBooks Payments.
- Never store supplier website passwords.
