/* v84: keep the audit filter <details> open so the flattened toolbar stays
   visible at all times. applyFilter() in audit-persistence-v60.js removes the
   "open" attribute on every apply, so re-add it. A busy guard prevents the
   MutationObserver from reacting to its own writes (freeze-safe). */
(() => {
  let busy = false;

  const keepOpen = () => {
    if (busy) return;
    const targets = document.querySelectorAll('.audit-filter-popover:not([open])');
    if (!targets.length) return;
    busy = true;
    targets.forEach(d => d.setAttribute('open', ''));
    queueMicrotask(() => { busy = false; });
  };

  keepOpen();
  document.addEventListener('click', () => queueMicrotask(keepOpen), true);
  const observer = new MutationObserver(keepOpen);
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['open']
  });
})();
