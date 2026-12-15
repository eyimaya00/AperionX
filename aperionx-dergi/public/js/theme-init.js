(() => {
  window.__BASE__ = document.documentElement.dataset.base || '';
  let saved = null;
  try { saved = localStorage.getItem('ax-theme'); } catch { /* depolama kapalı olabilir */ }
  const dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
})();
