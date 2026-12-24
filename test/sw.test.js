'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const pub = f => fs.readFileSync(path.join(__dirname, '..', 'public', f), 'utf8');
const ORIGIN = 'https://shop.test';

// Runs public/sw.js with a pretend network and cache
async function startWorker() {
  const saved = new Map(), on = {}, net = { up: true, release: 'old' };
  const full = r => new URL(typeof r === 'string' ? r : r.url, ORIGIN).href;
  const load = async r => {
    if (!net.up) throw new TypeError('Failed to fetch');
    return new Response(`${net.release} ${new URL(full(r)).pathname}`);
  };
  const cache = {
    addAll: async list => { for (const u of list) saved.set(full(u), await load(u)); },
    put: async (r, res) => { saved.set(full(r), res); }
  };
  vm.runInNewContext(pub('sw.js'), {
    URL, Response, fetch: load, location: { origin: ORIGIN },
    caches: { open: async () => cache, match: async r => saved.get(full(r))?.clone(), keys: async () => [], delete: async () => true },
    self: { addEventListener: (n, f) => { on[n] = f; }, skipWaiting() {}, clients: { claim() {} } }
  });
  let installed;
  on.install({ waitUntil: p => { installed = p; } });
  await installed;
  const get = async (url, mode = 'no-cors') => {
    let answer;
    on.fetch({ request: { url: ORIGIN + url, method: 'GET', mode }, respondWith: p => { answer = p; } });
    const res = await answer;
    await new Promise(setImmediate); // let the copy finish saving
    return res;
  };
  return { net, get };
}

const pageFiles = [...pub('index.html').matchAll(/(?:src|href)="(\/[^"]+\?v=[^"]+)"/g)].map(m => m[1]);

test('offline: every script and style the page asks for comes from the saved copy', async () => {
  const { net, get } = await startWorker();
  net.up = false;
  assert.ok(pageFiles.length >= 7);
  for (const f of pageFiles) assert.equal(await (await get(f)).text(), 'old ' + f.split('?')[0]);
  assert.equal(await (await get('/', 'navigate')).text(), 'old /');
});

test('offline after an update: the newest files loaded are the ones used', async () => {
  const { net, get } = await startWorker();
  net.release = 'new';
  await get('/', 'navigate');
  for (const f of pageFiles) await get(f);
  net.up = false;
  assert.equal(await (await get('/', 'navigate')).text(), 'new /');
  for (const f of pageFiles) assert.equal(await (await get(f)).text(), 'new ' + f.split('?')[0]);
});

test('offline: a file that was never saved fails instead of getting the home page', async () => {
  const { net, get } = await startWorker();
  net.up = false;
  assert.equal((await get('/not-saved.js?v=1')).type, 'error');
});
