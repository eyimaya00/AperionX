import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import multer from 'multer';
import { ROOT, MAX_PDF_MB, BASE_PATH } from './config.js';
import { authRouter, loadUser } from './auth.js';
import { magazineRouter, fileRouter } from './magazines.js';
import { HttpError } from './http.js';

const modules = (p) => path.join(ROOT, 'node_modules', p);
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' blob: data:", "font-src 'self' data:", "connect-src 'self' blob:",
  "worker-src 'self' blob:", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
].join('; ');

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    next();
  });

  const router = express.Router();
  const indexHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('<html ', `<html data-base="${BASE_PATH}" `)
    .replace(/(href|src)="\/(?!\/)/g, `$1="${BASE_PATH}/`);
  const sendIndex = (_req, res) => res.type('html').send(indexHtml);

  const once = { maxAge: '1d' };
  for (const dir of ['legacy/build', 'cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    router.use(`/vendor/pdfjs/${dir}`, express.static(modules(`pdfjs-dist/${dir}`), once));
  }
  router.use('/vendor/page-flip', express.static(modules('page-flip/dist/js'), once));
  router.use('/vendor/fonts', express.static(modules('@fontsource-variable/schibsted-grotesk/files'), once));
  router.use(express.static(path.join(ROOT, 'public'), { index: false }));

  router.use(loadUser);
  router.use('/api', express.json({ limit: '32kb' }), (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Başka sitelerden gelen form gönderimlerini (CSRF) engeller.
    if (!['GET', 'HEAD'].includes(req.method) && req.get('X-Requested-With') !== 'aperionx') {
      return res.status(403).json({ error: 'İstek reddedildi.' });
    }
    req.body ??= {};
    next();
  });
  router.use('/api', authRouter, magazineRouter);
  router.use('/api', (_req, res) => res.status(404).json({ error: 'Bulunamadı.' }));
  router.use('/files', fileRouter);

  router.get(['/', '/kesfet', '/oku/:slug', '/dergi/:slug', '/yonetim'], sendIndex);
  router.use((_req, res) => res.status(404).type('html').send(indexHtml));

  app.use(BASE_PATH || '/', router);
  if (BASE_PATH) {
    app.get(BASE_PATH, (req, res) => res.redirect(301, `${BASE_PATH}/`));
  }

  app.use((error, _req, res, _next) => {
    if (error instanceof multer.MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE'
        ? `Dosya ${MAX_PDF_MB} MB sınırını aşıyor.` : 'Yükleme isteği geçersiz.';
      return res.status(413).json({ error: message });
    }
    const status = error instanceof HttpError ? error.status : error.status || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: error instanceof HttpError ? error.message : 'Beklenmeyen bir hata oluştu.' });
  });
  return app;
}
