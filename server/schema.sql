-- Brenham Repair shop software: database schema.
-- Every statement is safe to run again (migrate runs this file on each start).

CREATE TABLE IF NOT EXISTS staff (
  id          serial PRIMARY KEY,
  name        text NOT NULL,
  role        text NOT NULL CHECK (role IN ('owner','manager','counter','tech')),
  pin_hash    text NOT NULL,
  color       text NOT NULL DEFAULT 'c-b',
  active      boolean NOT NULL DEFAULT true,
  failed_pins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash  text PRIMARY KEY,
  staff_id    integer NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  device      text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_staff ON sessions(staff_id);

CREATE TABLE IF NOT EXISTS customers (
  id           serial PRIMARY KEY,
  name         text NOT NULL,
  company      text NOT NULL DEFAULT '',
  email        text NOT NULL DEFAULT '',
  address      text NOT NULL DEFAULT '',
  contact_pref text NOT NULL DEFAULT 'text' CHECK (contact_pref IN ('text','email','both','call')),
  notes        text NOT NULL DEFAULT '',
  -- Texas Ag/Timber registration (sales tax exemption)
  ag_number    text NOT NULL DEFAULT '',
  ag_expires   date,
  ag_doc       bytea,
  ag_doc_type  text NOT NULL DEFAULT '',
  flyntlok_id  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- How the monthly statement goes out (more than one is fine)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS stmt_print boolean NOT NULL DEFAULT true;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS stmt_text  boolean NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS stmt_email boolean NOT NULL DEFAULT false;
-- How receipts and invoices go to them
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rcpt_print boolean NOT NULL DEFAULT true;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rcpt_text  boolean NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS rcpt_email boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS customers_flyntlok ON customers(flyntlok_id) WHERE flyntlok_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS customers_name ON customers(lower(name));

-- Up to 3 phone numbers per customer. A phone number is the account number,
-- so one number belongs to one customer only. Stored as 10 digits.
CREATE TABLE IF NOT EXISTS customer_phones (
  id          serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  phone       text NOT NULL UNIQUE CHECK (phone ~ '^[0-9]{10}$'),
  label       text NOT NULL DEFAULT 'Cell',
  position    integer NOT NULL DEFAULT 1 CHECK (position BETWEEN 1 AND 3)
);
CREATE INDEX IF NOT EXISTS customer_phones_cust ON customer_phones(customer_id);

-- Equipment a customer owns (serial numbers and warranty)
CREATE TABLE IF NOT EXISTS units (
  id             serial PRIMARY KEY,
  customer_id    integer REFERENCES customers(id) ON DELETE SET NULL,
  brand          text NOT NULL DEFAULT '',
  model          text NOT NULL DEFAULT '',
  description    text NOT NULL DEFAULT '',
  serial         text NOT NULL DEFAULT '',
  purchased_on   date,
  warranty_until date,
  notes          text NOT NULL DEFAULT '',
  flyntlok_id    text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS units_cust ON units(customer_id);
CREATE INDEX IF NOT EXISTS units_serial ON units(lower(serial));
CREATE UNIQUE INDEX IF NOT EXISTS units_flyntlok ON units(flyntlok_id) WHERE flyntlok_id IS NOT NULL;

CREATE SEQUENCE IF NOT EXISTS wo_number START 1001;

-- Repairs. The tag is the reusable 4-digit paper tag on the machine.
CREATE TABLE IF NOT EXISTS work_orders (
  id          serial PRIMARY KEY,
  number      integer NOT NULL UNIQUE DEFAULT nextval('wo_number'),
  tag         integer NOT NULL CHECK (tag BETWEEN 0 AND 9999),
  customer_id integer NOT NULL REFERENCES customers(id),
  unit_id     integer REFERENCES units(id) ON DELETE SET NULL,
  unit_text   text NOT NULL DEFAULT '',
  serial      text NOT NULL DEFAULT '',
  problem     text NOT NULL DEFAULT '',
  status      text NOT NULL DEFAULT 'checked_in'
              CHECK (status IN ('checked_in','diagnosing','waiting_parts','in_repair','ready','picked_up','cancelled')),
  tech_id     integer REFERENCES staff(id) ON DELETE SET NULL,
  promised_on date,
  estimate    numeric(10,2),
  labor_hours numeric(6,2) NOT NULL DEFAULT 0,
  created_by  integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  closed_at   timestamptz
);
-- A tag can be on only one open repair at a time; it frees up at pickup.
-- Some tags have a Y in front (Y-1234). Y-1234 and 1234 are different tags.
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS tag_prefix text NOT NULL DEFAULT '' CHECK (tag_prefix IN ('', 'Y'));
DROP INDEX IF EXISTS work_orders_open_tag;
CREATE UNIQUE INDEX IF NOT EXISTS work_orders_open_tag2 ON work_orders(tag_prefix, tag)
  WHERE status NOT IN ('picked_up','cancelled');
CREATE INDEX IF NOT EXISTS work_orders_cust ON work_orders(customer_id);
CREATE INDEX IF NOT EXISTS work_orders_status ON work_orders(status);

-- Parts and labor on a repair (for estimates and warranty claims;
-- invoicing and payment come in the next phase)
CREATE TABLE IF NOT EXISTS wo_lines (
  id          serial PRIMARY KEY,
  wo_id       integer NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'part' CHECK (kind IN ('part','labor','service')),
  part_no     text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  qty         numeric(10,2) NOT NULL DEFAULT 1,
  price       numeric(10,2) NOT NULL DEFAULT 0,
  warranty    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wo_lines_wo ON wo_lines(wo_id);

-- History of each repair: notes and status changes, who and when
CREATE TABLE IF NOT EXISTS wo_events (
  id         serial PRIMARY KEY,
  wo_id      integer NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  staff_id   integer REFERENCES staff(id) ON DELETE SET NULL,
  kind       text NOT NULL DEFAULT 'note',
  text       text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS wo_events_wo ON wo_events(wo_id);

CREATE SEQUENCE IF NOT EXISTS claim_number START 1001;

-- Warranty claims. These are filed on each manufacturer's website;
-- this keeps the details ready to copy and tracks the result.
CREATE TABLE IF NOT EXISTS warranty_claims (
  id           serial PRIMARY KEY,
  number       integer NOT NULL UNIQUE DEFAULT nextval('claim_number'),
  wo_id        integer REFERENCES work_orders(id) ON DELETE SET NULL,
  customer_id  integer REFERENCES customers(id) ON DELETE SET NULL,
  unit_id      integer REFERENCES units(id) ON DELETE SET NULL,
  brand        text NOT NULL DEFAULT '',
  model        text NOT NULL DEFAULT '',
  serial       text NOT NULL DEFAULT '',
  purchased_on date,
  failed_on    date,
  complaint    text NOT NULL DEFAULT '',
  cause        text NOT NULL DEFAULT '',
  correction   text NOT NULL DEFAULT '',
  parts        text NOT NULL DEFAULT '',
  labor_hours  numeric(6,2) NOT NULL DEFAULT 0,
  amount       numeric(10,2) NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','paid','denied')),
  claim_ref    text NOT NULL DEFAULT '',
  submitted_on date,
  paid_on      date,
  paid_amount  numeric(10,2),
  notes        text NOT NULL DEFAULT '',
  created_by   integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS warranty_claims_status ON warranty_claims(status);

CREATE TABLE IF NOT EXISTS settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Who did what (logins, edits, imports)
CREATE TABLE IF NOT EXISTS audit_log (
  id       bigserial PRIMARY KEY,
  staff_id integer REFERENCES staff(id) ON DELETE SET NULL,
  action   text NOT NULL,
  detail   text NOT NULL DEFAULT '',
  at       timestamptz NOT NULL DEFAULT now()
);

-- ================= Sales (phase 2) =================

-- Things we sell: equipment, parts, accessories, services.
CREATE TABLE IF NOT EXISTS items (
  id          serial PRIMARY KEY,
  part_no     text NOT NULL DEFAULT '',
  barcode     text NOT NULL DEFAULT '',
  description text NOT NULL,
  brand       text NOT NULL DEFAULT '',
  category    text NOT NULL DEFAULT 'part' CHECK (category IN ('equipment','part','accessory','service')),
  list_price  numeric(10,2) NOT NULL DEFAULT 0,
  cost        numeric(10,2) NOT NULL DEFAULT 0,
  on_hand     numeric(10,2) NOT NULL DEFAULT 0,
  reorder_at  numeric(10,2) NOT NULL DEFAULT 0,
  taxable     boolean NOT NULL DEFAULT true,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS items_part ON items(lower(part_no));
CREATE INDEX IF NOT EXISTS items_barcode ON items(barcode) WHERE barcode <> '';

-- Bank deposits. One deposit can hold several days' bags.
CREATE TABLE IF NOT EXISTS deposits (
  id           serial PRIMARY KEY,
  deposited_on date NOT NULL,
  cash         numeric(10,2) NOT NULL DEFAULT 0,
  checks       numeric(10,2) NOT NULL DEFAULT 0,
  notes        text NOT NULL DEFAULT '',
  created_by   integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- End of day: the drawer count. The drawer keeps its float (usually $200);
-- the rest goes in that day's deposit bag.
CREATE TABLE IF NOT EXISTS day_closes (
  id              serial PRIMARY KEY,
  business_date   date NOT NULL UNIQUE,
  float_amount    numeric(10,2) NOT NULL DEFAULT 200,
  cash_expected   numeric(10,2) NOT NULL DEFAULT 0,
  cash_counted    numeric(10,2) NOT NULL DEFAULT 0,
  checks_expected numeric(10,2) NOT NULL DEFAULT 0,
  checks_counted  numeric(10,2) NOT NULL DEFAULT 0,
  check_count     integer NOT NULL DEFAULT 0,
  over_short      numeric(10,2) NOT NULL DEFAULT 0,
  deposit_cash    numeric(10,2) NOT NULL DEFAULT 0,
  deposit_checks  numeric(10,2) NOT NULL DEFAULT 0,
  notes           text NOT NULL DEFAULT '',
  closed_by       integer REFERENCES staff(id) ON DELETE SET NULL,
  closed_at       timestamptz NOT NULL DEFAULT now(),
  deposit_id      integer REFERENCES deposits(id) ON DELETE SET NULL
);

CREATE SEQUENCE IF NOT EXISTS sale_number START 1001;

CREATE TABLE IF NOT EXISTS sales (
  id            serial PRIMARY KEY,
  number        integer NOT NULL UNIQUE DEFAULT nextval('sale_number'),
  customer_id   integer REFERENCES customers(id) ON DELETE SET NULL,
  wo_id         integer REFERENCES work_orders(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  -- tax: charge sales tax; ag: Texas Ag/Timber exemption; exempt: resale or other exemption certificate
  tax_mode      text NOT NULL DEFAULT 'tax' CHECK (tax_mode IN ('tax','ag','exempt')),
  tax_rate      numeric(6,3) NOT NULL DEFAULT 8.25,
  ag_number     text NOT NULL DEFAULT '',
  ag_expired_ok boolean NOT NULL DEFAULT false,
  exempt_note   text NOT NULL DEFAULT '',
  notes         text NOT NULL DEFAULT '',
  subtotal      numeric(10,2) NOT NULL DEFAULT 0,
  taxable_sub   numeric(10,2) NOT NULL DEFAULT 0,
  tax           numeric(10,2) NOT NULL DEFAULT 0,
  total         numeric(10,2) NOT NULL DEFAULT 0,
  created_by    integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz,
  voided_at     timestamptz,
  void_reason   text NOT NULL DEFAULT '',
  -- Customer's signature (finger on the screen), needed to charge to their account
  signature     bytea,
  signed_name   text NOT NULL DEFAULT '',
  signed_at     timestamptz
);
CREATE INDEX IF NOT EXISTS sales_status ON sales(status);
CREATE INDEX IF NOT EXISTS sales_cust ON sales(customer_id);
CREATE INDEX IF NOT EXISTS sales_wo ON sales(wo_id);
CREATE INDEX IF NOT EXISTS sales_paid ON sales(paid_at);

CREATE TABLE IF NOT EXISTS sale_lines (
  id          serial PRIMARY KEY,
  sale_id     integer NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  item_id     integer REFERENCES items(id) ON DELETE SET NULL,
  kind        text NOT NULL DEFAULT 'part' CHECK (kind IN ('equipment','part','accessory','service','labor','fee')),
  part_no     text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  serial      text NOT NULL DEFAULT '',
  qty         numeric(10,2) NOT NULL DEFAULT 1,
  list_price  numeric(10,2) NOT NULL DEFAULT 0,
  price       numeric(10,2) NOT NULL DEFAULT 0,
  taxable     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sale_lines_sale ON sale_lines(sale_id);

-- Money taken on a sale. Card payments are run on the QuickBooks Payments
-- reader; only the amount and the QuickBooks reference are kept here, never card numbers.
-- Lender financing (e.g. Sheffield) is "pending" until the lender's ACH arrives.
-- "account" means charged to the customer's account: pending until they pay it.
CREATE TABLE IF NOT EXISTS payments (
  id          serial PRIMARY KEY,
  sale_id     integer NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  method      text NOT NULL CHECK (method IN ('cash','check','card','account','ach','finance')),
  amount      numeric(10,2) NOT NULL CHECK (amount > 0),
  tendered    numeric(10,2),
  check_no    text NOT NULL DEFAULT '',
  ref         text NOT NULL DEFAULT '',
  lender      text NOT NULL DEFAULT '',
  dealer_fee  numeric(10,2) NOT NULL DEFAULT 0,
  status      text NOT NULL DEFAULT 'received' CHECK (status IN ('received','pending')),
  received_on date,
  received_amount numeric(10,2),
  -- How a pending charge was paid off later (cash, check, card or ach)
  settled_method text NOT NULL DEFAULT '',
  settled_by  integer REFERENCES staff(id) ON DELETE SET NULL,
  created_by  integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_sale ON payments(sale_id);
CREATE INDEX IF NOT EXISTS payments_pending ON payments(status) WHERE status = 'pending';

-- ================= Special orders (parts a customer ordered) =================
CREATE SEQUENCE IF NOT EXISTS special_order_number START 1001;
CREATE TABLE IF NOT EXISTS special_orders (
  id           serial PRIMARY KEY,
  number       integer NOT NULL UNIQUE DEFAULT nextval('special_order_number'),
  customer_id  integer NOT NULL REFERENCES customers(id),
  wo_id        integer REFERENCES work_orders(id) ON DELETE SET NULL,
  part_no      text NOT NULL DEFAULT '',
  description  text NOT NULL,
  qty          numeric(10,2) NOT NULL DEFAULT 1,
  price        numeric(10,2) NOT NULL DEFAULT 0,
  supplier     text NOT NULL DEFAULT '',
  expected_on  date,
  notes        text NOT NULL DEFAULT '',
  status       text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','arrived','picked_up','cancelled')),
  arrived_at   timestamptz,
  notified_at  timestamptz,
  notified_how text NOT NULL DEFAULT '',
  picked_up_at timestamptz,
  sale_id      integer REFERENCES sales(id) ON DELETE SET NULL,
  created_by   integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS special_orders_status ON special_orders(status);
CREATE INDEX IF NOT EXISTS special_orders_cust ON special_orders(customer_id);

CREATE TABLE IF NOT EXISTS special_order_events (
  id         serial PRIMARY KEY,
  order_id   integer NOT NULL REFERENCES special_orders(id) ON DELETE CASCADE,
  staff_id   integer REFERENCES staff(id) ON DELETE SET NULL,
  text       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS special_order_events_order ON special_order_events(order_id);

-- ================= Estimates, sales orders, card fee, credit limit, counter note =================
ALTER TABLE customers ADD COLUMN IF NOT EXISTS alert_note text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS credit_limit numeric(10,2);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'sale' CHECK (kind IN ('sale','estimate','order'));
ALTER TABLE sales ADD COLUMN IF NOT EXISTS valid_until date;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS from_id integer REFERENCES sales(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS converted_to integer REFERENCES sales(id) ON DELETE SET NULL;
ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_status_check;
ALTER TABLE sales ADD CONSTRAINT sales_status_check CHECK (status IN ('open','paid','void','converted'));
CREATE INDEX IF NOT EXISTS sales_kind ON sales(kind, status);
-- The 3% card fee line belongs to the card payment that caused it
ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS fee_payment_id integer REFERENCES payments(id) ON DELETE CASCADE;

-- What the tech did on the repair (prints on the invoice)
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS work_done text NOT NULL DEFAULT '';

-- Card on file (the card itself is kept by Gravity Payments; never the number here)
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_last4 text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_exp text NOT NULL DEFAULT '';        -- MM/YY
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_brand text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_mode text NOT NULL DEFAULT '';       -- '' none, 'owed' balance on account, 'fixed'
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_amount numeric(10,2);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_day int;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_signed_on date;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_signed_by text NOT NULL DEFAULT '';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS cof_note text NOT NULL DEFAULT '';

-- Machine details at check-in: chainsaw bar, batteries, hours, use (for warranty claims)
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS power text NOT NULL DEFAULT '';           -- '', gas, electric, battery
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS bar_size text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS bar_serial text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS battery_serials text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS hours text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS use_type text NOT NULL DEFAULT '';        -- '', home, commercial
ALTER TABLE units ADD COLUMN IF NOT EXISTS power text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS bar_size text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS bar_serial text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS battery_serials text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS use_type text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS bar_pitch text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS bar_gauge text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS bar_pitch text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS bar_gauge text NOT NULL DEFAULT '';

-- Old part numbers an item replaces (one per line). Searching an old number finds the new part.
ALTER TABLE items ADD COLUMN IF NOT EXISTS old_part_nos text NOT NULL DEFAULT '';

-- Parts by machine model (mowers etc.): blades, belts, filters, plugs. Managers add and fix rows.
CREATE TABLE IF NOT EXISTS model_parts (
  id           serial PRIMARY KEY,
  brand        text NOT NULL DEFAULT '',
  models       text NOT NULL DEFAULT '',   -- model names it fits, comma separated (e.g. TimeCutter, SS4200)
  deck         text NOT NULL DEFAULT '',   -- deck size in inches, blank = any
  kind         text NOT NULL DEFAULT 'other',
  part_no      text NOT NULL DEFAULT '',
  old_part_nos text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  qty          integer NOT NULL DEFAULT 1,
  note         text NOT NULL DEFAULT '',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
-- Starting list, from dealer and maker listings (Dec 2026). Check model and serial before ordering.
INSERT INTO model_parts(brand, models, deck, kind, part_no, old_part_nos, description, qty, note)
SELECT * FROM (VALUES
  ('Toro', 'TimeCutter, SS4200, SS4235, SS4260', '42', 'deck belt', '119-8819', '', 'Deck V-belt, 42 in TimeCutter', 1, 'Toro also lists 147-2924 for this belt. Check model and serial.'),
  ('Toro', 'TimeCutter, ZS 5000, 74387', '50', 'deck belt', '119-8820', '', 'Deck belt, 50 in TimeCutter (2011 to 2015)', 1, 'Newer 50 in decks may use 139-2399. Check model and serial.'),
  ('Exmark', 'Lazer Z', '60', 'blade', '103-6403', '', 'Blade, notched, 20.5 in (15/16 in hole)', 3, 'Other styles: 103-6383 solid, 103-6388 low lift, 103-6393 mulching, 103-6398 extreme.'),
  ('Exmark', 'Lazer Z', '60', 'blade', '103-6383', '', 'Blade, solid, 60 in deck', 3, ''),
  ('Exmark', 'Lazer Z', '60', 'blade', '103-6388', '', 'Blade, low lift, 60 in deck', 3, ''),
  ('Exmark', 'Lazer Z', '60', 'blade', '103-6393', '', 'Blade, mulching, 60 in deck', 3, ''),
  ('Exmark', 'Lazer Z', '60', 'blade', '103-6398', '', 'Blade, extreme, 60 in deck', 3, ''),
  ('Exmark', 'Lazer Z', '60', 'deck belt', '1-633127', '', 'Belt, blade drive, 60 in deck', 1, 'Exmark numbers changed over the years: check the serial.'),
  ('Scag', 'Freedom Z, SFZ61, SMFZ61, Turf Tiger, SMT61', '61', 'blade', '482879', '', 'Cutter blade, 21 in, for 61 in deck', 3, 'Aftermarket blades also list 48111 for this blade.'),
  ('EGO', 'LM2100, LM2100SP, LM2101, LM2102SP, LM2140SP', '21', 'blade', 'AB2100', '3705938001', 'Mower blade, 21 in', 1, ''),
  ('EGO', 'LM2130, LM2133, LM2130SP, LM2135SP, LM2150SP, LM2156SP', '21', 'blade', 'AB2101D', '', 'Mulching blade set, 21 in', 1, 'Not for the LM2100 line.'),
  ('Toro', 'Recycler', '21', 'blade', '89914P', '', 'Blade, 21 in Recycler and Lawn-Boy', 1, 'Check model and serial.'),
  ('Toro', 'Super Recycler', '21', 'blade', '108-3759-03', '', 'Blade, 21 in Super Recycler, standard bagging', 1, 'Check model and serial.'),
  ('Toro', 'Super Recycler', '21', 'air filter', '130-8165', '', 'Air filter, Super Recycler', 1, ''),
  ('Toro', 'Super Recycler', '21', 'spark plug', '130-8167', '', 'Spark plug, Super Recycler', 1, ''),
  ('Toro', 'Recycler, Super Recycler', '21', 'service kit', '130-8147', '', 'Walk-behind maintenance kit, Briggs and Stratton engine (oil, plug, air filter, stabilizer)', 1, ''),
  ('Toro', 'Recycler, Super Recycler', '21', 'service kit', '130-8148', '', 'Maintenance kit, Briggs EXi 163cc engine', 1, 'Only for serial 400000000 and up.')
) AS v(brand, models, deck, kind, part_no, old_part_nos, description, qty, note)
WHERE NOT EXISTS (SELECT 1 FROM model_parts);

-- Used equipment: trade-ins and used units to resell, with every dollar of labor and parts put into them
CREATE SEQUENCE IF NOT EXISTS used_number START 1001;
CREATE TABLE IF NOT EXISTS used_units (
  id            serial PRIMARY KEY,
  number        integer NOT NULL UNIQUE DEFAULT nextval('used_number'),
  brand         text NOT NULL DEFAULT '',
  model         text NOT NULL DEFAULT '',
  serial        text NOT NULL DEFAULT '',
  year          text NOT NULL DEFAULT '',
  hours         text NOT NULL DEFAULT '',
  deck          text NOT NULL DEFAULT '',
  acquired_how  text NOT NULL DEFAULT 'trade-in' CHECK (acquired_how IN ('trade-in','bought','other')),
  customer_id   integer REFERENCES customers(id) ON DELETE SET NULL,
  acquired_on   date,
  acquired_cost numeric(10,2) NOT NULL DEFAULT 0,
  asking_price  numeric(10,2),
  status        text NOT NULL DEFAULT 'prep' CHECK (status IN ('prep','for_sale','sold','scrapped')),
  sold_price    numeric(10,2),
  sold_on       date,
  sale_id       integer REFERENCES sales(id) ON DELETE SET NULL,
  notes         text NOT NULL DEFAULT '',
  created_by    integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS used_costs (
  id          serial PRIMARY KEY,
  used_id     integer NOT NULL REFERENCES used_units(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'part' CHECK (kind IN ('part','labor','upgrade','other')),
  part_no     text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  qty         numeric(10,2) NOT NULL DEFAULT 1,
  cost        numeric(10,2) NOT NULL DEFAULT 0,
  staff_id    integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS used_costs_unit ON used_costs(used_id);

-- One-time additions to starting lists (so a part a manager removed doesn't come back)
CREATE TABLE IF NOT EXISTS seed_marks (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now());
-- More Scag and Exmark parts (Dec 2026), from dealer parts catalogs and matching listings
INSERT INTO model_parts(brand, models, deck, kind, part_no, old_part_nos, description, qty, note)
SELECT * FROM (VALUES
  ('Scag', 'Liberty Z, SZL48, SMZL48', '48', 'deck belt', '485350', '', 'Cutter deck belt, Liberty Z 48 in', 1, 'Check model and serial.'),
  ('Scag', 'Freedom Z, SFZ48, SMFZ48', '48', 'deck belt', '483325', '', 'Cutter deck belt, Freedom Z 48 in', 1, 'Check model and serial.'),
  ('Scag', 'Freedom Z, SFZ52, SMFZ52', '52', 'deck belt', '483326', '', 'Cutter deck belt, Freedom Z 52 in', 1, 'Aftermarket SureFit 504-00099 also fits. Check model and serial.'),
  ('Scag', 'Tiger Cat, Tiger Cat II, STC48, STCII48, SMTC48, Tiger Cub, Wildcat', '48', 'deck belt', '483241', '485634', 'Cutter deck belt, 48 in Tiger Cat, Tiger Cub, Wildcat', 1, 'Check model and serial.'),
  ('Scag', 'Tiger Cat II, STCII52, STCII-52V', '52', 'deck belt', '486284', '', 'Cutter deck drive belt, Tiger Cat II 52 in', 1, 'From the dealer parts catalog: check serial range.'),
  ('Exmark', 'Lazer Z', '52', 'blade', '103-6402', '', 'Blade, notched, 52 in deck (15/16 in hole)', 3, 'Check model and serial.'),
  ('Exmark', 'Lazer Z', '52', 'deck belt', '1-633366', '', 'Belt, blade drive, 52 in deck (older Lazer Z)', 1, 'Newer air-cooled Lazer Z (serial 790,000 and up) use a different belt.'),
  ('Exmark', 'Lazer Z, Metro HP', '72', 'deck belt', '1-643052', '', 'Belt, blade drive, 72 in deck', 1, 'Check model and serial.'),
  ('Exmark', 'Lazer Z S-Series, LZS, Lazer Z E-Series, LZE', '', 'hydro filter', '116-0164', '', 'Hydro (transmission) filter', 2, 'Listed for Lazer Z S 48 and 60 in, and E 60 in. Some kits use 2 per machine.'),
  ('Exmark', 'Lazer Z E-Series, LZE', '', 'oil filter', '49065-2071', '', 'Engine oil filter, Kawasaki engine', 1, 'Kawasaki number. Check the engine model on the engine tag.'),
  ('Exmark', 'Lazer Z E-Series, LZE', '', 'air filter', '11013-7038', '', 'Air filter, primary, Kawasaki engine', 1, 'Kawasaki number. Check the engine model on the engine tag.'),
  ('Exmark', 'Lazer Z E-Series, LZE', '', 'air filter', '11013-7039', '', 'Air filter, inner (secondary), Kawasaki engine', 1, 'Kawasaki number. Check the engine model on the engine tag.')
) AS v(brand, models, deck, kind, part_no, old_part_nos, description, qty, note)
WHERE NOT EXISTS (SELECT 1 FROM seed_marks WHERE name = 'model_parts_2');
INSERT INTO seed_marks(name) VALUES ('model_parts_2') ON CONFLICT DO NOTHING;

-- History brought over from Flyntlok: past invoices, repair orders and estimates, one row per line
CREATE TABLE IF NOT EXISTS old_history (
  id           serial PRIMARY KEY,
  customer_id  integer REFERENCES customers(id) ON DELETE CASCADE,
  doc_type     text NOT NULL DEFAULT 'invoice' CHECK (doc_type IN ('invoice','repair','estimate')),
  doc_no       text NOT NULL,
  doc_date     date,
  unit_text    text NOT NULL DEFAULT '',
  serial       text NOT NULL DEFAULT '',
  part_no      text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  qty          numeric(10,2) NOT NULL DEFAULT 0,
  price        numeric(10,2) NOT NULL DEFAULT 0,
  line_total   numeric(10,2) NOT NULL DEFAULT 0,
  doc_total    numeric(10,2),
  notes        text NOT NULL DEFAULT '',
  tech         text NOT NULL DEFAULT '',
  line_no      integer NOT NULL DEFAULT 0,
  imported_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS old_history_cust ON old_history(customer_id, doc_date DESC);
CREATE INDEX IF NOT EXISTS old_history_doc ON old_history(doc_type, doc_no);
CREATE INDEX IF NOT EXISTS old_history_serial ON old_history(lower(serial)) WHERE serial <> '';

-- A machine one customer sold to another
CREATE TABLE IF NOT EXISTS unit_transfers (
  id             serial PRIMARY KEY,
  unit_id        integer NOT NULL REFERENCES units(id) ON DELETE CASCADE,
  from_customer  integer REFERENCES customers(id) ON DELETE SET NULL,
  to_customer    integer REFERENCES customers(id) ON DELETE SET NULL,
  transferred_on date NOT NULL DEFAULT CURRENT_DATE,
  note           text NOT NULL DEFAULT '',
  staff_id       integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS unit_transfers_unit ON unit_transfers(unit_id);

-- Labor timer: a tech taps Start on a repair and Stop when done; the hours go on the repair
CREATE TABLE IF NOT EXISTS labor_timers (
  id         serial PRIMARY KEY,
  wo_id      integer NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  staff_id   integer NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  hours      numeric(6,2),
  line_id    integer REFERENCES wo_lines(id) ON DELETE SET NULL,
  note       text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS labor_timers_running ON labor_timers(staff_id) WHERE stopped_at IS NULL;
CREATE INDEX IF NOT EXISTS labor_timers_wo ON labor_timers(wo_id);

-- Shop labor rate set to $110 an hour (owner, Dec 2026). Once only, and only over the $95 placeholder.
UPDATE settings SET value = '110'::jsonb WHERE key = 'shop_labor_rate' AND value = '95'::jsonb
  AND NOT EXISTS (SELECT 1 FROM seed_marks WHERE name = 'shop_labor_rate_110');
INSERT INTO seed_marks(name) VALUES ('shop_labor_rate_110') ON CONFLICT DO NOTHING;

-- Sold machines report: where each machine came from and when we received it
ALTER TABLE units ADD COLUMN IF NOT EXISTS received_on date;
ALTER TABLE units ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS sale_line_id integer REFERENCES sale_lines(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS units_purchased ON units(purchased_on);
-- Unit sales analysis: what the machine cost us and what the customer paid
ALTER TABLE units ADD COLUMN IF NOT EXISTS year text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS condition text NOT NULL DEFAULT 'new';
ALTER TABLE units ADD COLUMN IF NOT EXISTS classification text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS cost numeric(10,2);
ALTER TABLE units ADD COLUMN IF NOT EXISTS sold_price numeric(10,2);
ALTER TABLE units ADD COLUMN IF NOT EXISTS counter_person text NOT NULL DEFAULT '';
ALTER TABLE units ADD COLUMN IF NOT EXISTS invoice_no text NOT NULL DEFAULT '';

-- Machines brought in with Flyntlok's long make names ("Scag Power Equipment") use the shop's brand name
UPDATE units u SET brand = b.name FROM (VALUES ('Toro'), ('Scag'), ('Exmark'), ('EGO'), ('ECHO'), ('STIHL')) AS b(name)
  WHERE u.brand ~* ('^' || b.name || '\M') AND u.brand <> b.name;

-- Suppliers and how each one takes an uploaded order
CREATE TABLE IF NOT EXISTS suppliers (
  id         serial PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  format     text NOT NULL DEFAULT 'plain',
  max_lines  integer,
  order_url  text NOT NULL DEFAULT '',
  how_to     text NOT NULL DEFAULT '',
  active     boolean NOT NULL DEFAULT true
);
ALTER TABLE items ADD COLUMN IF NOT EXISTS supplier_id integer REFERENCES suppliers(id) ON DELETE SET NULL;
INSERT INTO suppliers(name, format, max_lines, how_to)
SELECT * FROM (VALUES
  ('STIHL', 'plain', NULL::int, 'No file upload. Order on their site or by phone.'),
  ('Texas Outdoor Power', 'item_qty_comment', 1000, 'CSV file (UTF-8): item number, quantity, comment. Up to 1000 lines.'),
  ('Scag', 'item_qty', NULL, 'Upload with their Add To Cart template (CSV).'),
  ('Medart', 'plain', NULL, 'No file upload.'),
  ('Power Distributors', 'plain', NULL, 'No file upload.'),
  ('Kawasaki', 'plain', NULL, 'No file upload.'),
  ('Lightbourn', 'item_qty', NULL, 'Quick Order Import template.'),
  ('Rotary', 'qty_item', NULL, 'CSV file: order quantity, then item number. On a Mac, save as Windows CSV.'),
  ('The Toro Company', 'item_qty_comment', 500, 'Item number, quantity, bin or text. Up to 500 rows. After uploading, check Bulk Order under My Account and PLACE the order.'),
  ('Chervon', 'plain', NULL, 'No file upload.'),
  ('Marr Bros', 'item_qty', NULL, 'Order Pad upload file.'),
  ('Smith''s South Central', 'plain', NULL, 'No file upload.')
) AS v(name, format, max_lines, how_to)
WHERE NOT EXISTS (SELECT 1 FROM seed_marks WHERE name = 'suppliers_1')
ON CONFLICT (name) DO NOTHING;
INSERT INTO seed_marks(name) VALUES ('suppliers_1') ON CONFLICT DO NOTHING;

-- Purchase orders: parts we order from a supplier, then receive into stock
CREATE SEQUENCE IF NOT EXISTS po_number START 5001;
CREATE TABLE IF NOT EXISTS purchase_orders (
  id          serial PRIMARY KEY,
  number      integer NOT NULL UNIQUE DEFAULT nextval('po_number'),
  supplier_id integer NOT NULL REFERENCES suppliers(id),
  status      text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','ordered','received','cancelled')),
  note        text NOT NULL DEFAULT '',
  created_by  integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  ordered_at  timestamptz,
  received_at timestamptz
);
CREATE TABLE IF NOT EXISTS po_lines (
  id           serial PRIMARY KEY,
  po_id        integer NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id      integer REFERENCES items(id) ON DELETE SET NULL,
  part_no      text NOT NULL DEFAULT '',
  description  text NOT NULL DEFAULT '',
  qty          numeric(10,2) NOT NULL DEFAULT 1,
  cost         numeric(10,2) NOT NULL DEFAULT 0,
  received_qty numeric(10,2) NOT NULL DEFAULT 0,
  comment      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS po_lines_po ON po_lines(po_id);
CREATE INDEX IF NOT EXISTS po_lines_item ON po_lines(item_id);

-- Heading row some suppliers' templates start with (Scag, Lightbourn); Lightbourn wants quantity first
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS header text NOT NULL DEFAULT '';
UPDATE suppliers SET header = 'Item Number,Quantity', how_to = 'Their Add To Cart template: Item Number, Quantity (CSV).'
  WHERE name = 'Scag' AND NOT EXISTS (SELECT 1 FROM seed_marks WHERE name = 'suppliers_2');
UPDATE suppliers SET format = 'qty_item', header = 'Quantity,Item #', how_to = 'Their Quick Order Import template: Quantity, Item #.'
  WHERE name = 'Lightbourn' AND NOT EXISTS (SELECT 1 FROM seed_marks WHERE name = 'suppliers_2');
INSERT INTO seed_marks(name) VALUES ('suppliers_2') ON CONFLICT DO NOTHING;

-- Demo and rental units: shop machines lent or rented to customers, with a log of every trip out
CREATE TABLE IF NOT EXISTS rental_units (
  id          serial PRIMARY KEY,
  tag         text NOT NULL UNIQUE,
  kind        text NOT NULL DEFAULT 'mower',
  description text NOT NULL DEFAULT '',
  model_no    text NOT NULL DEFAULT '',
  serial      text NOT NULL DEFAULT '',
  owner       text NOT NULL DEFAULT 'demo' CHECK (owner IN ('demo','rental')),
  status      text NOT NULL DEFAULT 'available' CHECK (status IN ('available','out','shop','retired')),
  hours       numeric(10,1),
  swap_at     numeric(10,1),
  notes       text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rental_trips (
  id            serial PRIMARY KEY,
  unit_id       integer NOT NULL REFERENCES rental_units(id) ON DELETE CASCADE,
  customer_id   integer REFERENCES customers(id) ON DELETE SET NULL,
  renter_name   text NOT NULL DEFAULT '',
  out_on        date,
  hours_out     numeric(10,1),
  billing       text NOT NULL DEFAULT 'no_charge',
  in_on         date,
  hours_in      numeric(10,1),
  return_status text,
  invoice_no    text NOT NULL DEFAULT '',
  notes         text NOT NULL DEFAULT '',
  open          boolean NOT NULL DEFAULT false,
  src           text NOT NULL DEFAULT '',
  created_by    integer REFERENCES staff(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rental_trips_unit ON rental_trips(unit_id, id);
CREATE INDEX IF NOT EXISTS rental_trips_cust ON rental_trips(customer_id);
CREATE UNIQUE INDEX IF NOT EXISTS rental_trips_one_open ON rental_trips(unit_id) WHERE open;
CREATE TABLE IF NOT EXISTS rental_waits (
  id          serial PRIMARY KEY,
  unit_id     integer REFERENCES rental_units(id) ON DELETE CASCADE,
  customer_id integer REFERENCES customers(id) ON DELETE SET NULL,
  renter_name text NOT NULL DEFAULT '',
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Each person's own screen setup (which sheet columns they see, and in what order)
CREATE TABLE IF NOT EXISTS staff_prefs (
  staff_id integer PRIMARY KEY REFERENCES staff(id) ON DELETE CASCADE,
  value    jsonb NOT NULL DEFAULT '{}'
);

-- Demos & rentals use the workbook's own choices: Status Available / Reserved / Out / REPAIR,
-- Billing Paid / Un-paid / No Charge, Repair status Awaiting Start / In-Progress / Complete
ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS repair_status text NOT NULL DEFAULT '';
ALTER TABLE rental_units ADD COLUMN IF NOT EXISTS color text;
ALTER TABLE rental_trips ADD COLUMN IF NOT EXISTS end_unit text NOT NULL DEFAULT '';
ALTER TABLE rental_units DROP CONSTRAINT IF EXISTS rental_units_status_check;
ALTER TABLE rental_units ADD CONSTRAINT rental_units_status_check CHECK (status IN ('available','reserved','out','shop','retired'));
UPDATE rental_trips SET billing = 'unpaid' WHERE billing = 'charge';
UPDATE rental_trips SET billing = 'paid' WHERE billing = 'invoiced';

-- Roles on demo/rental trips: rows have no color until a role is picked
ALTER TABLE rental_trips ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT '';

-- Every change made to a demo/rental unit or its trips, kept for good (never edited or deleted)
CREATE TABLE IF NOT EXISTS rental_changes (
  id        bigserial PRIMARY KEY,
  unit_id   integer NOT NULL REFERENCES rental_units(id),
  trip_id   integer REFERENCES rental_trips(id),
  staff_id  integer REFERENCES staff(id),
  at        timestamptz NOT NULL DEFAULT now(),
  what      text NOT NULL,
  from_v    text NOT NULL DEFAULT '',
  to_v      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS rental_changes_unit ON rental_changes(unit_id, at);

-- Check in: customer PO, pickup and delivery, estimate first, and the salesperson who wrote it up
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS po_number text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS pickup text NOT NULL DEFAULT '';        -- '', pickup, deliver, both
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS pickup_note text NOT NULL DEFAULT '';
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS estimate_first boolean NOT NULL DEFAULT false;
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS salesperson_id integer REFERENCES staff(id) ON DELETE SET NULL;
UPDATE work_orders SET salesperson_id = created_by WHERE salesperson_id IS NULL AND created_by IS NOT NULL;

-- One invoice for several repairs: every repair on a sale, and which repair each line came from
CREATE TABLE IF NOT EXISTS sale_wos (
  sale_id integer NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  wo_id   integer NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  PRIMARY KEY (sale_id, wo_id)
);
ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS wo_id integer REFERENCES work_orders(id) ON DELETE SET NULL;
INSERT INTO sale_wos(sale_id, wo_id) SELECT id, wo_id FROM sales WHERE wo_id IS NOT NULL ON CONFLICT DO NOTHING;

-- Used equipment: does it come with a battery and charger
ALTER TABLE used_units ADD COLUMN IF NOT EXISTS battery text NOT NULL DEFAULT '';   -- '', yes, no, na
ALTER TABLE used_units ADD COLUMN IF NOT EXISTS charger text NOT NULL DEFAULT '';   -- '', yes, no, na
ALTER TABLE used_units ADD COLUMN IF NOT EXISTS battery_serials text NOT NULL DEFAULT '';

-- A customer's own price for an item (saved from a sale), used the next time it's added to their sale
CREATE TABLE IF NOT EXISTS customer_prices (
  customer_id integer NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  item_id     integer NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  price       numeric(10,2) NOT NULL,
  saved_by    integer REFERENCES staff(id) ON DELETE SET NULL,
  saved_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, item_id)
);

-- Returns and refunds: a return is its own receipt (kind 'return', R-number) with the returned lines as minus quantities
-- and the refund as a minus payment, so the close of day, sales tax and stock all come out right.
DO $$ BEGIN
  ALTER TABLE sales DROP CONSTRAINT IF EXISTS sales_kind_check;
  ALTER TABLE sales ADD CONSTRAINT sales_kind_check CHECK (kind IN ('sale','estimate','order','return'));
  ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_amount_check;
  ALTER TABLE payments ADD CONSTRAINT payments_amount_check CHECK (amount <> 0);
  ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
  ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('cash','check','card','account','ach','finance','shopcheck','checkhold'));
END $$;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS return_of integer REFERENCES sales(id) ON DELETE SET NULL;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS return_reason text NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS sales_return_of ON sales(return_of);
ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS return_of integer REFERENCES sale_lines(id) ON DELETE SET NULL;
ALTER TABLE sale_lines ADD COLUMN IF NOT EXISTS restock boolean NOT NULL DEFAULT false;

-- Inventory: every change to the count on hand that isn't a sale or a received order, with why and who
CREATE TABLE IF NOT EXISTS inv_adjustments (
  id         serial PRIMARY KEY,
  item_id    integer NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  from_qty   numeric(10,2) NOT NULL,
  to_qty     numeric(10,2) NOT NULL,
  reason     text NOT NULL,
  note       text NOT NULL DEFAULT '',
  cost       numeric(10,2) NOT NULL DEFAULT 0,
  count_id   integer,
  staff_id   integer REFERENCES staff(id) ON DELETE SET NULL,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inv_adj_item ON inv_adjustments(item_id, at);
CREATE INDEX IF NOT EXISTS inv_adj_at ON inv_adjustments(at);
-- The yearly physical count: open while people count the shelves, then a manager posts it
CREATE TABLE IF NOT EXISTS inv_counts (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  status     text NOT NULL DEFAULT 'open' CHECK (status IN ('open','posted','cancelled')),
  started_by integer REFERENCES staff(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  posted_by  integer REFERENCES staff(id) ON DELETE SET NULL,
  posted_at  timestamptz,
  zero_uncounted boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_counts_one_open ON inv_counts((true)) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS inv_count_lines (
  count_id   integer NOT NULL REFERENCES inv_counts(id) ON DELETE CASCADE,
  item_id    integer NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  counted    numeric(10,2) NOT NULL DEFAULT 0,
  on_hand_at numeric(10,2) NOT NULL,   -- what the system said when this item was first counted, or last recounted (sales during the count are allowed for)
  counted_by integer REFERENCES staff(id) ON DELETE SET NULL,
  counted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (count_id, item_id)
);
-- Repair parts tied to inventory. stock_out: how many of a warranty part have come out of stock (paid parts come out through the sale)
ALTER TABLE wo_lines ADD COLUMN IF NOT EXISTS item_id integer REFERENCES items(id) ON DELETE SET NULL;
ALTER TABLE wo_lines ADD COLUMN IF NOT EXISTS stock_out numeric(10,2) NOT NULL DEFAULT 0;
-- Parts put into a used machine, tied to inventory. stock_out: how many came out of stock (0 for ones added before this, or not in inventory)
ALTER TABLE used_costs ADD COLUMN IF NOT EXISTS item_id integer REFERENCES items(id) ON DELETE SET NULL;
ALTER TABLE used_costs ADD COLUMN IF NOT EXISTS stock_out numeric(10,2) NOT NULL DEFAULT 0;
