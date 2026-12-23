'use strict';
// Made-up sample data for the practice copy. Every name, phone number and
// serial number here is fake. Phone numbers use 555-01xx, which is never a
// real number.
const db = require('./db');
const auth = require('./auth');

// Practice sign-ins. These PINs are shown on the practice sign-in screen on purpose.
const PRACTICE_STAFF = [
  { name: 'Practice Manager', role: 'manager', pin: '1111', color: 'c-g' },
  { name: 'Practice Counter', role: 'counter', pin: '2222', color: 'c-b' },
  { name: 'Practice Tech', role: 'tech', pin: '3333', color: 'c-o' }
];

const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// Sample things to sell. Part numbers start with PRAC- so they are clearly fake.
const PRACTICE_ITEMS = [
  ['equipment', 'Toro', 'PRAC-TC50', '', 'TimeCutter 50 in zero-turn (practice)', 4299, 3400, 2, 1],
  ['equipment', 'STIHL', 'PRAC-MS271', '', 'MS 271 chainsaw (practice)', 449.99, 330, 4, 2],
  ['equipment', 'EGO', 'PRAC-LM2100', '', 'Power+ 21 in push mower (practice)', 549, 410, 3, 1],
  ['part', 'Toro', 'PRAC-117-1234', '000000001234', 'Deck belt', 42.99, 24.5, 6, 2],
  ['part', 'Scag', 'PRAC-BLADE-61', '000000005678', '61 in blade', 28.5, 14.25, 12, 6],
  ['part', '', 'PRAC-OIL-48', '000000009012', 'Engine oil 48 oz', 14.99, 7.8, 24, 10],
  ['part', 'ECHO', 'PRAC-LINE-095', '000000003456', 'Trimmer line .095 1 lb', 12.99, 6.1, 3, 5],
  ['accessory', 'STIHL', 'PRAC-GLOVE', '', 'Work gloves', 19.99, 9, 10, 3],
  ['service', '', 'PRAC-SHARPEN', '', 'Sharpen mower blade', 12, 0, 0, 0]
];

async function seedItems() {
  if (!db.SANDBOX) return;
  if ((await db.one('SELECT count(*)::int AS n FROM items')).n > 0) return;
  for (const [category, brand, part, barcode, desc, list, cost, onHand, reorder] of PRACTICE_ITEMS) {
    await db.q(`INSERT INTO items(category, brand, part_no, barcode, description, list_price, cost, on_hand, reorder_at, taxable)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,true)`, [category, brand, part, barcode, desc, list, cost, onHand, reorder]);
  }
  // Sample parts ordered from suppliers, so the reorder list and purchase orders have something to show
  for (const [brand, sup] of [['Toro', 'The Toro Company'], ['Scag', 'Scag'], ['ECHO', 'Texas Outdoor Power'], ['', 'Rotary']]) {
    await db.q(`UPDATE items SET supplier_id = (SELECT id FROM suppliers WHERE name=$2) WHERE category='part' AND brand=$1`, [brand, sup]);
  }
}

async function seedOrders() {
  if (!db.SANDBOX) return;
  if ((await db.one('SELECT count(*)::int AS n FROM special_orders')).n > 0) return;
  const cust = async name => (await db.one('SELECT id FROM customers WHERE name=$1', [name]))?.id;
  const rows = [
    ['Sample Farmer', 'PRAC-BELT-60', 'Deck belt, 60 in deck', 1, 54.99, 'Exmark', 'arrived', null],
    ['Jordan Practice', 'PRAC-CARB-225', 'Carburetor for SRM-225', 1, 42.5, 'ECHO', 'arrived', 'text'],
    ['Pat Example', 'PRAC-BAT-56', '56V 5.0Ah battery', 1, 299, 'EGO', 'ordered', null],
    ['Morgan Demo', 'PRAC-SEAT', 'Suspension seat', 1, 389, 'Scag', 'ordered', null]
  ];
  for (const [name, part, desc, qty, price, supplier, status, told] of rows) {
    const cid = await cust(name);
    if (!cid) continue;
    const o = await db.one(`INSERT INTO special_orders(customer_id, part_no, description, qty, price, supplier, status, expected_on,
        arrived_at, notified_at, notified_how, created_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7, CURRENT_DATE + 3, CASE WHEN $7='arrived' THEN now() - interval '1 day' END,
        CASE WHEN $8::text IS NOT NULL THEN now() - interval '20 hours' END, COALESCE($8,''), now() - interval '6 days') RETURNING id`,
      [cid, part, desc, qty, price, supplier, status, told]);
    await db.q('INSERT INTO special_order_events(order_id, text) VALUES ($1,$2)', [o.id, 'Ordered from ' + supplier]);
  }
}

