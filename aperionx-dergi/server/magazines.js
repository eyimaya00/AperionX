import path from 'node:path';
import { Router } from 'express';
import { db } from './db.js';
import { DIRS, BASE_PATH } from './config.js';
import { requireAdmin } from './auth.js';
import { fail, text } from './http.js';
import { receive, storePdf, storeCover, remove, cleanupTmp } from './uploads.js';

function slugify(value) {
  const map = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' };
  return value.toLocaleLowerCase('tr').replace(/[çğıöşü]/g, (c) => map[c])
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'dergi';
}
function uniqueSlug(title, issue) {
  const base = slugify(`${title} ${issue}`);
  let slug = base;
  for (let i = 2; db.prepare('SELECT 1 FROM magazines WHERE slug = ?').get(slug); i++) slug = `${base}-${i}`;
  return slug;
}

export function present(row) {
  const version = encodeURIComponent(row.updated_at.replace(/\D/g, ''));
  return {
    id: row.id, slug: row.slug, title: row.title, issue: row.issue, date: row.issue_date,
    description: row.description, pageCount: row.page_count,
    pageWidth: row.page_width, pageHeight: row.page_height,
    pdfSize: row.pdf_size, published: Boolean(row.published),
    cover: `${BASE_PATH}/files/${row.id}/cover?v=${version}-${row.cover_file.slice(0, 8)}`,
    pdf: `${BASE_PATH}/files/${row.id}/pdf?v=${row.pdf_file.slice(0, 8)}`,
  };
}

function fields(body, current = {}) {
  const has = (key) => body[key] !== undefined;
  const next = {
    title: has('title') ? text(body.title, 120) : current.title,
    issue: has('issue') ? text(body.issue, 40) : current.issue ?? '',
    issue_date: has('date') ? text(body.date, 10) : current.issue_date,
    description: has('description') ? text(body.description, 1200) : current.description ?? '',
    published: has('published') ? Number(['true', '1', true].includes(body.published)) : current.published ?? 0,
  };
  if (!next.title) fail(400, 'Başlık gerekli.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(next.issue_date || '')) fail(400, 'Geçerli bir yayın tarihi seçin.');
  return next;
}

const find = (id) => db.prepare('SELECT * FROM magazines WHERE id = ?').get(Number(id)) || fail(404, 'Dergi bulunamadı.');
const ORDER = 'ORDER BY issue_date DESC, id DESC';

export const magazineRouter = Router();

magazineRouter.get('/magazines', (_req, res) => {
  res.json(db.prepare(`SELECT * FROM magazines WHERE published = 1 ${ORDER}`).all().map(present));
});

magazineRouter.get('/magazines/:slug', (req, res) => {
  const row = db.prepare('SELECT * FROM magazines WHERE slug = ?').get(req.params.slug);
  if (!row || (!row.published && !req.user)) fail(404, 'Dergi bulunamadı.');
  res.json(present(row));
});

magazineRouter.get('/admin/magazines', requireAdmin, (_req, res) => {
  res.json(db.prepare(`SELECT * FROM magazines ${ORDER}`).all().map(present));
});

magazineRouter.post('/admin/magazines', requireAdmin, receive, async (req, res) => {
  let pdf; let cover;
  try {
    const values = fields(req.body);
    const pdfUpload = req.files?.pdf?.[0];
    const coverUpload = req.files?.cover?.[0];
    if (!pdfUpload) fail(400, 'PDF dosyası seçin.');
    if (!coverUpload) fail(400, 'Kapak görseli oluşturulamadı. Bir kapak seçin.');
    pdf = await storePdf(pdfUpload);
    cover = await storeCover(coverUpload);
    const { lastInsertRowid } = db.prepare(`INSERT INTO magazines
      (slug, title, issue, issue_date, description, published, page_count, page_width, page_height, pdf_file, pdf_size, cover_file)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(uniqueSlug(values.title, values.issue), values.title, values.issue, values.issue_date,
        values.description, values.published, pdf.pageCount, pdf.width, pdf.height, pdf.file, pdf.size, cover);
    res.status(201).json(present(find(lastInsertRowid)));
  } catch (error) {
    remove(DIRS.pdf, pdf?.file);
    remove(DIRS.cover, cover);
    throw error;
  } finally {
    cleanupTmp(req);
  }
});

magazineRouter.patch('/admin/magazines/:id', requireAdmin, receive, async (req, res) => {
  let pdf; let cover;
  try {
    const current = find(req.params.id);
    const values = fields(req.body, current);
    if (req.files?.pdf?.[0]) pdf = await storePdf(req.files.pdf[0]);
    if (req.files?.cover?.[0]) cover = await storeCover(req.files.cover[0]);
    db.prepare(`UPDATE magazines SET title = ?, issue = ?, issue_date = ?, description = ?, published = ?,
      page_count = ?, page_width = ?, page_height = ?, pdf_file = ?, pdf_size = ?, cover_file = ?,
      updated_at = strftime('%Y-%m-%d %H:%M:%f', 'now') WHERE id = ?`)
      .run(values.title, values.issue, values.issue_date, values.description, values.published,
        pdf?.pageCount ?? current.page_count, pdf?.width ?? current.page_width,
        pdf?.height ?? current.page_height, pdf?.file ?? current.pdf_file,
        pdf?.size ?? current.pdf_size, cover ?? current.cover_file, current.id);
    if (pdf) remove(DIRS.pdf, current.pdf_file);
    if (cover) remove(DIRS.cover, current.cover_file);
    res.json(present(find(current.id)));
  } catch (error) {
    remove(DIRS.pdf, pdf?.file);
    remove(DIRS.cover, cover);
    throw error;
  } finally {
    cleanupTmp(req);
  }
});

magazineRouter.delete('/admin/magazines/:id', requireAdmin, (req, res) => {
  const row = find(req.params.id);
  db.prepare('DELETE FROM magazines WHERE id = ?').run(row.id);
  remove(DIRS.pdf, row.pdf_file);
  remove(DIRS.cover, row.cover_file);
  res.json({ ok: true });
});

export const fileRouter = Router();

fileRouter.get('/:id/:kind', (req, res, next) => {
  const row = find(req.params.id);
  if (!row.published && !req.user) fail(404, 'Dergi bulunamadı.');
  const file = req.params.kind === 'pdf' ? path.join(DIRS.pdf, row.pdf_file)
    : req.params.kind === 'cover' ? path.join(DIRS.cover, row.cover_file) : null;
  if (!file) fail(404, 'Dosya bulunamadı.');
  // Her istekte yayın durumu yeniden denetlensin: yayından kaldırılan dosya önbellekten sunulmasın.
  res.set('Cache-Control', 'private, no-cache');
  res.sendFile(file, { cacheControl: false, dotfiles: 'allow' }, (error) => {
    if (error && !res.headersSent) next(error);
  });
});
