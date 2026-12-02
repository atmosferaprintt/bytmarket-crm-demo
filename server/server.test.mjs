import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { get as httpGet } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { createApp } from './http.mjs';
import { DatabaseSync } from 'node:sqlite';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { businessNow, businessToday } from './time.mjs';
const execFile = promisify(execFileCallback);

async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), 'bytmarket-server-'));
  const config = { database: join(dir, 'data.sqlite'), login: 'test-owner', password: randomUUID() };
  let app = await createApp(config);
  let base = await app.listen(0);
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const client = async () => {
    const res = await fetch(base + '/api/login', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify({ login: config.login, password: config.password }) });
    assert.equal(res.status, 200);
    const login = await res.json();
    const cookie = res.headers.get('set-cookie').split(';')[0];
    assert.match(res.headers.get('set-cookie'), /HttpOnly/);
    const call = async (path, data, headers = {}) => {
      const response = await fetch(base + path, { method: data === undefined ? 'GET' : 'POST', headers: { Cookie: cookie, Origin: base, 'Content-Type': 'application/json', 'X-CSRF-Token': login.csrfToken, ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
      return { status: response.status, body: await response.json() };
    };
    const state = async () => (await call('/api/state')).body;
    const op = async (type, payload, extra = {}) => call('/api/operations', { type, payload, requestId: randomUUID(), expectedRevision: (await state()).revision, ...extra });
    const raw = (path, headers = {}) => new Promise((resolve, reject) => {
      httpGet(base + path, { headers: { Cookie: cookie, ...headers } }, response => {
        const chunks = [];
        response.on('data', chunk => chunks.push(chunk));
        response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, bytes: Buffer.concat(chunks) }));
        response.on('error', reject);
      }).on('error', reject);
    });
    return { call, state, op, cookie, login, raw };
  };
  return { client, unauth: (path, data) => fetch(base + path, { method: data ? 'POST' : 'GET', headers: { Origin: base, 'Content-Type': 'application/json' }, ...(data ? { body: JSON.stringify(data) } : {}) }), async restart() { await app.close(); app = await createApp({ database: config.database }); base = await app.listen(0); }, config };
}

async function catalog(c) {
  const pr = await c.op('product.create', { name: 'Товар', brandId: 'unbranded', categoryId: 'uncategorized', retailPrice: 100, wholesalePrice: 100, packs: [{ key: 'pcs' }] });
  assert.equal(pr.status, 200);
  const productId = pr.body.id;
  const cl = await c.op('client.create', { name: 'Покупатель', kind: 'person', segment: 'retail', priceType: 'retail' });
  assert.equal(cl.status, 200);
  const clientId = cl.body.id;
  assert.equal((await c.op('stock.initial', { location: 'warehouse', lines: [{ productId, qty: 1 }] })).status, 200);
  return { productId, clientId };
}

