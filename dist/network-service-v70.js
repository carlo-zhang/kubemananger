/* Network resource list pagination, column controls and consistent detail actions. */
(() => {
  const pageSizes = [10, 20, 50, 100];
  const listState = new Map();
  const hiddenStorage = 'kubemanager.networkHiddenColumns.v70';
  let hiddenColumns = {};
  try { hiddenColumns = JSON.parse(localStorage.getItem(hiddenStorage) || '{}') || {}; } catch (_) { hiddenColumns = {}; }

  const currentKind = () => {
    const saved = localStorage.getItem('kubemanager.networkKind');
    if (['service','ingress','ingressclass','gateway','gatewayclass','httproute'].includes(saved)) return saved;
    const headings = [...document.querySelectorAll('#networkHead th')].map(item => item.textContent.trim()).join('|');
    if (/ParentRefs|Hostnames/.test(headings)) return 'httproute';
    if (/Listeners|GatewayClass/.test(headings)) return 'gateway';
    if (/IngressClass|Host \/ Path/.test(headings)) return 'ingress';
    if (/Controller/.test(headings)) return /Gateway/.test(document.querySelector('#moduleView')?.textContent || '') ? 'gatewayclass' : 'ingressclass';
    return 'service';
  };
  const stateKey = () => `${typeof currentClusterId === 'string' ? currentClusterId : 'in-cluster'}:${currentKind()}`;
  const stateFor = () => {
    const key = stateKey();
    if (!listState.has(key)) {
      const saved = Number(localStorage.getItem(`kubemanager.networkPageSize.${key}`));
      listState.set(key, {page:1, size:pageSizes.includes(saved) ? saved : 10});
    }
    return listState.get(key);
  };
  const headerText = header => [...header.childNodes]
    .filter(node => !(node.nodeType === 1 && node.classList?.contains('column-resize-handle')))
    .map(node => node.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
  const visibleRows = body => [...body.rows].filter(row => !row.querySelector('.empty-state'));

  function saveHidden() {
    try { localStorage.setItem(hiddenStorage, JSON.stringify(hiddenColumns)); } catch (_) {}
  }

  function applyColumns(table, settings) {
    const headers = [...table.tHead?.rows?.[0]?.cells || []];
    const hidden = new Set(hiddenColumns[stateKey()] || []);
    headers.forEach((header, index) => {
      const label = headerText(header);
      const locked = index === 0 || /操作/.test(label);
      const hide = !locked && hidden.has(label);
      header.hidden = hide;
      [...table.tBodies].forEach(body => [...body.rows].forEach(row => { if (row.cells[index]) row.cells[index].hidden = hide; }));
    });
    if (settings) {
      settings.innerHTML = headers.map((header,index) => {
        const label = headerText(header), locked = index === 0 || /操作/.test(label);
        return `<label><input type="checkbox" data-network-column="${e(label)}" ${hidden.has(label)?'':'checked'} ${locked?'disabled':''}><span>${e(label)}</span></label>`;
      }).join('');
      settings.querySelectorAll('[data-network-column]').forEach(input => input.onchange = () => {
        const next = new Set(hiddenColumns[stateKey()] || []);
        if (input.checked) next.delete(input.dataset.networkColumn); else next.add(input.dataset.networkColumn);
        hiddenColumns[stateKey()] = [...next];
        saveHidden();
        applyColumns(table, settings);
        window.kubemanagerReflowTables?.();
      });
    }
  }

  function ensureTools(panel, table) {
    let tools = panel.querySelector(':scope > .network-list-tools-v70');
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'network-list-tools-v70';
      tools.innerHTML = `<span class="network-result-count-v70">0 个资源</span><details class="network-column-settings-v70"><summary title="设置显示列" aria-label="设置显示列">⚙</summary><div></div></details>`;
      panel.querySelector('.table-wrap')?.before(tools);
      const details = tools.querySelector('details');
      document.addEventListener('click', event => { if (details.open && !details.contains(event.target)) details.open = false; }, {capture:true});
    }
    applyColumns(table, tools.querySelector('.network-column-settings-v70>div'));
    return tools;
  }

  function renderPagination(panel, rows, tools) {
    const state = stateFor();
    const pages = Math.max(1, Math.ceil(rows.length / state.size));
    state.page = Math.max(1, Math.min(state.page, pages));
    const start = (state.page - 1) * state.size;
    rows.forEach((row,index) => { row.hidden = index < start || index >= start + state.size; });
    tools.querySelector('.network-result-count-v70').textContent = `${rows.length} 个资源`;
    let pagination = panel.querySelector(':scope > .network-pagination-v70');
    if (!pagination) {
      pagination = document.createElement('div');
      pagination.className = 'network-pagination-v70 resource-pager-v65';
      panel.append(pagination);
    }
    pagination.innerHTML = `<span>共 ${rows.length} 项</span><label>每页<select aria-label="每页资源数">${pageSizes.map(size=>`<option value="${size}" ${size===state.size?'selected':''}>${size}</option>`).join('')}</select></label><button class="action-btn" type="button" data-page="prev" ${state.page<=1?'disabled':''}>上一页</button><b>${state.page} / ${pages}</b><button class="action-btn" type="button" data-page="next" ${state.page>=pages?'disabled':''}>下一页</button>`;
    pagination.querySelector('[data-page="prev"]').onclick = () => { state.page -= 1; enhanceNetworkList(); };
    pagination.querySelector('[data-page="next"]').onclick = () => { state.page += 1; enhanceNetworkList(); };
    pagination.querySelector('select').onchange = event => {
      state.size = Number(event.target.value) || 10;
      state.page = 1;
      localStorage.setItem(`kubemanager.networkPageSize.${stateKey()}`, String(state.size));
      enhanceNetworkList();
    };
  }

  function compactMenus(root) {
    window.enhancePlatformRowMenus?.(root);
    root.querySelectorAll('.platform-row-menu>summary').forEach(summary => {
      summary.textContent = '•••';
      summary.title = '管理';
      summary.setAttribute('aria-label', '管理资源');
      summary.classList.add('network-menu-trigger-v70');
    });
    root.querySelectorAll('.platform-row-menu-panel button.danger').forEach(button => {
      if (/删除/.test(button.textContent)) button.remove();
    });
  }

  function enhanceNetworkList() {
    if (typeof view !== 'undefined' && view !== 'services') return;
    const body = document.querySelector('#networkRows');
    const table = body?.closest('table');
    const panel = table?.closest('article.panel');
    if (!body || !table || !panel) return;
    const tools = ensureTools(panel, table);
    const rows = visibleRows(body);
    renderPagination(panel, rows, tools);
    compactMenus(body);
    requestAnimationFrame(() => window.kubemanagerReflowTables?.());
  }

  let activeCellTooltip = null;
  function cellTooltip() {
    let tooltip = document.querySelector('#networkCellTooltipV71');
    if (!tooltip) {
      tooltip = document.createElement('div');
      tooltip.id = 'networkCellTooltipV71';
      tooltip.className = 'network-cell-tooltip-v71';
      tooltip.hidden = true;
      tooltip.setAttribute('role', 'tooltip');
      document.body.append(tooltip);
    }
    return tooltip;
  }
  function showCellTooltip(target) {
    if (!target?.isConnected || !target.closest('#networkRows') || !target.dataset.networkFull) return;
    if (activeCellTooltip === target) return;
    activeCellTooltip = target;
    const tooltip = cellTooltip();
    tooltip.textContent = target.dataset.networkFull;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect();
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - tooltip.offsetWidth - 8));
    const below = rect.bottom + 8;
    const top = below + tooltip.offsetHeight <= window.innerHeight - 8 ? below : Math.max(8, rect.top - tooltip.offsetHeight - 8);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }
  function hideCellTooltip() {
    activeCellTooltip = null;
    const tooltip = document.querySelector('#networkCellTooltipV71');
    if (tooltip) tooltip.hidden = true;
  }
  document.addEventListener('pointerover', event => showCellTooltip(event.target.closest?.('[data-network-full]')), true);
  document.addEventListener('pointerout', event => {
    if (activeCellTooltip && !activeCellTooltip.contains(event.relatedTarget)) hideCellTooltip();
  }, true);
  document.addEventListener('focusin', event => showCellTooltip(event.target.closest?.('[data-network-full]')), true);
  document.addEventListener('focusout', event => {
    if (activeCellTooltip && !activeCellTooltip.contains(event.relatedTarget)) hideCellTooltip();
  }, true);
  document.addEventListener('scroll', hideCellTooltip, true);

  const previousRender = window.renderNetworkRows;
  if (typeof previousRender === 'function') window.renderNetworkRows = function(...args) {
    const result = previousRender.apply(this, args);
    requestAnimationFrame(enhanceNetworkList);
    return result;
  };
  const previousModule = module;
  module = function(next) {
    const result = previousModule(next);
    if (next === 'services') requestAnimationFrame(enhanceNetworkList);
    return result;
  };
  document.addEventListener('input', event => {
    if (!event.target.closest?.('#moduleView .module-filterbar,#moduleView .resource-filterbar')) return;
    stateFor().page = 1;
  }, true);
  document.addEventListener('change', event => {
    if (!event.target.closest?.('#moduleView .module-filterbar,#moduleView .resource-filterbar')) return;
    if (event.target.closest('.network-column-settings-v70')) return;
    stateFor().page = 1;
  }, true);
  document.addEventListener('click', event => {
    if (event.target.closest?.('#moduleView .resource-filterbar .clear-filters')) stateFor().page = 1;
  }, true);

  function positionOverlayMenu(menu) {
    if (!menu?.open || menu.classList.contains('platform-row-menu')) return;
    const summary = menu.querySelector(':scope > summary');
    const panel = menu.querySelector(':scope > div');
    if (!summary || !panel) return;
    const rect = summary.getBoundingClientRect();
    const width = Math.min(230, window.innerWidth - 16);
    const height = Math.min(panel.scrollHeight || 160, window.innerHeight - 16);
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const below = window.innerHeight - rect.bottom >= Math.min(height, 300) + 8;
    panel.style.left = `${left}px`;
    panel.style.right = 'auto';
    panel.style.top = below ? `${rect.bottom + 6}px` : `${Math.max(8, rect.top - height - 6)}px`;
  }
  document.addEventListener('toggle', event => {
    const menu = event.target.closest?.('.platform-function-menu,.platform-toolbar-menu');
    if (menu?.open) requestAnimationFrame(() => positionOverlayMenu(menu));
  }, true);
  document.addEventListener('pointerover', event => {
    const menu = event.target.closest?.('.platform-function-menu,.platform-toolbar-menu');
    if (menu?.open) requestAnimationFrame(() => positionOverlayMenu(menu));
  }, true);
  document.addEventListener('click', event => {
    const menu = event.target.closest?.('.platform-function-menu,.platform-toolbar-menu');
    if (menu?.open) requestAnimationFrame(() => positionOverlayMenu(menu));
  }, true);

  function detailFooter(overlay, card, kind, namespace, name) {
    if (!overlay || !card || card.querySelector(':scope > .network-detail-footer-v70')) return;
    card.querySelectorAll('.platform-function-menu button.danger').forEach(button => { if (/删除/.test(button.textContent)) button.remove(); });
    const footer = document.createElement('div');
    footer.className = 'form-footer network-detail-footer-v70';
    footer.innerHTML = `<span></span><button type="button" class="action-btn danger network-detail-delete-v70">删除资源</button>`;
    footer.querySelector('.network-detail-delete-v70').onclick = () => {
      overlay.classList.add('operation-context-parent');
      del(kind, namespace, name);
    };
    card.append(footer);
  }

  const previousServiceDetail = window.serviceDetail;
  if (typeof previousServiceDetail === 'function') window.serviceDetail = function(namespace, name) {
    const result = previousServiceDetail(namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    detailFooter(overlay, overlay?.querySelector('.service-detail-card'), 'service', namespace, name);
    return result;
  };
  const previousGatewayDetail = window.gatewayRouteDetail;
  if (typeof previousGatewayDetail === 'function') window.gatewayRouteDetail = function(kind, namespace, name) {
    const result = previousGatewayDetail(kind, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const apiKind = kind === 'gateway' ? 'gateway.gateway.networking.k8s.io' : 'httproute.gateway.networking.k8s.io';
    detailFooter(overlay, overlay?.querySelector('.gateway-api-detail'), apiKind, namespace, name);
    return result;
  };

  const previousNetworkResourceDetail = window.networkResourceDetailV56;
  if (typeof previousNetworkResourceDetail === 'function') window.networkResourceDetailV56 = async function(kind, namespace, name) {
    const result = await previousNetworkResourceDetail(kind, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const apiKinds = {
      ingress: 'ingress',
      ingressclass: 'ingressclass.networking.k8s.io',
      gatewayclass: 'gatewayclass.gateway.networking.k8s.io'
    };
    detailFooter(overlay, overlay?.querySelector('.network-resource-detail-v56'), apiKinds[kind], namespace, name);
    return result;
  };

  const previousNetworkClassDetail = window.networkClassDetail;
  if (typeof previousNetworkClassDetail === 'function') window.networkClassDetail = function(name) {
    const result = previousNetworkClassDetail(name);
    requestAnimationFrame(() => {
      const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
      const kind = currentKind() === 'ingressclass' ? 'ingressclass.networking.k8s.io' : 'gatewayclass.gateway.networking.k8s.io';
      detailFooter(overlay, overlay?.querySelector('.gateway-class-detail'), kind, '', name);
    });
    return result;
  };
})();
