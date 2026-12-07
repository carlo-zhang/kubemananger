/* Shell hierarchy and viewport-safe floating menus. */
(() => {
  const menuSelector = '.platform-row-menu,.platform-function-menu,.platform-toolbar-menu';

  function branding() {
    return window.kubemanagerBrandingSettings || {};
  }

  function ensureSidebarIdentity() {
    const header = document.querySelector('main > header');
    header?.querySelector('.header-platform-mark-v70')?.remove();
    const brand = document.querySelector('.sidebar > .brand');
    if (!brand) return;
    brand.classList.add('sidebar-platform-brand-v71');
    const settings = branding();
    const name = settings.platformName || brand.querySelector('b')?.textContent || 'kubemanager';
    const label = settings.githubLabel || name;
    const enabled = settings.showGithubLink !== false;
    const nameNode = brand.querySelector('b');
    if (nameNode) {
      nameNode.textContent = name;
      nameNode.hidden = settings.showBrandName === false;
    }
    const logo = brand.querySelector('.brand-mark');
    if (!logo) return;
    logo.hidden = settings.showBrandLogo === false;
    logo.classList.toggle('custom-platform-logo', Boolean(settings.logo));
    logo.style.backgroundImage = settings.logo ? `url(${JSON.stringify(settings.logo).slice(1, -1)})` : '';
    const badge = brand.querySelector('.brand-project-badge-v71');
    if (badge) {
      badge.hidden = !enabled;
      if (settings.githubIcon) badge.innerHTML = `<img src="${String(settings.githubIcon).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}" alt="">`;
    }
    brand.dataset.projectEnabled = String(enabled);
    brand.title = enabled ? `打开 ${label} 项目地址` : name;
    brand.setAttribute('aria-label', enabled ? `打开 ${label} 项目` : name);
    if (enabled) {
      brand.href = settings.githubURL || 'https://github.com/carlo-zhang/kubemananger';
      brand.target = '_blank';
      brand.rel = 'noopener noreferrer';
    } else {
      brand.removeAttribute('href');
      brand.removeAttribute('target');
      brand.removeAttribute('rel');
    }
  }

  function moveClusterContext() {
    const sidebar = document.querySelector('.sidebar');
    const context = document.querySelector('#clusterContext');
    const nav = sidebar?.querySelector(':scope > #nav');
    if (!sidebar || !context || !nav) return;
    let slot = sidebar.querySelector(':scope > .sidebar-cluster-slot-v70');
    if (!slot) {
      slot = document.createElement('div');
      slot.className = 'sidebar-cluster-slot-v70';
    }
    const brand = sidebar.querySelector(':scope > .brand');
    if (brand?.nextElementSibling !== slot) brand?.after(slot);
    if (context.parentElement !== slot) slot.append(context);
    context.querySelector(':scope > span')?.replaceChildren('当前集群');
  }

  function menuPanel(details) {
    return details.querySelector(':scope > .platform-row-menu-panel,:scope > div');
  }

  function positionMenu(details) {
    if (!details.open) return;
    const summary = details.querySelector(':scope > summary');
    const panel = menuPanel(details);
    if (!summary || !panel) return;
    const rect = summary.getBoundingClientRect();
    const width = Math.min(Math.max(panel.offsetWidth || 220, 190), window.innerWidth - 16);
    const height = Math.min(panel.scrollHeight || 180, Math.max(120, window.innerHeight - 24));
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const belowSpace = window.innerHeight - rect.bottom - 8;
    const top = belowSpace >= Math.min(height, 280)
      ? rect.bottom + 6
      : Math.max(8, rect.top - height - 6);
    panel.style.position = 'fixed';
    panel.style.left = `${left}px`;
    panel.style.right = 'auto';
    panel.style.top = `${top}px`;
    panel.style.width = `${width}px`;
    panel.style.maxHeight = `${Math.max(100, window.innerHeight - top - 8)}px`;
  }

  function bindMenu(details) {
    if (details.dataset.shellMenuV70 === 'ready') return;
    details.dataset.shellMenuV70 = 'ready';
    details.addEventListener('toggle', () => {
      if (details.open) requestAnimationFrame(() => positionMenu(details));
    });
  }

  function bindMenus(root = document) {
    if (root.matches?.(menuSelector)) bindMenu(root);
    root.querySelectorAll?.(menuSelector).forEach(bindMenu);
  }

  function applyShell() {
    ensureSidebarIdentity();
    moveClusterContext();
    bindMenus();
  }

  document.addEventListener('click', event => {
    document.querySelectorAll(`${menuSelector.split(',').map(value => `${value}[open]`).join(',')}`).forEach(details => {
      if (!details.contains(event.target)) details.open = false;
    });
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll(`${menuSelector.split(',').map(value => `${value}[open]`).join(',')}`).forEach(details => { details.open = false; });
  });
  document.addEventListener('scroll', () => {
    document.querySelectorAll(`${menuSelector.split(',').map(value => `${value}[open]`).join(',')}`).forEach(positionMenu);
  }, true);
  window.addEventListener('resize', () => {
    document.querySelectorAll(`${menuSelector.split(',').map(value => `${value}[open]`).join(',')}`).forEach(positionMenu);
  }, {passive:true});
  document.addEventListener('kubemanager:brandingchange', applyShell);

  new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(node => {
      if (!(node instanceof HTMLElement)) return;
      bindMenus(node);
      if (node.matches?.('.sidebar-project,.platform-session,.sidebar-platform-brand-v71') || node.querySelector?.('.sidebar-project,.platform-session,.sidebar-platform-brand-v71')) applyShell();
    }));
  }).observe(document.body, {childList:true, subtree:true});

  applyShell();
})();
