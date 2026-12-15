import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
export const DIRS = {
  pdf: path.join(DATA_DIR, 'pdf'),
  cover: path.join(DATA_DIR, 'covers'),
  tmp: path.join(DATA_DIR, 'tmp'),
};
export const PORT = Number(process.env.PORT || 3000);
const rawBase = (process.env.BASE_PATH || '').trim().replace(/\/+$/, '');
export const BASE_PATH = rawBase ? (rawBase.startsWith('/') ? rawBase : `/${rawBase}`) : '';
export const MAX_PDF_MB = Number(process.env.MAX_PDF_MB || 150);

for (const dir of Object.values(DIRS)) fs.mkdirSync(dir, { recursive: true });
