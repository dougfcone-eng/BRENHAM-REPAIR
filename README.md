# Brenham Repair shop manager

Shop and accounting software for Brenham Repair Center (outdoor power equipment sales and repair, Brenham, TX). It is planned to replace Flyntlok.

## What's here

- `server/`: the live app's server (Node.js and PostgreSQL). `schema.sql` holds the database layout.
- `public/`: the screens staff use, which work on iPad, Android, iPhone and Windows. Staff can add it to a device as an app with the Brenham Repair logo.
- `render.yaml`: the hosting setup. Render builds the app and its database from this file.
- `test/`: automated checks, plus made-up sample import files.
- `prototype/index.html`: the clickable demo. It is one self-contained page that runs in a browser with made-up sample data. Nothing in it connects to QuickBooks, sends texts or stores real customer data.

## What the January 2 pilot does

- Staff sign in by tapping their name and typing a 4 to 6 number PIN. After 5 wrong PINs that person is locked out for 5 minutes. Shared devices sign out on their own after 15 minutes with no use, and the owner can change that time in Settings.
- There are four jobs: technician, counter, manager and owner. Only managers and owners can change staff, settings and imports.
- Customers are found by phone number, name, company, email or serial number. Each customer can have up to 3 phone numbers, and one number can only belong to one customer. Each customer also has a contact choice: text, email, both or call only.
- Ag/Timber: the card number and expiration date, plus a photo or PDF of the card. The app warns when a card has expired or expires within 30 days.
- Equipment: the serial number, purchase date and warranty end date for each machine.
- Repairs: reusable tag numbers (the app suggests the lowest free tag and blocks a tag that's already in use), a color-coded board, technician, promised date, parts and labor (marked covered by warranty or not), notes and history, and a printed repair ticket. Pickup frees the tag again. During the pilot, staff still charge customers in Flyntlok.
- Warranty claims: started from a repair, with parts and labor filled in. Each field has a Copy button for pasting into the manufacturer's website, and the app tracks the claim from to submit, to submitted, to paid or denied.
- Flyntlok import: customers and equipment come in from CSV files. The app shows a preview first, and importing the same file again updates records instead of making copies.
- Settings: tag number range, warranty websites and labor rate, report emails, "add to this device" steps, printing setup for each device (regular paper or receipt printer), an activity log, and a full data download for the owner.

## Going live on Render

1. In Render: **New**, then **Blueprint**, then pick this repository. Render reads `render.yaml` and creates the app (`brenham-repair`) and its database (`brenham-repair-db`). It also creates a one-time `SETUP_CODE`.
2. When the deploy is done, open the app's web address. In Render, open **brenham-repair**, then **Environment**, then copy **SETUP_CODE**. Use it to create the owner account.
3. In **Settings**, then **Staff**, add everyone with a PIN.
4. Bring in the Flyntlok exports in **Settings**, then **Bring in Flyntlok data**: the customers file first, then the equipment file.

Each push to the `main` branch updates the live app automatically.

## Running it on a computer (for development)

```
npm install
DATABASE_URL=postgres://localhost/brenham_repair npm start   # http://localhost:3000
npm test                                                     # quick checks
```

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
