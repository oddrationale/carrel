// Apply the theme before first paint (Settings → Appearance; default follows the system).
// A file rather than an inline script, because the server only allows scripts from its own files.
(function () {
  try {
    var t = localStorage.getItem('carrel.theme') || 'system';
    var dark =
      t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
  } catch {
    // No storage: keep the light theme.
  }
})();
