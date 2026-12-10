/* v81: turn the namespace list "管理" button into a three-dot menu, matching
   the node management menus. Keeps the existing actions (detail / YAML /
   delete) but hides them behind a compact trigger. */
(() => {
  let lastRun = 0;

  const closeAll = except => {
    document.querySelectorAll('.ns-row-menu.open').forEach(menu => {
      if (menu === except) return;
      menu.classList.remove('open');
      menu.querySelector('.ns-row-trigger')?.setAttribute('aria-expanded', 'false');
    });
  };

  const decorate = () => {
    const now = Date.now();
    if (now - lastRun < 120) return;
    lastRun = now;

    document.querySelectorAll('.row-actions').forEach(row => {
      if (row.querySelector(':scope > .ns-row-menu') || row.dataset.nsMenuReady) return;
      const manage = [...row.querySelectorAll(':scope > button')]
        .find(b => (b.getAttribute('onclick') || '').includes('namespaceDetail'));
      if (!manage) return;

      const match = (manage.getAttribute('onclick') || '').match(/namespaceDetail\('([^']*)'\)/);
      if (!match) return;
      const name = match[1];
      const yamlBtn = [...row.querySelectorAll(':scope > button')]
        .find(b => (b.getAttribute('onclick') || '').includes('yaml('));
      const delBtn = [...row.querySelectorAll(':scope > button')]
        .find(b => b.classList.contains('danger') && (b.getAttribute('onclick') || '').includes('deleteNamespace'));

      const menu = document.createElement('div');
      menu.className = 'ns-row-menu';
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'ns-row-trigger';
      trigger.setAttribute('aria-haspopup', 'menu');
      trigger.setAttribute('aria-expanded', 'false');
      trigger.title = `管理命名空间 ${name}`;
      trigger.innerHTML = '⋮';
      const popover = document.createElement('div');
      popover.className = 'ns-row-popover';
      popover.setAttribute('role', 'menu');
      const item = (label, cls, onclick) => `<button type="button" role="menuitem"${cls ? ` class="${cls}"` : ''} onclick="${onclick}">${label}</button>`;
      popover.innerHTML = [
        item('查看详情', '', `namespaceDetail('${name}')`),
        item('查看 YAML', '', yamlBtn ? yamlBtn.getAttribute('onclick') : `yaml('namespace','default','${name}')`),
        delBtn ? item('删除命名空间', 'danger', delBtn.getAttribute('onclick')) : ''
      ].join('');
      menu.append(trigger, popover);

      row.insertBefore(menu, manage);
      manage.remove();
      if (yamlBtn) yamlBtn.remove();
      if (delBtn) delBtn.remove();
      row.dataset.nsMenuReady = 'true';

      trigger.onclick = event => {
        event.stopPropagation();
        const open = menu.classList.contains('open');
        closeAll(open ? null : menu);
        menu.classList.toggle('open', !open);
        trigger.setAttribute('aria-expanded', String(!open));
      };
      popover.addEventListener('click', event => {
        if (event.target.closest('button')) closeAll(null);
      });
    });
  };

  document.addEventListener('click', event => {
    if (!event.target.closest?.('.ns-row-menu')) closeAll(null);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeAll(null);
  });
  // Guard against re-entrancy: decorate() itself mutates the DOM (inserting
  // the menu, removing the old buttons). Without this flag those mutations
  // re-trigger the observer and can spin the main thread.
  let busy = false;
  const safeDecorate = () => {
    if (busy) return;
    busy = true;
    try { decorate(); } finally { busy = false; }
  };
  const observer = new MutationObserver(() => safeDecorate());
  observer.observe(document.body, { childList: true, subtree: true });
  safeDecorate();
  requestAnimationFrame(safeDecorate);
})();
