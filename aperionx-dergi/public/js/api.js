const BASE = window.__BASE__ || '';

async function request(path, { method = 'GET', body } = {}) {
  const headers = { 'X-Requested-With': 'aperionx' };
  if (body) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(`${BASE}/api${path}`, { method, headers, body: body && JSON.stringify(body) });
  } catch {
    throw new Error('Sunucuya ulaşılamadı. Bağlantınızı kontrol edin.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || 'İşlem tamamlanamadı.'), { status: response.status });
  return data;
}

export const api = {
  get: (path) => request(path),
  post: (path, body = {}) => request(path, { method: 'POST', body }),
  delete: (path) => request(path, { method: 'DELETE' }),
  /** Dosya gönderimi; fetch yükleme ilerlemesi vermediği için XHR kullanılır. */
  upload(method, path, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open(method, `${BASE}/api${path}`);
      xhr.setRequestHeader('X-Requested-With', 'aperionx');
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onerror = () => reject(new Error('Yükleme kesildi. Bağlantınızı kontrol edip tekrar deneyin.'));
      xhr.onload = () => {
        let data = {};
        try { data = JSON.parse(xhr.responseText); } catch { /* boş yanıt */ }
        if (xhr.status < 300) resolve(data);
        else reject(new Error(data.error || 'Yükleme başarısız oldu.'));
      };
      xhr.send(formData);
    });
  },
};
