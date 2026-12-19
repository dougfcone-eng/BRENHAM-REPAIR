'use strict';
const db = require('./db');

db.migrate()
  .then(() => { console.log('Database is up to date.'); return db.pool.end(); })
  .catch(e => { console.error(e); process.exit(1); });
