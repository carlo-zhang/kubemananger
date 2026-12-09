/* Workload "显示列" popover: keep it closable and readable in light theme. */
(() => {
  const CLOSE_BTN = 'workload-column-close-v78';
  const POPUP = 'workload-column-popover';
  const DETAILS = 'workload-column-settings';

  function decorate() {
    document.querySelectorAll(`.${POPUP}`).forEach(popover => {
      const head = popover.querySelector('.workload-column-popover-head');
      if (!head) return;

      // Turn the decorative panel glyph into a real close button.
      const glyph = head.querySelector(':scope > i');
      let close = head.querySelector(`.${CLOSE_BTN}`);
      if (!close) {
        close = document.createElement('button');
        close.type = 'button';
        close.className = CLOSE_BTN;
        close.setAttribute('aria-label', '关闭显示列面板');
        close.title = '关闭';
        close.innerHTML = '&times;';
        if (glyph) head.insertBefore(close, glyph); else head.append(close);
      }

      const details = popover.closest(`.${DETAILS}`);
      close.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (details) details.open = false;
      };
    });
  }

  function closeAll() {
    document.querySelectorAll(`.${DETAILS}[open]`).forEach(details => {
      details.open = false;
    });
  }

  // Click outside the popover closes it.
  document.addEventListener('pointerdown', event => {
    if (event.target.closest?.(`.${DETAILS}`)) return;
    closeAll();
  }, true);

  // Escape closes it.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeAll();
  }, true);

  // Re-decorate after framework re-renders the toolbar.
  let frame = 0;
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      decorate();
    });
  }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  decorate();
})();
