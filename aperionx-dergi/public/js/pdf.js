import * as pdfjs from '../vendor/pdfjs/legacy/build/pdf.min.mjs';

const BASE = window.__BASE__ || '';
pdfjs.GlobalWorkerOptions.workerSrc = `${BASE}/vendor/pdfjs/legacy/build/pdf.worker.min.mjs`;

export function loadPdf(source) {
  return pdfjs.getDocument({
    ...source,
    cMapUrl: `${BASE}/vendor/pdfjs/cmaps/`, cMapPacked: true,
    standardFontDataUrl: `${BASE}/vendor/pdfjs/standard_fonts/`,
    wasmUrl: `${BASE}/vendor/pdfjs/wasm/`, iccUrl: `${BASE}/vendor/pdfjs/iccs/`,
    isEvalSupported: false,
  });
}

/** Sayfayı istenen piksel genişliğinde bir görsel dosyasına (Blob) çevirir. */
export async function renderPage(doc, number, width, quality = 0.9) {
  const page = await doc.getPage(number);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport, background: '#fff' }).promise;
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  canvas.width = canvas.height = 0;
  if (!blob) throw new Error('Sayfa çizilemedi.');
  return blob;
}
