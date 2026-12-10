/* v80: keep the login screen on the fixed light composition and remove the
   retired top-right theme switch injected by workload-column-v78.js.

   The theme itself is still switchable from the in-app header (#themeToggle),
   so we only neutralise the login-specific toggle here. */
(() => {
  const removeToggle = () => {
    document.querySelectorAll('.login-theme-toggle-v78').forEach(node => node.remove());
  };
  removeToggle();
  const observer = new MutationObserver(() => removeToggle());
  observer.observe(document.body, { childList: true, subtree: true });
  // The v78 observer may re-inject on the next tick; sweep once more after it.
  requestAnimationFrame(removeToggle);
  setTimeout(removeToggle, 60);
})();