// Sample demo and rental units, with made-up renters
async function seedRentals() {
  if (!db.SANDBOX) return;
  if ((await db.one('SELECT count(*)::int AS n FROM rental_units')).n > 0) return;
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const add = async (tag, desc, model, serial, owner, status, hours, swap) => (await db.one(
    `INSERT INTO rental_units(tag, description, model_no, serial, owner, status, hours, swap_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [tag, desc, model, serial, owner, status, hours, swap])).id;
  const trip = (u, who, out, ho, inn, hi, ret, notes, open) => db.q(
    `INSERT INTO rental_trips(unit_id, renter_name, out_on, hours_out, in_on, hours_in, return_status, notes, open) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [u, who, out, ho, inn, hi, ret, notes, !!open]);
  const a = await add('#1', '52 in Tiger Cat II (practice)', 'PRAC-STC-52', 'PRAC-DEMO-01', 'demo', 'available', 21.3, null);
  await trip(a, 'Pat Example', day(-40), 0.5, day(-39), 4.7, 'good', '');
  await trip(a, 'Sample Farmer', day(-20), 4.7, day(-18), 21.3, 'service', 'Sharpened blades, topped off oil');
  const b = await add('#2', '61 in Tiger Cat II (practice)', 'PRAC-STC-61', 'PRAC-DEMO-02', 'rental', 'out', 780.5, 800);
  await trip(b, 'Morgan Demo', day(-30), 760.2, day(-28), 771.0, 'good', '');
  await trip(b, 'Casey Testman', day(-3), 780.5, null, null, null, '', true);
  const c = await add('#3', '60 in Lazer Z (practice)', 'PRAC-LZ-60', 'PRAC-DEMO-03', 'demo', 'shop', 45.0, null);
  await trip(c, 'Jordan Practice', day(-9), 38.6, day(-2), 45.0, 'repair', 'Bent blade, deck belt off');
  await db.q("UPDATE rental_units SET repair_status='progress' WHERE id=$1", [c]);
  await db.q(`INSERT INTO rental_waits(unit_id, renter_name, note) VALUES ($1, 'Pat Example', 'Wants it Saturday')`, [b]);
}

async function seed() {
  if (!db.SANDBOX) throw new Error('Sample data only goes in the practice copy.');
  await seedItems();
  await seedOrders().catch(() => {});
  await seedRentals().catch(e => console.error('practice rentals', e.message));
  const have = await db.one('SELECT count(*)::int AS n FROM staff');
  if (have.n > 0) return;

  await db.tx(async c => {
    const staff = {};
    for (const s of PRACTICE_STAFF) {
      staff[s.role] = (await c.query('INSERT INTO staff(name, role, pin_hash, color) VALUES ($1,$2,$3,$4) RETURNING id',
        [s.name, s.role, auth.hashPin(s.pin), s.color])).rows[0].id;
    }

    const custs = [
      ['Sample Farmer', 'Sample Ranch', 'text', ['9795550101', '9795550102'], 'AG-PRACTICE-1', day(400)],
      ['Pat Example', '', 'both', ['9795550103'], '', null],
      ['Casey Testman', 'Testman Cattle Co.', 'call', ['9795550104'], 'AG-PRACTICE-2', day(-40)],
      ['Jordan Practice', '', 'text', ['9795550105'], '', null],
      ['Riley Sample', '', 'email', ['9795550106'], 'AG-PRACTICE-3', day(20)],
      ['Morgan Demo', 'Demo Landscaping', 'text', ['9795550107', '9795550108', '9795550109'], '', null]
    ];
    const ids = [];
    for (const [name, company, pref, phones, ag, agExp] of custs) {
      const email = pref === 'email' || pref === 'both' ? name.toLowerCase().replace(/\s+/g, '.') + '@example.com' : '';
      const id = (await c.query(
        `INSERT INTO customers(name, company, email, contact_pref, ag_number, ag_expires, address, notes)
         VALUES ($1,$2,$3,$4,$5,$6,'100 Practice Rd, Brenham, TX 77833','Practice customer. Not a real person.') RETURNING id`,
        [name, company, email, pref, ag, agExp])).rows[0].id;
      for (const [i, p] of phones.entries()) {
        await c.query('INSERT INTO customer_phones(customer_id, phone, label, position) VALUES ($1,$2,$3,$4)', [id, p, ['Cell', 'Work', 'Home'][i], i + 1]);
      }
      ids.push(id);
    }

    const units = [
      [0, 'Toro', 'TimeCutter 50 in', 'PRAC-TC-0001', day(-300), day(800)],
      [0, 'STIHL', 'MS 271 chainsaw', 'PRAC-MS-0002', day(-900), day(-170)],
      [1, 'EGO', 'Power+ push mower', 'PRAC-EGO-0003', day(-60), day(1700)],
      [2, 'Scag', 'Patriot 61 in', 'PRAC-SC-0004', day(-150), day(950)],
      [3, 'ECHO', 'SRM-225 trimmer', 'PRAC-EC-0005', day(-1200), day(-500)],
      [5, 'Exmark', 'Lazer Z 60 in', 'PRAC-EX-0006', day(-200), day(900)]
    ];
    const uid = [];
    for (const [ci, brand, model, serial, bought, war] of units) {
      uid.push((await c.query(
        'INSERT INTO units(customer_id, brand, model, serial, purchased_on, warranty_until) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
        [ids[ci], brand, model, serial, bought, war])).rows[0].id);
    }

    const repairs = [
      [1001, 0, 0, 'Deck belt squeals, cuts uneven', 'in_repair', staff.tech, day(2)],
      [1002, 0, 1, 'Will not start, chain dull', 'waiting_parts', staff.tech, day(5)],
      [1003, 1, 2, 'Blade spins slow', 'diagnosing', null, null],
      [1004, 2, 3, 'Oil change and blades sharpened', 'ready', staff.tech, day(-1)],
      [1005, 3, 4, 'Line will not feed', 'checked_in', null, day(3)],
      [1006, 5, 5, 'Hydraulic leak on the left side', 'checked_in', null, day(-2)]
    ];
    for (const [tag, ci, ui, problem, status, tech, promised] of repairs) {
      const u = units[ui];
      const w = (await c.query(
        `INSERT INTO work_orders(tag, customer_id, unit_id, unit_text, serial, problem, status, tech_id, promised_on, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now() - ($11 || ' days')::interval) RETURNING id`,
        [tag, ids[ci], uid[ui], `${u[1]} ${u[2]}`, u[3], problem, status, tech, promised, staff.counter, String(tag - 1000)])).rows[0].id;
      await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'status','Checked in')", [w, staff.counter]);
      if (tag === 1001) {
        await c.query("INSERT INTO wo_lines(wo_id, kind, part_no, description, qty, price, warranty) VALUES ($1,'part','PRAC-117-1234','Deck belt',1,42.99,true),($1,'labor','','Replace deck belt',1,0,true)", [w]);
        await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note','Belt frayed. Under warranty.')", [w, staff.tech]);
      }
      if (tag === 1004) {
        await c.query("INSERT INTO wo_lines(wo_id, kind, part_no, description, qty, price) VALUES ($1,'service','','Oil change',1,49.95),($1,'service','','Sharpen blades',3,12.00),($1,'part','PRAC-OIL-48','Engine oil 48 oz',1,14.99)", [w]);
      }
      if (tag === 1002) {
        await c.query("INSERT INTO wo_lines(wo_id, kind, part_no, description, qty, price) VALUES ($1,'part','PRAC-CARB-22','Carburetor',1,64.50)", [w]);
      }
    }

    await c.query(
      `INSERT INTO warranty_claims(customer_id, unit_id, brand, model, serial, purchased_on, complaint, cause, correction, parts, labor_hours, amount, status, created_by)
       VALUES ($1,$2,'Toro','TimeCutter 50 in','PRAC-TC-0001',$3,'Deck belt squeals','Belt frayed','Replaced deck belt','PRAC-117-1234 Deck belt x1',1,137.99,'draft',$4)`,
      [ids[0], uid[0], units[0][4], staff.tech]);
  });  await seedOrders().catch(() => {});
}

module.exports = { seed, PRACTICE_STAFF };
