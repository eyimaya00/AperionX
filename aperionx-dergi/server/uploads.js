import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { DIRS, MAX_PDF_MB } from './config.js';
import { fail } from './http.js';

export const receive = multer({
  dest: DIRS.tmp,
  limits: { fileSize: MAX_PDF_MB * 1024 * 1024, files: 2, fields: 12 },
}).fields([{ name: 'pdf', maxCount: 1 }, { name: 'cover', maxCount: 1 }]);

async function head(file, length) {
  const handle = await fsp.open(file, 'r');
  try {
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, 0);
    return buffer;
  } finally {
    await handle.close();
  }
}

/** PDF'i doğrular; sayfa sayısını ve ilk sayfanın ölçüsünü sunucuda okur. */
export async function storePdf(upload) {
  if ((await head(upload.path, 5)).toString() !== '%PDF-') fail(400, 'Dosya geçerli bir PDF değil.');
  const data = new Uint8Array(await fsp.readFile(upload.path));
  const task = getDocument({ data, isEvalSupported: false, verbosity: 0 });
  let info;
  try {
    const doc = await task.promise;
    const viewport = (await doc.getPage(1)).getViewport({ scale: 1 });
    info = { pageCount: doc.numPages, width: viewport.width, height: viewport.height };
  } catch (error) {
    fail(400, error?.name === 'PasswordException'
      ? 'Parola korumalı PDF yüklenemez.'
      : 'PDF okunamadı. Dosya bozuk olabilir.');
  } finally {
    await task.destroy();
  }
  const file = `${randomUUID()}.pdf`;
  await fsp.rename(upload.path, path.join(DIRS.pdf, file));
  return { file, size: upload.size, ...info };
}

export async function storeCover(upload) {
  if (upload.size > 8 * 1024 * 1024) fail(400, 'Kapak görseli 8 MB sınırını aşıyor.');
  const bytes = await head(upload.path, 12);
  let ext = null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) ext = 'jpg';
  else if (bytes.subarray(1, 4).toString() === 'PNG') ext = 'png';
  else if (bytes.subarray(8, 12).toString() === 'WEBP') ext = 'webp';
  if (!ext) fail(400, 'Kapak JPG, PNG veya WebP olmalı.');
  const file = `${randomUUID()}.${ext}`;
  await fsp.rename(upload.path, path.join(DIRS.cover, file));
  return file;
}

export function remove(dir, file) {
  if (file) fs.rmSync(path.join(dir, path.basename(file)), { force: true });
}

export function cleanupTmp(req) {
  for (const list of Object.values(req.files || {})) {
    for (const f of list) fs.rmSync(f.path, { force: true });
  }
}
