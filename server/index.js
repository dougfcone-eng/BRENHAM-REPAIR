'use strict';
const path = require('path');
const express = require('express');
const db = require('./db');
const auth = require('./auth');
const api = require('./api');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // Render puts a proxy in front

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src 'self' https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-src 'self' blob:; " +
    "object-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

app.get('/healthz', async (_req, res) => {
  try { await db.q('SELECT 1'); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
});

if (db.SANDBOX) {
  app.get('/manifest.webmanifest', (_req, res) => {
    const m = JSON.parse(require('fs').readFileSync(path.join(__dirname, '..', 'public', 'manifest.webmanifest'), 'utf8'));
    m.name = 'Brenham Repair PRACTICE'; m.short_name = 'BR Practice'; m.theme_color = '#c2570a';
    res.type('application/manifest+json').send(JSON.stringify(m));
  });
}

app.use('/api/import', express.json({ limit: '30mb' }));
app.use(express.json({ limit: '8mb' }));

// Changes must come from this app's own pages (blocks forged requests from other sites)
app.use('/api', (req, res, next) => {
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'brenham') {
    return res.status(403).json({ error: 'Blocked.' });
  }
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', auth.loadSession, api);

// The page names each script with this release's version, so phones and
// iPads always load the newest screens after an update.
const VERSION = (process.env.RENDER_GIT_COMMIT || String(Date.now())).slice(0, 12);
const indexHtml = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8')
  .replace(/\?v=[0-9a-z]+/g, '?v=' + VERSION);
const sendIndex = (_req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(indexHtml); };
app.get(['/', '/index.html'], sendIndex);
// The app asks this now and then: a different answer means a new update is out
app.get('/version', (_req, res) => { res.setHeader('Cache-Control', 'no-store'); res.json({ version: VERSION }); });

app.use(express.static(path.join(__dirname, '..', 'public'), {
  index: false,
  setHeaders(res, file) {
    if (/\.(html|webmanifest)$|sw\.js$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
  }
}));
app.get('*', sendIndex);

const port = Number(process.env.PORT) || 3000;

if (require.main === module) {
  db.migrate()
    .then(() => (db.SANDBOX ? require('./practice-seed').seed() : null))
    .then(() => app.listen(port, () => console.log(`Brenham Repair running on port ${port}`)))
    .catch(e => { console.error('Could not start:', e); process.exit(1); });
}

module.exports = app;