test('real sessions, CSRF and actor authority; clean initial state; disabled external services', async t => {
  const h = await harness(t);
  assert.equal((await h.unauth('/api/state')).status, 401);
  const c = await h.client();
  const state = await c.state();
  assert.equal(state.db.products.length, 0);
  assert.equal(state.db.payments.length, 0);
  assert.equal(state.db.employees[0].id, c.login.ownerId);
  assert.equal((await c.call('/api/operations', { type: 'shift.open', payload: {}, requestId: randomUUID(), expectedRevision: 0 }, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await c.call('/api/operations', {}, { Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await c.op('chat.send', {})).status, 422);
  assert.equal((await c.op('toString', {})).status, 400);
  const product = await c.op('product.create', { name: 'Товар', brandId: 'unbranded', categoryId: 'uncategorized', retailPrice: 100 }, { actorId: 'attacker', legacyReplay: true });
  assert.equal(product.status, 200);
  assert.equal(product.body.db.audit.at(-1).actorId, c.login.ownerId);
  assert.equal((await c.call('/api/logout', {})).status, 200);
  assert.equal((await c.call('/api/state')).status, 401);
});

test('two independent clients contend for the last unit; payment preserved, no oversell; verified shipment retry and restart', async t => {
  const h = await harness(t), a = await h.client(), b = await h.client();
  const { productId, clientId } = await catalog(a);
  const make = async c => {
    const result = await c.op('order.create', { clientId, fulfillment: 'pickup', lines: [{ productId, packQty: 1 }] });
    assert.equal(result.status, 200); return result.body.id;
  };
  const first = await make(a), second = await make(b);
  const rev = (await a.state()).revision;
  const payload = id => ({ clientId, amount: 100, method: 'cash', allocations: [{ orderId: id, amount: 100 }] });
  const results = await Promise.all([a.op('payment.client', payload(first), { expectedRevision: rev }), b.op('payment.client', payload(second), { expectedRevision: rev })]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const winner = results[0].status === 200 ? first : second;
  const loser = winner === first ? second : first;
  const retry = await b.op('payment.client', payload(loser));
  assert.equal(retry.status, 200);
  assert.match(retry.body.info, /резерв не создан/);
  const current = await a.state();
  assert.equal(current.db.stock.find(s => s.productId === productId).reserved, 1);
  assert.equal(current.db.payments.length, 2);
  assert.equal((await a.op('order.ship', { orderId: winner })).status, 422);
  const barcode = current.db.products[0].packs[0].barcode;
  assert.equal((await a.op('order.pickScan', { orderId: winner, barcode, scanId: randomUUID() })).status, 200);
  assert.equal((await a.op('order.pick', { orderId: winner, stage: 'picked' })).status, 200);
  const requestId = randomUUID(), expectedRevision = (await a.state()).revision;
  const ship = await a.op('order.ship', { orderId: winner }, { requestId, expectedRevision });
  assert.equal(ship.status, 200);
  assert.equal(ship.body.db.stock.find(s => s.productId === productId).onHand, 0);
  const repeat = await b.op('order.ship', { orderId: winner }, { requestId, expectedRevision });
  assert.deepEqual(repeat, ship);
  const changed = await a.op('order.ship', { orderId: loser }, { requestId, expectedRevision });
  assert.equal(changed.status, 409);
  await h.restart();
  // Sessions, committed state and request deduplication all survive a server restart.
  assert.equal((await a.state()).revision, ship.body.revision);
  const afterRestart = await a.op('order.ship', { orderId: winner }, { requestId, expectedRevision });
  assert.deepEqual(afterRestart, ship);
  const movements = (await b.state()).db.movements.filter(m => m.kind === 'ship');
  assert.equal(movements.length, 1);
});

test('failed reducers roll back every mutation, even when validation occurs after in-memory changes', async t => {
  const h = await harness(t), c = await h.client();
  const initial = await c.state();
  const failed = await c.op('product.create', { name: 'Bad', retailPrice: 100, brandId: 'unbranded', categoryId: 'uncategorized', packs: [{ key: 'pcs', barcode: 'invalid' }] });
  assert.equal(failed.status, 422);
  assert.deepEqual(await c.state(), initial);
});

test('production refuses HTTP origin and weak bootstrap password', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'bytmarket-prod-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await assert.rejects(createApp({ production: true, origin: 'http://example.test', database: join(dir, 'a.sqlite') }), /HTTPS/);
  await assert.rejects(createApp({ production: true, origin: 'https://example.test', database: join(dir, 'b.sqlite'), login: 'owner', password: 'short' }), /16 characters/);
});

test('business date crosses midnight in Astrakhan, not UTC', () => {
  assert.equal(businessNow(new Date('2026-12-01T19:59:00Z')), '2026-12-01T23:59');
  assert.equal(businessNow(new Date('2026-12-01T20:00:00Z')), '2026-12-02T00:00');
  assert.equal(businessToday(new Date('2026-12-31T20:00:00Z')), '2027-01-01');
});

test('owner can create wholesale clients; server denies employee role mutations', async t => {
  const h = await harness(t), c = await h.client();
  const response = await c.op('client.create', { name: 'Оптовый покупатель', kind: 'ip', segment: 'shop' });
  assert.equal(response.status, 200);
  assert.equal(response.body.db.clients[0].ownerId, c.login.ownerId);
  for (const type of ['employee.create', 'employee.update']) assert.equal((await c.op(type, { name: 'Новый Сотрудник', roles: ['manager'], employeeId: c.login.ownerId, patch: { roles: ['manager'] } })).status, 422);
  assert.equal((await c.state()).db.employees.length, 1);
});

test('request receipts stay compact; retry returns original result with current shared state', async t => {
  const h = await harness(t), c = await h.client();
  const requestId = randomUUID(), expectedRevision = 0;
  const payload = { name: 'Первый покупатель', kind: 'person', segment: 'retail' };
  const first = await c.op('client.create', payload, { requestId, expectedRevision });
  assert.equal(first.status, 200);
  const newer = await c.op('client.create', { name: 'Второй покупатель', kind: 'person', segment: 'retail' });
  const retry = await c.op('client.create', payload, { requestId, expectedRevision });
  assert.deepEqual(retry.body.result, first.body.result);
  assert.equal(retry.body.operationRevision, first.body.revision);
  assert.equal(retry.body.revision, newer.body.revision);
  assert.equal(retry.body.db.clients.length, 2);
  const sql = new DatabaseSync(h.config.database, { readOnly: true });
  try {
    const stored = sql.prepare('SELECT response FROM requests WHERE request_id=?').get(requestId).response;
    assert.ok(stored.length < 1000);
    assert.equal(JSON.parse(stored).db, undefined);
    assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ['result', 'revision']);
  } finally { sql.close(); }
});

test('online backup restores an independently writable database with session, history and idempotency', async t => {
  const h = await harness(t), c = await h.client();
  await catalog(c);
  const before = await c.state();
  const backupPath = h.config.database + '.backup';
  await execFile(process.execPath, [fileURLToPath(new URL('./backup.mjs', import.meta.url))], { env: { ...process.env, CRM_DATABASE: h.config.database, CRM_BACKUP_DESTINATION: backupPath } });
  const restoredPath = h.config.database + '.restored';
  await copyFile(backupPath, restoredPath);
  const restored = await createApp({ database: restoredPath });
  const origin = await restored.listen(0);
  try {
    const response = await fetch(origin + '/api/state', { headers: { Cookie: c.cookie } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), before);
    const write = await fetch(origin + '/api/operations', { method: 'POST', headers: { Cookie: c.cookie, Origin: origin, 'Content-Type': 'application/json', 'X-CSRF-Token': c.login.csrfToken }, body: JSON.stringify({ type: 'client.create', payload: { name: 'После восстановления', kind: 'person', segment: 'retail' }, requestId: randomUUID(), expectedRevision: before.revision }) });
    assert.equal(write.status, 200);
    assert.equal((await write.json()).revision, before.revision + 1);
    assert.deepEqual(await c.state(), before); // writing the restored copy leaves the original untouched
  } finally { await restored.close(); }
});

test('stock income retry before and after restart never duplicates stock or documents', async t => {
  const h = await harness(t), c = await h.client();
  const { productId } = await catalog(c);
  const before = await c.state();
  const requestId = randomUUID(), expectedRevision = before.revision;
  const payload = { location: 'warehouse', lines: [{ productId, qty: 7 }], comment: 'Приход по накладной поставщика' };
  const first = await c.op('stock.income', payload, { requestId, expectedRevision });
  assert.equal(first.status, 200);
  for (let i = 0; i < 2; i++) {
    if (i === 1) await h.restart();
    const retry = await c.op('stock.income', payload, { requestId, expectedRevision });
    assert.equal(retry.status, 200);
    assert.deepEqual(retry.body.result, first.body.result);
    assert.equal(retry.body.db.stock.find(s => s.productId === productId).onHand, 8);
    assert.equal(retry.body.db.stockDocs.filter(d => d.kind === 'income').length, 1);
    assert.equal(retry.body.db.movements.filter(m => m.kind === 'income').length, 1);
  }
});

test('large JSON negotiates gzip with accurate wire length; small polling and auth remain uncompressed', async t => {
  const h = await harness(t), c = await h.client();
  await catalog(c);
  const plain = await c.raw('/api/state');
  assert.equal(plain.status, 200);
  assert.ok(plain.bytes.length >= 1024);
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.equal(Number(plain.headers['content-length']), plain.bytes.length);
  assert.equal(plain.headers.vary, 'Accept-Encoding');
  const zipped = await c.raw('/api/state', { 'Accept-Encoding': 'br, gzip;q=0.8' });
  assert.equal(zipped.headers['content-encoding'], 'gzip');
  assert.equal(Number(zipped.headers['content-length']), zipped.bytes.length);
  assert.equal(zipped.headers.vary, 'Accept-Encoding');
  assert.ok(zipped.bytes.length < plain.bytes.length);
  assert.deepEqual(JSON.parse(gunzipSync(zipped.bytes).toString('utf8')), JSON.parse(plain.bytes.toString('utf8')));
  const declined = await c.raw('/api/state', { 'Accept-Encoding': 'gzip;q=0, *;q=1' });
  assert.equal(declined.headers['content-encoding'], undefined);
  assert.deepEqual(declined.bytes, plain.bytes);
  for (const path of ['/api/revision', '/api/session']) {
    const small = await c.raw(path, { 'Accept-Encoding': 'gzip' });
    assert.equal(small.headers['content-encoding'], undefined);
    assert.equal(Number(small.headers['content-length']), small.bytes.length);
    assert.doesNotThrow(() => JSON.parse(small.bytes.toString('utf8')));
  }
});

test('account change verifies password, rotates sessions, preserves data and survives restart', async t => {
  const h = await harness(t), a = await h.client(), b = await h.client();
  const before = await a.state();
  const data = { login: 'новый-владелец', currentPassword: h.config.password, newPassword: 'Readable-Three-Words-2026' };
  assert.equal((await a.call('/api/account', data, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await a.call('/api/account', { ...data, currentPassword: 'wrong' })).status, 400);
  assert.equal((await a.call('/api/account', { ...data, newPassword: '1111' })).status, 400);
  assert.equal((await a.call('/api/account', { ...data, login: 'has space' })).status, 400);
  assert.equal((await a.call('/api/account', data)).status, 200);
  assert.equal((await a.call('/api/state')).status, 401);
  assert.equal((await b.call('/api/state')).status, 401);
  assert.equal((await h.unauth('/api/login', { login: h.config.login, password: h.config.password })).status, 401);
  h.config.login = data.login; h.config.password = data.newPassword;
  const c = await h.client();
  assert.deepEqual(await c.state(), before);
  assert.equal((await c.call('/api/session')).body.login, data.login);
  // Login-only changes keep the same password.
  assert.equal((await c.call('/api/account', { login: 'owner-next', currentPassword: data.newPassword, newPassword: '' })).status, 200);
  h.config.login = 'owner-next';
  await h.restart();
  assert.deepEqual(await (await h.client()).state(), before);
});

test('concurrent account changes allow only one winner', async t => {
  const h = await harness(t), a = await h.client(), b = await h.client();
  const change = login => ({ login, currentPassword: h.config.password, newPassword: 'Another-Readable-Password-2026' });
  const results = await Promise.all([a.call('/api/account', change('first-owner')), b.call('/api/account', change('second-owner'))]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
});

test('invoice extraction requires session and CSRF and never changes business state', async t => {
  const h = await harness(t), c = await h.client();
  const before = await c.state();
  assert.equal((await h.unauth('/api/invoice-extract', { name: 'file.csv', base64: 'YQ==' })).status, 401);
  assert.equal((await c.call('/api/invoice-extract', { name: 'file.csv', base64: 'YQ==' }, { 'X-CSRF-Token': '' })).status, 403);
  assert.equal((await c.call('/api/invoice-extract', { name: 'file.exe', base64: 'YQ==' })).status, 415);
  assert.deepEqual(await c.state(), before);
});

test('invoice creates supplier and approved purchase atomically, receipt retry does not double stock', async t => {
  const h = await harness(t), c = await h.client();
  const result = await c.op('product.create', { name: 'Тест накладной', active: false, brandId: 'unbranded', categoryId: 'uncategorized', retailPrice: 0, wholesalePrice: 0, packs: [{ key: 'pcs' }] });
  assert.equal(result.status, 200);
  const productId = result.body.id;
  const before = await c.state();
  const invalid = await c.op('purchase.fromInvoice', {supplierName:'Поставщик', lines:[{productId,boxes:0,boxSize:1,price:12.5}]});
  assert.equal(invalid.status,422); assert.deepEqual(await c.state(),before);
  const requestId=randomUUID();
  const payload={supplierName:'Поставщик',lines:[{productId,boxes:2,boxSize:1,price:12.5}]};
  const first=await c.op('purchase.fromInvoice',payload,{requestId}); assert.equal(first.status,200);
  assert.equal((await c.op('purchase.fromInvoice',payload,{requestId})).body.id,first.body.id);
  const middle=await c.state(); assert.equal(middle.db.suppliers.length,1); assert.equal(middle.db.purchases.length,1);assert.equal(middle.db.purchases[0].state,'ordered');assert.deepEqual(middle.db.stock,before.db.stock);
  const receiptId=randomUUID(), receipt={purchaseId:first.body.id,lines:[{productId,received:2,defect:0}],final:true};
  assert.equal((await c.op('purchase.receive',receipt,{requestId:receiptId})).status,200);
  assert.equal((await c.op('purchase.receive',receipt,{requestId:receiptId})).status,200);
  assert.equal((await c.state()).db.stock.find(s=>s.productId===productId&&s.location==='warehouse').onHand,2);
});
