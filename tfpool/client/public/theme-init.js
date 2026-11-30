// Thème appliqué avant le premier rendu (évite le flash). Fichier externe : la CSP interdit les scripts inline.
try {
  var t = localStorage.getItem('tfpool.theme');
  if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
} catch (e) {}
