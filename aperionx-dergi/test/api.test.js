import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aperionx-test-'));
process.env.DATA_DIR = dir;
process.env.SETUP_CODE = 'kod';

let server;
let base;
let cookie = '';

/** İçinde tek boş sayfa olan en küçük geçerli PDF. */
function tinyPdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>',
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => { const at = body.length; body += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = body.length;
  body += `xref\n0 4\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  return `${body}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWpMIQAAAABJRU5ErkJggg==', 'base64');

const call = (url, { method = 'GET', body, auth = true, csrf = true, headers = {} } = {}) => fetch(base + url, {
  method,
  headers: {
    ...(csrf ? { 'X-Requested-With': 'aperionx' } : {}),
    ...(auth && cookie ? { Cookie: cookie } : {}),
    ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
    ...headers,
  },
  body: body && !(body instanceof FormData) ? JSON.stringify(body) : body,
});

function upload(pdf, extra = {}) {
  const data = new FormData();
  for (const [k, v] of Object.entries({ title: 'Şahane Ölçüm', issue: 'Sayı 1', date: '2026-12-01', ...extra })) data.set(k, v);
  data.set('pdf', new Blob([pdf]), '../../kotu.pdf');
  data.set('cover', new Blob([PNG]), 'kapak.png');
  return call('/api/admin/magazines', { method: 'POST', body: data });
}

before(async () => {
  const { createApp } = await import('../server/app.js');
  const { BASE_PATH } = await import('../server/config.js');
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}${BASE_PATH}`;
});
after(() => {
  server.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows SQLite lock */ }
});

test('yönetim uçları giriş ister', async () => {
  for (const url of ['/api/admin/magazines', '/api/users']) assert.equal((await call(url)).status, 401);
  assert.equal((await upload(tinyPdf())).status, 401);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'tmp')), []);
});

test('kurulum yalnızca doğru kodla ve bir kez yapılır', async () => {
  const body = { code: 'yanlis', name: 'A', email: 'a@b.co', password: 'uzun-parola-1' };
  assert.equal((await call('/api/setup', { method: 'POST', body })).status, 403);
  const ok = await call('/api/setup', { method: 'POST', body: { ...body, code: 'kod' } });
  assert.equal(ok.status, 201);
  const set = ok.headers.get('set-cookie');
  assert.match(set, /HttpOnly/);
  assert.match(set, /SameSite=Strict/);
  cookie = set.split(';')[0];
  assert.equal((await call('/api/setup', { method: 'POST', body: { ...body, code: 'kod' } })).status, 403);
});

test('CSRF başlığı olmayan değişiklik isteği reddedilir', async () => {
  assert.equal((await call('/api/logout', { method: 'POST', body: {}, csrf: false })).status, 403);
});

test('PDF olmayan ve bozuk dosyalar reddedilir, artık dosya kalmaz', async () => {
  assert.equal((await upload('merhaba')).status, 400);
  assert.equal((await upload('%PDF-1.4 bozuk')).status, 400);
  for (const sub of ['pdf', 'covers', 'tmp']) assert.deepEqual(fs.readdirSync(path.join(dir, sub)), [], sub);
});

test('taslak gizli kalır, yayınlanınca görünür, kaldırılınca yine gizlenir', async () => {
  const created = await (await upload(tinyPdf())).json();
  assert.equal(created.pageCount, 1);
  assert.equal(created.slug, 'sahane-olcum-sayi-1');
  assert.equal((await call(created.pdf, { auth: false })).status, 404);
  assert.equal((await call(`/api/magazines/${created.slug}`, { auth: false })).status, 404);

  const publish = (value) => {
    const data = new FormData();
    data.set('published', value);
    return call(`/api/admin/magazines/${created.id}`, { method: 'PATCH', body: data });
  };
  assert.equal((await publish('true')).status, 200);
  assert.equal((await (await call('/api/magazines', { auth: false })).json()).length, 1);
  const pdfPath = created.pdf.replace(process.env.BASE_PATH || '', '');
  const part = await call(pdfPath, { auth: false, headers: { Range: 'bytes=0-4' } });
  assert.equal(part.status, 206);
  assert.equal(await part.text(), '%PDF-');

  await publish('false');
  assert.equal((await call(pdfPath, { auth: false })).status, 404);

  assert.equal((await call(`/api/admin/magazines/${created.id}`, { method: 'DELETE' })).status, 200);
  for (const sub of ['pdf', 'covers']) assert.deepEqual(fs.readdirSync(path.join(dir, sub)), [], sub);
});

test('veritabanı ve sunucu dosyaları dışarıya sunulmaz', async () => {
  for (const url of ['/aperionx.db', '/data/aperionx.db', '/..%2fserver%2fauth.js', '/vendor/pdfjs/wasm/..%2f..%2fpackage.json']) {
    const text = await (await call(url)).text();
    assert.doesNotMatch(text, /SQLite format|scryptAsync|"pdfjs-dist"/, url);
  }
});

test('art arda hatalı giriş sınırlandırılır', async () => {
  let status;
  for (let i = 0; i < 12; i++) {
    status = (await call('/api/login', { method: 'POST', auth: false, body: { email: 'a@b.co', password: 'hatali' } })).status;
  }
  assert.equal(status, 429);
});
