'use strict';
const crypto = require('crypto');
const db = require('./db');

const COOKIE = 'br_session';
const SESSION_HOURS = 12;
const MAX_FAILS = 5;
const LOCK_MINUTES = 5;

function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pin), salt, 32);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}

function checkPin(pin, stored) {
  const [alg, saltHex, keyHex] = String(stored).split('$');
  if (alg !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = crypto.scryptSync(String(pin), Buffer.from(saltHex, 'hex'), 32);
  const want = Buffer.from(keyHex, 'hex');
  return want.length === key.length && crypto.timingSafeEqual(key, want);
}

const validPin = pin => /^[0-9]{4,6}$/.test(String(pin || ''));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieHeader(value, maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

async function startSession(res, staffId, device) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.q(
    `INSERT INTO sessions(token_hash, staff_id, device, expires_at)
     VALUES ($1, $2, $3, now() + interval '${SESSION_HOURS} hours')`,
    [sha(token), staffId, String(device || '').slice(0, 200)]
  );
  res.setHeader('Set-Cookie', cookieHeader(token, SESSION_HOURS * 3600));
}

async function endSession(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) await db.q('DELETE FROM sessions WHERE token_hash = $1', [sha(token)]);
  res.setHeader('Set-Cookie', cookieHeader('', 0));
}

// Attaches req.staff when the request carries a valid session cookie.
async function loadSession(req, _res, next) {
  try {
    const token = parseCookies(req.headers.cookie)[COOKIE];
    if (token) {
      req.staff = await db.one(
        `SELECT s.id, s.name, s.role, s.color FROM sessions x JOIN staff s ON s.id = x.staff_id
         WHERE x.token_hash = $1 AND x.expires_at > now() AND s.active`,
        [sha(token)]
      );
    }
    next();
  } catch (e) {
    next(e);
  }
}

const ROLE_RANK = { tech: 1, counter: 2, manager: 3, owner: 4 };

// requireRole('counter') lets counter, manager and owner through.
function requireRole(min = 'tech') {
  return (req, res, next) => {
    if (!req.staff) return res.status(401).json({ error: 'Please sign in.' });
    if (ROLE_RANK[req.staff.role] < ROLE_RANK[min]) {
      return res.status(403).json({ error: 'Only a manager or the owner can do that.' });
    }
    next();
  };
}

// Simple per-address limit on PIN attempts (on top of the per-person lock).
const attempts = new Map();
function tooManyFromAddress(ip) {
  const now = Date.now();
  const list = (attempts.get(ip) || []).filter(t => now - t < 10 * 60 * 1000);
  attempts.set(ip, list);
  return list.length >= 30;
}
function noteFailure(ip) {
  const list = attempts.get(ip) || [];
  list.push(Date.now());
  attempts.set(ip, list);
}

async function login(req, res) {
  const { staff_id, pin } = req.body || {};
  const ip = req.ip;
  if (tooManyFromAddress(ip)) return res.status(429).json({ error: 'Too many tries. Wait 10 minutes.' });
  const s = await db.one('SELECT * FROM staff WHERE id = $1 AND active', [Number(staff_id) || 0]);
  if (!s) return res.status(400).json({ error: 'Pick your name.' });
  if (s.locked_until && new Date(s.locked_until) > new Date()) {
    return res.status(423).json({ error: `Locked after ${MAX_FAILS} wrong PINs. Try again in a few minutes, or ask a manager.` });
  }
  // Practice copy only: no PIN needed (fake data). The real system always checks the PIN.
  const noPin = require('./db').SANDBOX;
  if (!noPin && (!validPin(pin) || !checkPin(pin, s.pin_hash))) {
    noteFailure(ip);
    const fails = s.failed_pins + 1;
    const lock = fails >= MAX_FAILS;
    await db.q(
      `UPDATE staff SET failed_pins = $2, locked_until = CASE WHEN $3 THEN now() + interval '${LOCK_MINUTES} minutes' ELSE locked_until END WHERE id = $1`,
      [s.id, lock ? 0 : fails, lock]
    );
    await db.q('INSERT INTO audit_log(staff_id, action, detail) VALUES ($1, $2, $3)', [s.id, 'login_failed', ip]);
    return res.status(401).json({ error: lock ? `Wrong PIN. Locked for ${LOCK_MINUTES} minutes.` : 'Wrong PIN. Try again.' });
  }
  await db.q('UPDATE staff SET failed_pins = 0, locked_until = NULL WHERE id = $1', [s.id]);
  await db.q("DELETE FROM sessions WHERE expires_at < now()");
  await startSession(res, s.id, req.headers['user-agent']);
  await db.q('INSERT INTO audit_log(staff_id, action, detail) VALUES ($1, $2, $3)', [s.id, 'login', ip]);
  res.json({ id: s.id, name: s.name, role: s.role, color: s.color });
}

module.exports = { hashPin, checkPin, validPin, loadSession, requireRole, login, endSession, startSession, ROLE_RANK };
