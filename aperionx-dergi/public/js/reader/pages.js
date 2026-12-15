import { renderPage } from '../pdf.js';

/** PDF sayfalarını gerektikçe görsele çevirir, uzaktaki sayfaları bellekten atar. */
export function createPageStore(doc, root) {
  const cache = new Map();
  let queue = [];
  let busy = false;
  let dead = false;

  const sheets = (index) => root.querySelectorAll(`.page[data-number="${index + 1}"]`);

  function paint(index) {
    const hit = cache.get(index);
    for (const el of sheets(index)) {
      const img = el.querySelector('img');
      if (hit && img.getAttribute('src') !== hit.url) img.src = hit.url;
      if (!hit) img.removeAttribute('src');
      el.classList.toggle('ready', Boolean(hit));
    }
  }

  async function work() {
    if (busy || dead) return;
    const job = queue.shift();
    if (!job) return;
    busy = true;
    try {
      const old = cache.get(job.index);
      if (!old || old.width < job.width * 0.9) {
        const url = URL.createObjectURL(await renderPage(doc, job.index + 1, job.width));
        const probe = new Image();
        probe.src = url;
        await probe.decode().catch(() => {});
        if (dead) return URL.revokeObjectURL(url);
        cache.set(job.index, { url, width: job.width });
        paint(job.index);
        if (old) setTimeout(() => URL.revokeObjectURL(old.url), 1000);
      } else {
        paint(job.index);
      }
    } catch (error) {
      if (!dead) console.error(`Sayfa ${job.index + 1} çizilemedi`, error);
    } finally {
      busy = false;
    }
    work();
  }

  return {
    /** visible: ekrandaki sayfalar; near: önceden hazırlanacak komşular. */
    want(visible, near, width) {
      const count = doc.numPages;
      const valid = (i) => i >= 0 && i < count;
      queue = [...visible, ...near].filter(valid).map((index) => ({ index, width }));
      const keep = new Set(queue.map((j) => j.index));
      for (const [index, hit] of cache) {
        if (!keep.has(index) && Math.abs(index - visible[0]) > 6) {
          cache.delete(index);
          paint(index);
          URL.revokeObjectURL(hit.url);
        }
      }
      work();
    },
    destroy() {
      dead = true;
      queue = [];
      for (const hit of cache.values()) URL.revokeObjectURL(hit.url);
      cache.clear();
    },
  };
}
