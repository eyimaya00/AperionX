import { Router } from 'express';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { db } from './db.js';
import { BASE_PATH } from './config.js';
import { fail, text } from './http.js';

const scryptAsync = promisify(scrypt);
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'ax_session';
const sha = (v) => createHash('sha256').update(v).digest('hex');

const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;

/** İlk yönetici hesabı yalnızca sunucu konsolundaki bu kodla açılabilir. */
export const setupCode = userCount() === 0
  ? (process.env.SETUP_CODE || randomBytes(4).toString('hex'))
  : null;

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, 64);
  return `${salt.toString('hex')}:${key.toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [salt, key] = stored.split(':');
  const candidate = await scryptAsync(password, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(candidate, Buffer.from(key, 'hex'));
}

function readToken(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)ax_session=([a-f0-9]{64})/);
  return match ? match[1] : null;
}

export function loadUser(req, _res, next) {
  const token = readToken(req);
  req.user = token
    ? db.prepare(`SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id
                  WHERE s.token_hash = ? AND s.expires_at > ?`).get(sha(token), Date.now()) || null
    : null;
  next();
}

export function requireAdmin(req, _res, next) {
  if (!req.user) fail(401, 'Bu işlem için giriş yapmalısınız.');
  next();
}

const cookieOpts = { httpOnly: true, sameSite: 'strict', path: BASE_PATH || '/' };

function startSession(req, res, userId) {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(sha(token), userId, Date.now() + SESSION_MS);
  res.cookie(COOKIE, token, { ...cookieOpts, secure: req.secure, maxAge: SESSION_MS });
}

const attempts = new Map();
function throttle(req) {
  const now = Date.now();
  const entry = attempts.get(req.ip);
  if (!entry || entry.reset < now) {
    attempts.set(req.ip, { count: 1, reset: now + 15 * 60 * 1000 });
  } else if (++entry.count > 10) {
    fail(429, 'Çok fazla deneme yapıldı. 15 dakika sonra tekrar deneyin.');
  }
}

async function createUser({ name, email, password }) {
  const clean = { name: text(name, 80), email: text(email, 160).toLowerCase() };
  if (!clean.name) fail(400, 'Ad soyad gerekli.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email)) fail(400, 'Geçerli bir e-posta girin.');
  if (String(password || '').length < 10) fail(400, 'Parola en az 10 karakter olmalı.');
  const hash = await hashPassword(String(password));
  if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(clean.email)) {
    fail(409, 'Bu e-posta zaten kayıtlı.');
  }
  return db.prepare('INSERT INTO users (name, email, password) VALUES (?, ?, ?)')
    .run(clean.name, clean.email, hash).lastInsertRowid;
}

export const authRouter = Router();

authRouter.get('/session', (req, res) => {
  res.json({ user: req.user, needsSetup: userCount() === 0 });
});

authRouter.post('/setup', async (req, res) => {
  throttle(req);
  if (userCount() > 0) fail(403, 'Kurulum zaten tamamlanmış.');
  if (req.body.code !== setupCode) fail(403, 'Kurulum kodu hatalı. Sunucu konsolundaki kodu girin.');
  startSession(req, res, await createUser(req.body));
  res.status(201).json({ ok: true });
});

authRouter.post('/login', async (req, res) => {
  throttle(req);
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(text(req.body.email, 160));
  const ok = user && await verifyPassword(String(req.body.password || ''), user.password);
  if (!ok) fail(401, 'E-posta veya parola hatalı.');
  attempts.delete(req.ip);
  startSession(req, res, user.id);
  res.json({ ok: true });
});

authRouter.post('/logout', (req, res) => {
  const token = readToken(req);
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.clearCookie(COOKIE, cookieOpts).json({ ok: true });
});

authRouter.get('/users', requireAdmin, (_req, res) => {
  res.json(db.prepare('SELECT id, name, email, created_at AS createdAt FROM users ORDER BY id').all());
});

authRouter.post('/users', requireAdmin, async (req, res) => {
  await createUser(req.body);
  res.status(201).json({ ok: true });
});

authRouter.delete('/users/:id', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) fail(400, 'Kendi hesabınızı silemezsiniz.');
  db.prepare('DELETE FROM users WHERE id = ?').run(id);
  res.json({ ok: true });
});

authRouter.post('/password', requireAdmin, async (req, res) => {
  const row = db.prepare('SELECT password FROM users WHERE id = ?').get(req.user.id);
  if (!await verifyPassword(String(req.body.current || ''), row.password)) fail(400, 'Mevcut parola hatalı.');
  if (String(req.body.next || '').length < 10) fail(400, 'Yeni parola en az 10 karakter olmalı.');
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(req.body.next), req.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.user.id);
  startSession(req, res, req.user.id);
  res.json({ ok: true });
});
