import { api } from '../api.js';
import { h, toast, openDialog, formatSize } from '../ui.js';

const MAX_COVER = 8 * 1024 * 1024;

/** Kapağı ve sayfa sayısını tarayıcıda PDF'ten çıkarır. */
async function inspect(file) {
  const { loadPdf, renderPage } = await import('../pdf.js');
  const task = loadPdf({ data: new Uint8Array(await file.arrayBuffer()) });
  try {
    const doc = await task.promise;
    return { pages: doc.numPages, cover: await renderPage(doc, 1, 900, 0.88) };
  } finally {
    await task.destroy();
  }
}

export function magazineForm(magazine, onSaved) {
  let pdf = null;
  let autoCover = null;
  let customCover = null;
  let previewUrl = null;
  let busy = false;
  let analysis = 0;

  const preview = h('div', { class: 'preview' }, magazine ? h('img', { src: magazine.cover, alt: 'Mevcut kapak' }) : 'Kapak');
  const info = h('p', { class: 'info', role: 'status' }, magazine
    ? `Mevcut PDF: ${magazine.pageCount} sayfa, ${formatSize(magazine.pdfSize)}`
    : 'PDF’i buraya sürükleyin ya da seçin. Sayfa sayısı ve kapak otomatik hazırlanır.');
  const error = h('p', { class: 'error', role: 'alert', hidden: true });
  const bar = h('progress', { class: 'upload-progress', max: 1, value: 0, hidden: true, 'aria-label': 'Yükleme ilerlemesi' });
  const save = h('button', { class: 'btn' }, magazine ? 'Değişiklikleri kaydet' : 'Dergiyi yükle');

  const say = (message) => { error.textContent = message || ''; error.hidden = !message; };
  function show(blob) {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = URL.createObjectURL(blob);
    preview.replaceChildren(h('img', { src: previewUrl, alt: 'Kapak önizlemesi' }));
  }

  async function takePdf(file) {
    if (!file) return;
    say('');
    if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return say('Yalnızca PDF dosyası yükleyebilirsiniz.');
    const mine = ++analysis;
    pdf = autoCover = null;
    save.disabled = true;
    info.textContent = 'PDF inceleniyor…';
    try {
      const result = await inspect(file);
      if (mine !== analysis) return;
      pdf = file;
      autoCover = result.cover;
      if (!customCover) show(autoCover);
      info.textContent = `${file.name}: ${result.pages} sayfa, ${formatSize(file.size)}`;
    } catch (e) {
      if (mine !== analysis) return;
      console.error(e);
      info.textContent = 'PDF seçilmedi.';
      say(e.name === 'PasswordException' ? 'Parola korumalı PDF yüklenemez.' : 'PDF okunamadı. Dosya bozuk olabilir.');
    }
    save.disabled = false;
  }

  const picker = (accept, onPick) => h('input', { type: 'file', accept, hidden: true, onChange: (e) => onPick(e.target.files[0]) });
  const pdfInput = picker('application/pdf,.pdf', takePdf);
  pdfInput.name = 'pdfPick';
  const coverInput = picker('image/jpeg,image/png,image/webp', (file) => {
    if (!file) return;
    if (file.size > MAX_COVER) return say('Kapak görseli 8 MB sınırını aşıyor.');
    customCover = file;
    show(file);
  });
  coverInput.name = 'coverPick';

  const drop = h('div', { class: 'drop' }, preview,
    h('div', { class: 'picks' },
      h('button', { type: 'button', class: 'btn ghost small', onClick: () => pdfInput.click() }, magazine ? 'PDF’i değiştir' : 'PDF seç'),
      h('button', { type: 'button', class: 'btn ghost small', onClick: () => coverInput.click() }, 'Farklı kapak seç'),
      info, pdfInput, coverInput));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); takePdf(e.dataTransfer.files[0]); });

  const input = (label, props) => h('label', null, label, h('input', props));
  const description = h('textarea', { name: 'description', rows: 3, maxlength: 1200 });
  description.value = magazine?.description || '';

  const form = h('form', { class: 'form', onSubmit: submit },
    drop,
    input('Başlık', { name: 'title', required: true, maxlength: 120, value: magazine?.title ?? 'AperionX Bilim Dergisi' }),
    h('div', { class: 'two' },
      input('Sayı', { name: 'issue', maxlength: 40, placeholder: 'Sayı 1', value: magazine?.issue ?? '' }),
      input('Yayın tarihi', { name: 'date', type: 'date', required: true, value: magazine?.date ?? new Date().toLocaleDateString('sv-SE') })),
    h('label', null, 'Kısa açıklama', description),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'publish', checked: magazine ? magazine.published : false }), 'Okurlara yayınla'),
    bar, error,
    h('div', { class: 'dialog-actions' },
      h('button', { type: 'button', class: 'btn ghost', onClick: () => !busy && dialog.close() }, 'Vazgeç'), save));

  async function submit(event) {
    event.preventDefault();
    say('');
    if (!magazine && !pdf) return say('Önce bir PDF seçin.');
    const data = new FormData();
    for (const name of ['title', 'issue', 'date', 'description']) data.set(name, form.elements[name].value);
    data.set('published', String(form.elements.publish.checked));
    if (pdf) data.set('pdf', pdf);
    const cover = customCover || autoCover;
    if (cover) data.set('cover', cover, customCover?.name || 'kapak.jpg');
    busy = true;
    save.disabled = true;
    bar.hidden = false;
    try {
      await api.upload(magazine ? 'PATCH' : 'POST', magazine ? `/admin/magazines/${magazine.id}` : '/admin/magazines', data,
        (ratio) => { bar.value = ratio; save.textContent = ratio < 1 ? `Yükleniyor %${Math.round(ratio * 100)}` : 'İşleniyor…'; });
      dialog.close();
      toast(magazine ? 'Değişiklikler kaydedildi.' : 'Dergi yüklendi.');
      onSaved();
    } catch (e) {
      say(e.message);
      save.textContent = magazine ? 'Değişiklikleri kaydet' : 'Dergiyi yükle';
      save.disabled = false;
      bar.hidden = true;
    }
    busy = false;
  }

  const dialog = openDialog([h('h2', null, magazine ? 'Dergiyi düzenle' : 'Yeni dergi'), form], { locked: () => busy });
  dialog.addEventListener('close', () => previewUrl && URL.revokeObjectURL(previewUrl));
}
