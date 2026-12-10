/* v81: keep the audit filter panel open after applying filters.
   audit-persistence-v60.js applyFilter() calls removeAttribute('open') on the
   <details>, so the panel collapses every time "应用筛选" is clicked. Restore
   the open state only for a short window after that action, so users can still
   collapse the panel manually by clicking the summary. */
(() => {
  let reopenUntil = 0;
  let timer = 0;

  const restoreOpen = () => {
    if (Date.now() > reopenUntil) return;
    document.querySelectorAll('.audit-filter-popover').forEach(details => {
      details.setAttribute('open', '');
    });
  };

  document.addEventListener('click', event => {
    if (!event.target.closest?.('[data-audit-filter-apply]')) return;
    // The app's bubble-phase handler removes "open"; re-assert afterwards.
    reopenUntil = Date.now() + 1500;
    queueMicrotask(restoreOpen);
    clearTimeout(timer);
    timer = setTimeout(restoreOpen, 0);
    timer = setTimeout(restoreOpen, 60);
    timer = setTimeout(restoreOpen, 300);
  }, true);

  // Async list loads may re-render the <details>; re-assert within the window.
  const observer = new MutationObserver(() => {
    if (Date.now() <= reopenUntil) restoreOpen();
  });
  observer.observe(document.body, { childList: true, subtree: true });
})();
