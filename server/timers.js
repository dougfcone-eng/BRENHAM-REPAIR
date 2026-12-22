'use strict';
// Labor timer for technicians. Runs on the server, so it keeps going when the iPad locks
// or someone else signs in. Stop adds the hours to the repair as a labor line.
const express = require('express');
const db = require('./db');
const auth = require('./auth');

const tenth = h => Math.max(0.1, Math.ceil(Number(h) * 10 - 1e-9) / 10); // round up to the next 6 minutes

module.exports = function timerRoutes({ Bad, wrap, str, log }) {
  const r = express.Router();
  const tech = auth.requireRole('tech');
  const COLS = `t.*, s.name AS staff_name, w.number, w.unit_text, w.status AS wo_status, c.name AS customer_name,
    CASE WHEN w.tag_prefix = '' THEN w.tag::text ELSE w.tag_prefix || '-' || w.tag::text END AS tag_label,
    extract(epoch FROM (COALESCE(t.stopped_at, now()) - t.started_at)) AS seconds`;
  const FROM = 'FROM labor_timers t JOIN staff s ON s.id = t.staff_id JOIN work_orders w ON w.id = t.wo_id JOIN customers c ON c.id = w.customer_id';

  // A timer left running stops at closing time that day, Central: 5:00 PM, or noon on Saturday.
  // One started after closing stops at midnight that night.
  async function sweep() {
    const due = await db.all(`SELECT t.*, extract(epoch FROM (x.cutoff - t.started_at)) / 3600 AS cut_hours, x.why FROM labor_timers t,
      LATERAL (SELECT (t.started_at AT TIME ZONE 'America/Chicago')::date AS d) d,
      LATERAL (SELECT ((d.d + CASE WHEN extract(isodow FROM d.d) = 6 THEN time '12:00' ELSE time '17:00' END) AT TIME ZONE 'America/Chicago') AS at) cl,
      LATERAL (SELECT CASE WHEN cl.at > t.started_at THEN cl.at ELSE ((d.d + 1)::timestamp AT TIME ZONE 'America/Chicago') END AS cutoff,
                      CASE WHEN cl.at <= t.started_at THEN 'midnight' WHEN extract(isodow FROM d.d) = 6 THEN 'noon Saturday' ELSE '5:00 PM' END AS why) x
      WHERE t.stopped_at IS NULL AND x.cutoff <= now()`);
    for (const t of due) await db.tx(c => stop(c, t, t.staff_id, Number(t.cut_hours), '', false, t.why));
    return due.length;
  }
  setInterval(() => sweep().catch(e => console.error('timer sweep', e.message)), 60 * 1000).unref();

  async function stop(c, t, staffId, hours, note, discard, auto) {
    const h = discard ? 0 : tenth(hours ?? (Date.now() - new Date(t.started_at)) / 3600000);
    let lineId = null;
    if (!discard) {
      const name = (await c.query('SELECT name FROM staff WHERE id=$1', [t.staff_id])).rows[0]?.name || 'Tech';
      // Add to this tech's earlier timer line on the repair, if it is still there and not marked warranty
      const prev = (await c.query(`SELECT l.id FROM labor_timers x JOIN wo_lines l ON l.id = x.line_id
        WHERE x.wo_id=$1 AND x.staff_id=$2 AND NOT l.warranty ORDER BY x.id DESC LIMIT 1`, [t.wo_id, t.staff_id])).rows[0];
      if (prev && !note) {
        await c.query('UPDATE wo_lines SET qty = qty + $2 WHERE id=$1', [prev.id, h]);
        lineId = prev.id;
      } else {
        const rate = Number((await c.query("SELECT value FROM settings WHERE key='shop_labor_rate'")).rows[0]?.value ?? 110);
        lineId = (await c.query(`INSERT INTO wo_lines(wo_id, kind, part_no, description, qty, price, warranty) VALUES ($1,'labor','',$2,$3,$4,false) RETURNING id`,
          [t.wo_id, `Shop labor (${name})${note ? ': ' + note : ''}`.slice(0, 300), h, rate])).rows[0].id;
      }
      await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'note',$3)", [t.wo_id, staffId, `Labor timer: ${h} hour${h === 1 ? '' : 's'} added${note ? ' (' + note + ')' : ''}${auto ? `. It was still running at ${auto === 'midnight' ? 'midnight' : 'closing time (' + auto + ')'}, so it stopped on its own` : ''}`]);
      await c.query('UPDATE work_orders SET updated_at=now() WHERE id=$1', [t.wo_id]);
    }
    await c.query(`UPDATE labor_timers SET stopped_at=${auto ? "started_at + make_interval(secs => $5::float8 * 3600)" : 'now()'}, hours=$2, line_id=$3, note=$4 WHERE id=$1`,
      auto ? [t.id, h, lineId, note, hours] : [t.id, h, lineId, note]);
    return h;
  }

  // My running timer (shown on every screen)
  r.get('/timers/mine', tech, wrap(async (req, res) => {
    await sweep();
    res.json(await db.one(`SELECT ${COLS} ${FROM} WHERE t.staff_id=$1 AND t.stopped_at IS NULL ORDER BY t.id DESC LIMIT 1`, [req.staff.id]) || null);
  }));
  // Timers on one repair: who is on it now, and the time already logged
  r.get('/work-orders/:id/timers', tech, wrap(async (req, res) => {
    await sweep();
    res.json(await db.all(`SELECT ${COLS} ${FROM} WHERE t.wo_id=$1 ORDER BY t.id DESC LIMIT 50`, [Number(req.params.id)]));
  }));

  r.post('/work-orders/:id/timer', tech, wrap(async (req, res) => {
    const id = Number(req.params.id);
    await sweep();
    const w = await db.one('SELECT id, status, tech_id FROM work_orders WHERE id=$1', [id]);
    if (!w) throw new Bad('Repair not found.', 404);
    if (['picked_up', 'cancelled'].includes(w.status)) throw new Bad('This repair is closed.');
    const out = await db.tx(async c => {
      // One timer at a time: starting here stops the one running on another job (its time is kept)
      const cur = (await c.query('SELECT * FROM labor_timers WHERE staff_id=$1 AND stopped_at IS NULL', [req.staff.id])).rows;
      let moved = null;
      for (const t of cur) {
        if (t.wo_id === id) return { already: true };
        moved = await stop(c, t, req.staff.id, null, '', false);
      }
      await c.query('INSERT INTO labor_timers(wo_id, staff_id) VALUES ($1,$2)', [id, req.staff.id]);
      if (!w.tech_id) await c.query('UPDATE work_orders SET tech_id=$2, updated_at=now() WHERE id=$1', [id, req.staff.id]);
      if (w.status === 'checked_in') {
        await c.query("UPDATE work_orders SET status='diagnosing', updated_at=now() WHERE id=$1", [id]);
        await c.query("INSERT INTO wo_events(wo_id, staff_id, kind, text) VALUES ($1,$2,'status','Diagnosing')", [id, req.staff.id]);
      }
      return { stopped_other_hours: moved };
    });
    res.json(out);
  }));

  r.post('/timers/:id/stop', tech, wrap(async (req, res) => {
    const b = req.body || {};
    const t = await db.one('SELECT * FROM labor_timers WHERE id=$1 AND stopped_at IS NULL', [Number(req.params.id)]);
    if (!t) throw new Bad('That timer is already stopped.');
    if (t.staff_id !== req.staff.id && !['manager', 'owner'].includes(req.staff.role)) throw new Bad('Only the tech who started it, or a manager, can stop this timer.', 403);
    await sweep();
    const mgr = ['manager', 'owner'].includes(req.staff.role);
    const ran = (Date.now() - new Date(t.started_at)) / 3600000;
    let hours = null;
    if (b.hours !== undefined && b.hours !== '' && Math.abs(Number(b.hours) - Math.max(0.1, Math.ceil(ran * 10 - 1e-9) / 10)) > 1e-9) {
      if (!mgr) throw new Bad('Only a manager can change the hours.', 403);
      hours = Number(b.hours);
      if (!(hours > 0 && hours <= 24)) throw new Bad('Hours must be between 0.1 and 24.');
    }
    if (b.discard && !mgr && ran > 5 / 60) throw new Bad('Only a manager can throw away a timer that ran more than 5 minutes.', 403);
    const h = await db.tx(c => stop(c, t, req.staff.id, hours, str(b.note, 200), !!b.discard));
    if (hours !== null) await log(req.staff.id, 'timer_hours_changed', `repair ${t.wo_id}: timer ran ${Math.round(ran * 100) / 100} h, set to ${hours} h`);
    if (b.discard) await log(req.staff.id, 'timer_discarded', `repair ${t.wo_id}: ran ${Math.round(ran * 100) / 100} h`);
    res.json({ hours: h });
  }));

  return r;
};
