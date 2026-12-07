/* Final layout layer: compact administration, health bell and reusable tables. */
(() => {
  const bellIcon = '<svg class="health-bell-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 20h4"/></svg>';
  const sunIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></svg>';
  const moonIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.4 15.2A8.4 8.4 0 0 1 8.8 3.6 8.5 8.5 0 1 0 20.4 15.2Z"/></svg>';
  const widthStorageKey = 'kubemanager.tableWidths.v69';
  let widthState = {};
  const genericSearchState = new Map();
  const resizingTables = new WeakSet();
  let polishFrame = 0;

  try { widthState = JSON.parse(localStorage.getItem(widthStorageKey) || '{}') || {}; } catch (_) { widthState = {}; }

  function compactAdminPage() {
    const root = document.querySelector('#moduleView');
    const admin = typeof view !== 'undefined' && view === 'admin';
    root?.classList.toggle('platform-admin-active', admin);
    if (admin) root.querySelector(':scope > .module-toolbar')?.remove();
  }

  function compactResourceHeader() {
    document.querySelectorAll('.page-head .eyebrow').forEach(node => node.remove());
    const toolbar = document.querySelector('#moduleView:not(.hidden) > .module-toolbar');
    if (!toolbar) return;
    toolbar.querySelectorAll('.eyebrow,.context-path').forEach(node => node.remove());
    toolbar.querySelector(':scope > div:first-child > p')?.remove();
  }

  function applySavedBranding() {
    window.kubemanagerPlaceBrandNavigation?.();
    window.kubemanagerApplyProjectBranding?.(window.kubemanagerBrandingSettings);
  }

  function installThemeToggle() {
    const original = document.querySelector('#themeToggle');
    if (!original || original.dataset.compactTheme === 'ready') return;
    const button = original.cloneNode(false);
    button.dataset.compactTheme = 'ready';
    button.className = 'theme-toggle compact-theme-toggle';
    original.replaceWith(button);
    const apply = theme => {
      const light = theme === 'light';
      document.body.classList.toggle('light-theme', light);
      localStorage.setItem('kubemanager.theme', light ? 'light' : 'dark');
      button.innerHTML = light ? moonIcon : sunIcon;
      button.title = light ? '切换到深色主题' : '切换到明亮主题';
      button.setAttribute('aria-label', button.title);
      button.setAttribute('aria-pressed', String(light));
      document.dispatchEvent(new CustomEvent('kubemanager:themechange', {detail:{theme:light ? 'light' : 'dark'}}));
    };
    apply(document.body.classList.contains('light-theme') ? 'light' : 'dark');
    button.onclick = () => apply(document.body.classList.contains('light-theme') ? 'dark' : 'light');
  }

  function normalizeHealthBell() {
    const node = document.querySelector('.online');
    if (!node) return;
    const icon = node.querySelector('.health-bell-icon');
    const currentText = icon ? '' : (node.textContent || '').trim();
    const label = currentText || node.dataset.healthLabel || '集群状态未知';
    const match = label.match(/(\d+)\s*项/);
    const count = match ? Number(match[1]) : 0;
    const loading = node.classList.contains('loading') || /正在|读取|连接/.test(label);
    const warning = node.classList.contains('warning') || /异常|失败|未知|关注|不可用/.test(label);
    const state = loading ? 'loading' : warning ? 'warning' : 'ready';
    node.dataset.healthState = state;
    node.dataset.healthLabel = label;
    node.title = label;
    if (node.getAttribute('role') !== 'button') node.setAttribute('aria-label', label);
    if (icon) {
      const badge = node.querySelector('.health-count');
      if (!warning) badge?.remove();
      else if (!badge) node.insertAdjacentHTML('beforeend', `<b class="health-count">${count || '!'}</b>`);
      else if (badge.textContent !== String(count || '!')) badge.textContent = count || '!';
      return;
    }
    node.innerHTML = `${bellIcon}<i class="health-dot" aria-hidden="true"></i>${warning ? `<b class="health-count">${count || '!'}</b>` : ''}`;
  }

  function mergeWorkloadToolbar() {
    const filter = document.querySelector('.workload-filterbar-v65');
    const batch = document.querySelector('#workloadBatchBar');
    if (!filter || !batch) return;
    const tools = filter.querySelector(':scope > .workload-toolbar-actions-v77');
    const target = tools || filter;
    if (batch.parentElement === target) return;
    batch.classList.add('workload-batch-inline-v69');
    target.append(batch);
  }

  function normalizeFilterOrder() {
    document.querySelectorAll('#moduleView .resource-filterbar,#moduleView .module-filterbar,#moduleView .compact-filter,#moduleView .compact-resource-toolbar,#moduleView .config-commandbar,#moduleView .workload-commandbar').forEach(bar => {
      const namespace = [...bar.children].find(child => child.matches?.('label') && isNamespaceLabel(child));
      if (namespace && bar.firstElementChild !== namespace) bar.prepend(namespace);
    });
  }

  function isNamespaceLabel(label) {
    if (!label) return false;
    const caption = label.querySelector(':scope > span')?.textContent || [...label.childNodes]
      .filter(node => node.nodeType === Node.TEXT_NODE)
      .map(node => node.textContent)
      .join(' ');
    return /命名空间/.test(caption || '');
  }

  function namespaceStorageKey() {
    const cluster = typeof currentClusterId !== 'undefined' && currentClusterId ? currentClusterId : 'in-cluster';
    return `kubemanager.namespaceContext.${cluster}`;
  }

  function namespaceNames() {
    try { return typeof it === 'function' ? it('namespaces').map(item => item.metadata?.name).filter(Boolean) : []; }
    catch (_) { return []; }
  }

  function namespaceSelectors() {
    const root = document.querySelector('#moduleView:not(.hidden)');
    if (!root || root.classList.contains('platform-admin-active')) return [];
    return [...root.querySelectorAll('.resource-filterbar select,.module-filterbar select,.compact-filter select,.compact-resource-toolbar select,.config-commandbar select,.workload-commandbar select')]
      .filter(select => isNamespaceLabel(select.closest('label')));
  }

  function storedNamespace() {
    const available = namespaceNames();
    let selected = localStorage.getItem(namespaceStorageKey());
    if (available.length && selected && selected !== 'all' && !available.includes(selected)) {
      selected = 'all';
      localStorage.setItem(namespaceStorageKey(), selected);
    }
    return selected;
  }

  function rememberNamespace(namespace) {
    const available = namespaceNames();
    const selected = namespace && (namespace === 'all' || available.includes(namespace)) ? namespace : 'all';
    localStorage.setItem(namespaceStorageKey(), selected);
    return selected;
  }

  function synchronizeNamespaceContext() {
    const selects = namespaceSelectors();
    if (!selects.length) return;
    const available = namespaceNames();
    let selected = storedNamespace();
    if (!selected) selected = rememberNamespace(selects[0].value || 'all');
    selects.forEach(select => {
      const label = select.closest('label');
      label?.classList.add('namespace-context-selector-v69');
      if (selected !== 'all' && available.includes(selected) && ![...select.options].some(option => option.value === selected)) {
        select.add(new Option(selected, selected));
      }
      if (select.value === selected) return;
      select.dataset.namespaceContextSync = 'true';
      select.value = selected;
      select.dispatchEvent(new Event('change', {bubbles:true}));
      delete select.dataset.namespaceContextSync;
      queueMicrotask(() => refreshNamespaceContext(select, selected));
    });
  }

  function semanticFields(root) {
    const headers = [...root.querySelectorAll('table:not(.hidden) thead th')]
      .filter(isVisibleHeader)
      .map(textWithoutHandles);
    const has = pattern => headers.some(header => pattern.test(header));
    const fields = [['all','全部']];
    if (has(/名称|应用|服务|Release|资源|用户|集群/)) fields.push(['name','名称']);
    if (has(/状态|阶段|结果|就绪/)) fields.push(['status','状态']);
    if (has(/节点/)) fields.push(['node','节点']);
    if (has(/\bIP\b|地址/)) fields.push(['ip','IP / 地址']);
    if (has(/镜像|Chart/)) fields.push(['image','镜像 / Chart']);
    if (has(/类型|Kind/)) fields.push(['type','类型']);
    if (has(/原因|消息/)) fields.push(['reason','原因 / 消息']);
    if (has(/对象|目标资源/)) fields.push(['resource','对象 / 资源']);
    return fields;
  }

  function genericSearchKey(label) {
    const pane = label.closest('[data-admin-pane]')?.dataset.adminPane || '';
    return `${contextName()}:${pane}:search`;
  }

  function installUniversalSearch(label) {
    if (label.dataset.universalSearch === 'ready' || label.classList.contains('workload-combined-search')) return;
    if (label.closest('[data-admin-pane]')) return;
    const input = label.querySelector('input');
    if (!input || input.type === 'checkbox' || input.type === 'file') return;
    const root = label.closest('#moduleView');
    if (!root || ![...root.querySelectorAll('.table-wrap table,table.resource-table')].some(table => table.querySelector('thead th'))) return;
    const key = genericSearchKey(label);
    const saved = genericSearchState.get(key) || {scope:'all', query:input.value || ''};
    genericSearchState.set(key, saved);
    const fields = semanticFields(root);
    const oldHost = input.parentElement !== label ? input.parentElement : null;
    const control = document.createElement('div');
    control.className = 'universal-search-control-v69';
    const scope = document.createElement('select');
    scope.className = 'universal-search-scope-v69';
    scope.setAttribute('aria-label', '检索范围');
    scope.title = '选择检索范围';
    scope.innerHTML = fields.map(([value,text]) => `<option value="${value}" ${saved.scope===value?'selected':''}>${text}</option>`).join('');
    const divider = document.createElement('i');
    oldHost ? oldHost.replaceWith(control) : input.replaceWith(control);
    control.append(scope, divider, input);
    input.value = saved.query;
    input.placeholder = '输入关键字，默认检索全部字段';
    const title = label.querySelector(':scope > span');
    if (title) title.textContent = '检索';
    label.dataset.universalSearch = 'ready';
    scope.onchange = () => {
      saved.scope = scope.value;
      applyUniversalSearch(label);
    };
  }

  function refreshUniversalSearchFields(label) {
    const scope = label.querySelector('.universal-search-scope-v69');
    if (!scope) return;
    const state = genericSearchState.get(genericSearchKey(label)) || {scope:'all',query:''};
    const fields = semanticFields(label.closest('#moduleView'));
    const signature = fields.map(([value]) => value).join('|');
    if (scope.dataset.fieldSignature === signature) return;
    if (!fields.some(([value]) => value === state.scope)) state.scope = 'all';
    scope.innerHTML = fields.map(([value,text]) => `<option value="${value}" ${state.scope===value?'selected':''}>${text}</option>`).join('');
    scope.dataset.fieldSignature = signature;
    genericSearchState.set(genericSearchKey(label), state);
  }

  function matchingColumnIndexes(table, scope) {
    const patterns = {
      name:/名称|应用|服务|Release|资源|用户|集群/,
      status:/状态|阶段|结果|就绪/,
      node:/节点/,
      ip:/\bIP\b|地址/,
      image:/镜像|Chart/,
      type:/类型|Kind/,
      reason:/原因|消息/,
      resource:/对象|目标资源/
    };
    const headers = [...table.querySelectorAll('thead th')];
    if (scope === 'all') return headers.flatMap((header,index) => isVisibleHeader(header) && !/操作/.test(textWithoutHandles(header)) ? [index] : []);
    const pattern = patterns[scope];
    const indexes = headers.flatMap((header,index) => isVisibleHeader(header) && pattern?.test(textWithoutHandles(header)) ? [index] : []);
    return indexes.length ? indexes : headers.flatMap((header,index) => isVisibleHeader(header) && !/操作/.test(textWithoutHandles(header)) ? [index] : []);
  }

  function applyUniversalSearch(label) {
    const key = genericSearchKey(label);
    const state = genericSearchState.get(key) || {scope:'all',query:''};
    const input = label.querySelector('input');
    const scope = label.querySelector('.universal-search-scope-v69');
    state.query = (input?.value || '').trim().toLowerCase();
    state.scope = scope?.value || state.scope || 'all';
    genericSearchState.set(key, state);
    const owner = label.closest('[data-admin-pane],#moduleView') || document;
    owner.querySelectorAll('.table-wrap table,table.resource-table').forEach(table => {
      const indexes = matchingColumnIndexes(table, state.scope);
      table.querySelectorAll('tbody tr').forEach(row => {
        if (row.querySelector('.empty-state')) return;
        const cells = [...row.cells];
        const text = indexes.map(index => cells[index]?.textContent || '').join(' ');
        row.classList.toggle('universal-search-hidden-v69', Boolean(state.query) && !text.toLowerCase().includes(state.query));
      });
    });
  }

  function enhanceUniversalSearch() {
    document.querySelectorAll('#moduleView .resource-search:not(.workload-combined-search)').forEach(installUniversalSearch);
    document.querySelectorAll('#moduleView .resource-search[data-universal-search="ready"]').forEach(label => {
      refreshUniversalSearchFields(label);
      applyUniversalSearch(label);
    });
  }

  function refreshNamespaceContext(select, namespaceValue) {
    const namespace = namespaceValue || select.value || 'all';
    window.dispatchEvent(new CustomEvent('kubemanager:namespacerefresh', {
      detail:{namespace,clusterId:currentClusterId,view,namespaces:namespaceNames()}
    }));
  }

  function textWithoutHandles(node) {
    return [...node.childNodes].filter(child => !(child.nodeType === 1 && child.classList?.contains('column-resize-handle'))).map(child => child.textContent || '').join(' ').replace(/\s+/g, ' ').trim() || 'column';
  }

  function isVisibleHeader(header) {
    return !header.hidden && !header.classList.contains('hidden') && getComputedStyle(header).display !== 'none';
  }

  function visibleHeaders(table) {
    return [...table.querySelectorAll('thead th')].filter(isVisibleHeader);
  }

  function contextName() {
    const admin = document.querySelector('[data-admin-pane]:not(.hidden)')?.dataset.adminPane;
    const activeView = typeof view !== 'undefined' ? view : (localStorage.getItem('kubemanager.view') || 'unknown');
    if (activeView === 'admin' && admin) return `admin:${admin}`;
    if (activeView === 'applications' && typeof workloadKind !== 'undefined') return `applications:${workloadKind}`;
    if (activeView === 'services' && typeof networkKind !== 'undefined') return `services:${networkKind}`;
    if (activeView === 'storage' && typeof storageKind !== 'undefined') return `storage:${storageKind}`;
    if (activeView === 'configs' && typeof configKind !== 'undefined') return `configs:${configKind}`;
    return activeView;
  }

  function tableSignature(table) {
    const headers = visibleHeaders(table).map(textWithoutHandles).join('|');
    const siblings = [...document.querySelectorAll('.table-wrap table, table.resource-table')].filter(item => item.offsetParent !== null);
    return `${contextName()}:${Math.max(0, siblings.indexOf(table))}:${headers}`;
  }

  function saveWidths(signature, headers) {
    widthState[signature] = Object.fromEntries(headers.map((header, index) => [`${textWithoutHandles(header)}#${index}`, Math.round(header.getBoundingClientRect().width)]));
    try { localStorage.setItem(widthStorageKey, JSON.stringify(widthState)); } catch (_) {}
  }

  function setFixedTableWidth(table, headers) {
    const total = headers.reduce((sum, header) => sum + header.getBoundingClientRect().width, 0);
    table.dataset.columnsFixed = 'true';
    const width = `${Math.max(1, total)}px`;
    table.style.width = width;
    table.style.setProperty('--resizable-table-width', width);
  }

  function adoptLegacyTableWidths(table, allHeaders, headers, signature) {
    if (table.dataset.resizeOwnerV69 === 'true') return;
    const group = table.querySelector(':scope > colgroup[data-resizable-columns]');
    const legacyWidths = group ? [...group.children].map(column => Number.parseFloat(column.style.width)) : [];
    if (headers.length === allHeaders.length && legacyWidths.length === headers.length && legacyWidths.every(width => Number.isFinite(width) && width > 0)) {
      widthState[signature] = Object.fromEntries(headers.map((header,index) => [`${textWithoutHandles(header)}#${index}`, Math.round(legacyWidths[index])]));
      try { localStorage.setItem(widthStorageKey, JSON.stringify(widthState)); } catch (_) {}
    }
    group?.remove();
    allHeaders.forEach(header => header.querySelectorAll(':scope > .column-resize-handle').forEach(handle => handle.remove()));
    table.style.removeProperty('width');
    table.style.removeProperty('min-width');
    table.style.removeProperty('--resizable-table-width');
    const legacyHeaders = allHeaders.map(header => textWithoutHandles(header).replace(/\s+/g,'-')).join('|');
    const legacyID = table.tBodies?.[0]?.id || legacyHeaders || [...document.querySelectorAll('table')].indexOf(table);
    try { localStorage.removeItem(`kubemanager.table-columns.${legacyID}`); } catch (_) {}
    table.dataset.resizeOwnerV69 = 'true';
  }

  function beginResize(event, table, header) {
    event.preventDefault();
    event.stopPropagation();
    const headers = visibleHeaders(table);
    const startWidths = headers.map(item => item.getBoundingClientRect().width);
    headers.forEach((item, index) => { item.style.width = `${startWidths[index]}px`; });
    const startTotal = startWidths.reduce((sum, width) => sum + width, 0);
    table.dataset.columnsFixed = 'true';
    table.dataset.columnResizeActive = 'true';
    resizingTables.add(table);
    const initialWidth = `${Math.max(1, startTotal)}px`;
    table.style.width = initialWidth;
    table.style.setProperty('--resizable-table-width', initialWidth);
    const startX = event.clientX;
    const headerIndex = headers.indexOf(header);
    const minimum = item => item?.classList.contains('select-column') ? 38 : 56;
    let latestX = startX;
    let resizeFrame = 0;
    const render = () => {
      resizeFrame = 0;
      const widths = [...startWidths];
      const targetWidth = Math.max(minimum(header), startWidths[headerIndex] + latestX - startX);
      const delta = targetWidth - startWidths[headerIndex];
      widths[headerIndex] = targetWidth;
      const total = startTotal + delta;
      headers.forEach((item, index) => { item.style.width = `${widths[index]}px`; });
      const tableWidth = `${Math.max(1, total)}px`;
      table.style.width = tableWidth;
      table.style.setProperty('--resizable-table-width', tableWidth);
    };
    const move = moveEvent => {
      latestX = moveEvent.clientX;
      if (!resizeFrame) resizeFrame = requestAnimationFrame(render);
    };
    const finish = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      if (resizeFrame) { cancelAnimationFrame(resizeFrame); render(); }
      resizingTables.delete(table);
      delete table.dataset.columnResizeActive;
      document.body.classList.remove('resizing-table-column');
      saveWidths(tableSignature(table), headers);
    };
    document.body.classList.add('resizing-table-column');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish, {once:true});
    document.addEventListener('pointercancel', finish, {once:true});
  }

  function keyboardResize(event, table, header) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const headers = visibleHeaders(table);
    const widths = headers.map(item => Math.round(item.getBoundingClientRect().width));
    headers.forEach((item, index) => { item.style.width = `${widths[index]}px`; });
    const delta = event.key === 'ArrowLeft' ? -16 : 16;
    const minWidth = header.classList.contains('select-column') ? 38 : 56;
    const index = headers.indexOf(header);
    widths[index] = Math.max(minWidth, widths[index] + delta);
    header.style.width = `${widths[index]}px`;
    table.dataset.columnsFixed = 'true';
    const tableWidth = `${Math.max(1, widths.reduce((sum, width) => sum + width, 0))}px`;
    table.style.width = tableWidth;
    table.style.setProperty('--resizable-table-width', tableWidth);
    saveWidths(tableSignature(table), headers);
  }

  function enhanceTable(table) {
    if (table.offsetParent === null) return;
    const allHeaders = [...table.querySelectorAll('thead th')];
    const headers = visibleHeaders(table);
    if (!headers.length) return;
    // The global observer may run after the body gets its resize cursor class.
    // Never restore persisted widths in the middle of an active drag.
    if (resizingTables.has(table) || table.dataset.columnResizeActive === 'true') return;
    const signature = tableSignature(table);
    adoptLegacyTableWidths(table, allHeaders, headers, signature);
    const signatureChanged = Boolean(table.dataset.columnSignature && table.dataset.columnSignature !== signature);
    if (signatureChanged) {
      delete widthState[signature];
      try { localStorage.setItem(widthStorageKey, JSON.stringify(widthState)); } catch (_) {}
      delete table.dataset.columnsFixed;
      table.style.removeProperty('width');
      table.style.removeProperty('--resizable-table-width');
      allHeaders.forEach(header => header.style.removeProperty('width'));
    }
    table.dataset.columnSignature = signature;
    // Column visibility is a layout change, not a request to restore an old
    // fixed-width layout. Let the browser redistribute the newly visible set
    // immediately; a manual drag after that is still remembered for reloads.
    const saved = signatureChanged ? null : widthState[signature];
    if (!saved) {
      delete table.dataset.columnsFixed;
      table.style.removeProperty('width');
      table.style.removeProperty('--resizable-table-width');
      allHeaders.forEach(header => header.style.removeProperty('width'));
    }
    headers.forEach((header, index) => {
      const key = `${textWithoutHandles(header)}#${index}`;
      if (saved?.[key]) header.style.width = `${saved[key]}px`;
      if (header.querySelector(':scope > .column-resize-handle')) return;
      const handle = document.createElement('span');
      handle.className = 'column-resize-handle';
      handle.tabIndex = 0;
      handle.setAttribute('role', 'separator');
      handle.setAttribute('aria-orientation', 'vertical');
      handle.setAttribute('aria-label', `调整${textWithoutHandles(header)}列宽`);
      handle.title = '拖动调整列宽；方向键微调';
      handle.onpointerdown = event => beginResize(event, table, header);
      handle.onkeydown = event => keyboardResize(event, table, header);
      header.append(handle);
    });
    if (!table.classList.contains('resizable-table-v69')) table.classList.add('resizable-table-v69');
    if (saved) setFixedTableWidth(table, headers);
  }

  function enhanceTables() {
    document.querySelectorAll('.table-wrap table, table.resource-table').forEach(enhanceTable);
  }

  function polish() {
    polishFrame = 0;
    compactAdminPage();
    compactResourceHeader();
    document.querySelector('.header-context')?.remove();
    installThemeToggle();
    normalizeHealthBell();
    mergeWorkloadToolbar();
    normalizeFilterOrder();
    synchronizeNamespaceContext();
    enhanceUniversalSearch();
    enhanceTables();
  }

  function schedulePolish() {
    if (!polishFrame) polishFrame = requestAnimationFrame(polish);
  }

  document.addEventListener('pointerover', event => {
    const cell = event.target.closest('td,th');
    if (!cell || cell.title || cell.classList.contains('select-column')) return;
    if (cell.hasAttribute('data-workload-tooltip-v77') || event.target.closest('[data-workload-tooltip-v77]')) return;
    const clipped = cell.scrollWidth > cell.clientWidth + 1 || [...cell.children].some(child => child.scrollWidth > child.clientWidth + 1);
    if (clipped) cell.title = cell.textContent.replace(/\s+/g, ' ').trim();
  });
  document.addEventListener('input', event => {
    const label = event.target.closest?.('.resource-search[data-universal-search="ready"]');
    if (!label || event.target !== label.querySelector('input')) return;
    const state = genericSearchState.get(genericSearchKey(label)) || {scope:'all',query:''};
    state.query = event.target.value;
    genericSearchState.set(genericSearchKey(label), state);
    applyUniversalSearch(label);
  }, true);
  document.addEventListener('change', event => {
    const select = event.target;
    if (!(select instanceof HTMLSelectElement) || select.classList.contains('universal-search-scope-v69')) return;
    const label = select.closest('label');
    const filter = select.closest('#moduleView .resource-filterbar,#moduleView .module-filterbar,#moduleView .compact-filter,#moduleView .compact-resource-toolbar');
    if (!filter || !isNamespaceLabel(label) || select.dataset.namespaceContextSync === 'true') return;
    const namespace = rememberNamespace(select.value || 'all');
    queueMicrotask(() => refreshNamespaceContext(select, namespace));
  }, true);
  document.addEventListener('kubemanager:brandingchange', () => { applySavedBranding(); schedulePolish(); });
  window.addEventListener('resize', schedulePolish);
  new MutationObserver(schedulePolish).observe(document.body, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['class','hidden']});
  applySavedBranding();
  window.kubemanagerReflowTables = () => {
    if (polishFrame) cancelAnimationFrame(polishFrame);
    polishFrame = 0;
    polish();
  };
  schedulePolish();
})();
