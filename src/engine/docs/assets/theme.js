/* Runs before the first paint: marks that scripts work, and applies a theme the reader chose. */
(function () {
  var root = document.documentElement;
  root.classList.add('js');
  try {
    var theme = localStorage.getItem('docs-theme');
    if (theme === 'light' || theme === 'dark') root.setAttribute('data-theme', theme);
  } catch (e) {
    /* storage is blocked: follow the system */
  }
})();
