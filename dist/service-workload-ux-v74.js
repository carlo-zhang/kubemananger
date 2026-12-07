/* Service/workload relationship tools and compact workload list controls. */
(() => {
  const kindAliases = {
    deployments: 'deployment',
    statefulsets: 'statefulset',
    daemonsets: 'daemonset',
    'jobs.batch': 'job',
    'cronjobs.batch': 'cronjob',
    replicasets: 'replicaset',
    'replicasets.apps': 'replicaset',
    pods: 'pod'
  };
  let polishFrame = 0;
  let workloadTooltip = null;
  let workloadTooltipTarget = null;

  function ensureWorkloadTooltip() {
    if (workloadTooltip?.isConnected) return workloadTooltip;
    workloadTooltip = document.createElement('div');
    workloadTooltip.id = 'workloadDetailTooltipV77';
    workloadTooltip.className = 'workload-detail-tooltip-v77';
    workloadTooltip.setAttribute('role', 'tooltip');
    workloadTooltip.hidden = true;
    document.body.append(workloadTooltip);
    return workloadTooltip;
  }

  function placeWorkloadTooltip(target) {
    const tooltip = ensureWorkloadTooltip();
    if (!target?.isConnected || tooltip.hidden) return;
    const rect = target.getBoundingClientRect();
    const width = tooltip.offsetWidth;
    const height = tooltip.offsetHeight;
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const below = rect.bottom + 8;
    const above = rect.top - height - 8;
    tooltip.style.left = `${Math.round(left)}px`;
    tooltip.style.top = `${Math.round(below + height <= window.innerHeight - 8 || above < 8 ? below : above)}px`;
  }

  function showWorkloadTooltip(target) {
    const detail = target?.dataset.workloadTooltipV77;
    if (!detail) return;
    const tooltip = ensureWorkloadTooltip();
    workloadTooltipTarget?.removeAttribute('aria-describedby');
    workloadTooltipTarget = target;
    tooltip.textContent = detail;
    tooltip.hidden = false;
    target.setAttribute('aria-describedby', tooltip.id);
    placeWorkloadTooltip(target);
  }

  function hideWorkloadTooltip(target) {
    if (target && workloadTooltipTarget !== target) return;
    workloadTooltipTarget?.removeAttribute('aria-describedby');
    workloadTooltipTarget = null;
    if (workloadTooltip) workloadTooltip.hidden = true;
  }

  function enhanceWorkloadTooltips() {
    const candidates = [...document.querySelectorAll('.workload-dense-table [title]:not(.column-resize-handle)')];
    candidates.forEach(node => {
      const detail = node.getAttribute('title')?.trim();
      if (detail && !node.dataset.workloadTooltipV77) node.dataset.workloadTooltipV77 = detail;
      node.removeAttribute('title');
      node.classList.add('workload-tooltip-target-v77');
    });
    candidates.forEach(node => {
      if (node.matches('button,a,input,select,summary,[tabindex]') || node.closest('button,a,summary') || node.querySelector('[data-workload-tooltip-v77]')) return;
      node.tabIndex = 0;
    });
  }

  function serviceActions(namespace, name) {
    return `<details class="platform-row-menu service-related-menu-v74">
      <summary title="管理 Service" aria-label="管理 Service">管理</summary>
      <div class="platform-row-menu-panel">
        <button type="button" data-service-action="detail" data-namespace="${e(namespace)}" data-name="${e(name)}">查看详情</button>
        <button type="button" data-service-action="update" data-namespace="${e(namespace)}" data-name="${e(name)}">表单更新</button>
        <button type="button" data-service-action="forward" data-namespace="${e(namespace)}" data-name="${e(name)}">端口转发</button>
        <button type="button" data-service-action="yaml" data-namespace="${e(namespace)}" data-name="${e(name)}">查看 / 修改 YAML</button>
        <button type="button" class="danger" data-service-action="delete" data-namespace="${e(namespace)}" data-name="${e(name)}">删除 Service</button>
      </div>
    </details>`;
  }

  function runServiceAction(action, namespace, name) {
    if (action === 'detail') return serviceDetail(namespace, name);
    if (action === 'update') return serviceUpdateForm(namespace, name);
    if (action === 'forward') return servicePortForward(namespace, name);
    if (action === 'yaml') return yaml('service', namespace, name);
    if (action === 'delete') return del('service', namespace, name);
  }

  function bindServiceActions(root) {
    if (!root || root.dataset.serviceActionsV74 === 'ready') return;
    root.dataset.serviceActionsV74 = 'ready';
    root.addEventListener('click', event => {
      const button = event.target.closest('[data-service-action]');
      if (!button || !root.contains(button)) return;
      event.stopPropagation();
      button.closest('details')?.removeAttribute('open');
      runServiceAction(button.dataset.serviceAction, button.dataset.namespace, button.dataset.name);
    });
  }

  function enhanceServiceRows() {
    const body = document.querySelector('#networkRows');
    if (!body) return;
    const headings = [...(body.closest('table')?.querySelectorAll('thead th') || [])].map(header => header.textContent.trim()).join('|');
    if (!/Cluster IP|端口映射/.test(headings)) return;
    [...body.rows].forEach(row => {
      const nameCell = row.querySelector('.resource-name');
      const name = nameCell?.querySelector('b')?.textContent?.trim();
      const namespace = row.cells[1]?.textContent?.trim();
      if (!name || !namespace) return;
      const host = row.querySelector('.row-actions,.platform-row-menu-panel');
      if (!host) return;
      let yamlButton = [...host.querySelectorAll('button')].find(button => /YAML/i.test(button.textContent));
      if (yamlButton) yamlButton.textContent = '查看 / 修改 YAML';
      if (!host.querySelector('[data-service-forward-v74]')) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.serviceForwardV74 = 'true';
        button.textContent = '端口转发';
        button.onclick = event => {
          event.stopPropagation();
          button.closest('details')?.removeAttribute('open');
          servicePortForward(namespace, name);
        };
        yamlButton ? host.insertBefore(button, yamlButton) : host.prepend(button);
      }
    });
    window.enhancePlatformRowMenus?.(body);
  }

  function labelCandidates(key, resource) {
    const candidates = [
      resource?.spec?.template?.metadata?.labels,
      resource?.spec?.jobTemplate?.spec?.template?.metadata?.labels,
      resource?.spec?.selector?.matchLabels,
      resource?.metadata?.labels
    ];
    if (key === 'pods') candidates.unshift(resource?.metadata?.labels);
    return candidates.filter(labels => labels && Object.keys(labels).length);
  }

  function ownerMatch(service, key, resource) {
    const annotations = service.metadata?.annotations || {};
    const expectedKind = kindAliases[key] || String(key || '').replace(/s$/, '');
    if (annotations['kubemanager.io/workload'] === resource.metadata?.name) {
      const markedKind = String(annotations['kubemanager.io/workload-kind'] || '').toLowerCase();
      if (!markedKind || markedKind === expectedKind) return true;
    }
    return (service.metadata?.ownerReferences || []).some(owner =>
      owner.name === resource.metadata?.name && String(owner.kind || '').toLowerCase() === expectedKind
    );
  }

  function relationForService(service, key, resource) {
    const selector = service.spec?.selector || {};
    const selectorEntries = Object.entries(selector);
    const selectorMatch = selectorEntries.length > 0 && labelCandidates(key, resource).some(labels =>
      selectorEntries.every(([label, value]) => labels[label] === value)
    );
    const managedOwner = ownerMatch(service, key, resource);
    if (!selectorMatch && !managedOwner) return null;
    return managedOwner && selectorMatch ? '平台归属 · Selector' : managedOwner ? '平台归属' : 'Selector';
  }

  function relatedServices(key, namespace, resource) {
    if (!resource || typeof it !== 'function') return [];
    return it('services').filter(service => ns(service) === namespace).map(service => ({
      service,
      relation: relationForService(service, key, resource)
    })).filter(item => item.relation);
  }

  function serviceRows(key, namespace, resource) {
    const rows = relatedServices(key, namespace, resource);
    if (!rows.length) return '<tr><td colspan="6" class="empty-state">没有与当前工作负载匹配的 Service</td></tr>';
    return rows.map(({service, relation}) => {
      const name = service.metadata?.name || '';
      const selector = Object.entries(service.spec?.selector || {}).map(([label, value]) => `${e(label)}=${e(value)}`).join('<br>') || '—';
      const ports = (service.spec?.ports || []).map(port => `${e(port.name || port.protocol || 'port')} · ${e(port.port)} → ${e(port.targetPort)}`).join('<br>') || '—';
      return `<tr>
        <td class="resource-name clickable-name" data-service-action="detail" data-namespace="${e(namespace)}" data-name="${e(name)}"><b>${e(name)}</b><span>${e(relation)}</span></td>
        <td>${e(service.spec?.type || 'ClusterIP')}</td>
        <td>${e(service.spec?.externalName || service.spec?.clusterIP || '—')}</td>
        <td>${ports}</td>
        <td><div class="service-selector-v74">${selector}</div></td>
        <td>${serviceActions(namespace, name)}</td>
      </tr>`;
    }).join('');
  }

  function servicePane(key, namespace, resource) {
    const pane = document.createElement('div');
    pane.className = 'detail-pane hidden workload-services-pane-v74';
    pane.dataset.workloadServicesPane = 'true';
    pane.innerHTML = `<div class="service-related-head-v74"><div><h4>关联 Service</h4><span>根据 Selector 与平台归属信息匹配</span></div><b>${relatedServices(key, namespace, resource).length} 个</b></div>
      <div class="table-wrap"><table class="resource-table"><thead><tr><th>Service</th><th>类型</th><th>Cluster IP / External</th><th>端口</th><th>Selector</th><th>操作</th></tr></thead><tbody>${serviceRows(key, namespace, resource)}</tbody></table></div>`;
    bindServiceActions(pane);
    return pane;
  }

  function injectServiceTab(key, namespace, name, batch = false) {
    const overlays = [...document.querySelectorAll('.manage-modal')];
    const overlay = overlays.reverse().find(item => item.querySelector(batch ? '.batch-detail-card' : '.workload-detail-card:not(.batch-detail-card)'));
    const card = overlay?.querySelector(batch ? '.batch-detail-card' : '.workload-detail-card:not(.batch-detail-card)');
    if (!card || card.dataset.serviceTabV74 === 'ready') return;
    const resource = it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!resource) return;
    const tabs = card.querySelector('.detail-tabs');
    const footer = card.querySelector('.form-footer');
    if (!tabs) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Service';
    const pane = servicePane(key, namespace, resource);
    if (batch) {
      button.dataset.batchTab = 'services-v74';
      pane.dataset.batchPane = 'services-v74';
      button.onclick = () => {
        card.querySelectorAll('[data-batch-tab]').forEach(item => item.classList.toggle('on', item === button));
        card.querySelectorAll('[data-batch-pane]').forEach(item => item.classList.toggle('hidden', item !== pane));
      };
    } else {
      button.dataset.tab = 'services-v74';
      pane.dataset.pane = 'services-v74';
      button.onclick = () => {
        card.querySelectorAll('[data-tab]').forEach(item => item.classList.toggle('on', item === button));
        card.querySelectorAll('[data-pane]').forEach(item => item.classList.toggle('hidden', item !== pane));
      };
    }
    tabs.append(button);
    footer ? footer.before(pane) : card.append(pane);
    card.dataset.serviceTabV74 = 'ready';
  }

  const previousWorkloadDetail = window.workloadDetail;
  if (typeof previousWorkloadDetail === 'function') window.workloadDetail = function(key, namespace, name) {
    const result = previousWorkloadDetail.apply(this, arguments);
    injectServiceTab(key, namespace, name, false);
    return result;
  };

  const previousBatchWorkloadDetail = window.batchWorkloadDetail;
  if (typeof previousBatchWorkloadDetail === 'function') window.batchWorkloadDetail = function(key, namespace, name) {
    const result = previousBatchWorkloadDetail.apply(this, arguments);
    injectServiceTab(key, namespace, name, true);
    return result;
  };

  const previousRunWorkloadBatch = window.runWorkloadBatch;
  if (typeof previousRunWorkloadBatch === 'function') window.runWorkloadBatch = function(action, button) {
    const prefix = `${workloadKind}/`;
    [...(window.workloadBatchSelection || [])].forEach(id => { if (!id.startsWith(prefix)) window.workloadBatchSelection.delete(id); });
    if (action !== 'delete' || workloadKind !== 'pods') return previousRunWorkloadBatch.apply(this, arguments);
    const selected = [...(window.workloadBatchSelection || [])].flatMap(id => {
      const [key, namespace, ...nameParts] = id.split('/');
      return key === 'pods' && namespace && nameParts.length ? [{id, namespace, name:nameParts.join('/')}]: [];
    });
    if (!selected.length) return toast('请先选择 Pod');
    const qualifiedNames = selected.map(item => `${item.namespace}/${item.name}`).join('、');
    let failed = [];
    return window.openPlatformTypedConfirm({
      title: `批量删除 ${selected.length} 个 Pod`,
      context: '仅删除当前页面所选 Pod',
      name: qualifiedNames,
      warning: '控制器管理的 Pod 可能会被自动重建。',
      execute: async () => {
        const results = await Promise.allSettled(selected.map(item => api(`/api/resource?kind=pod&namespace=${encodeURIComponent(item.namespace)}&name=${encodeURIComponent(item.name)}`, {method:'DELETE'})));
        failed = results.map((result, index) => ({result, item:selected[index]})).filter(entry => entry.result.status === 'rejected');
        if (failed.length === selected.length) throw new Error(`全部 ${failed.length} 个 Pod 删除失败`);
      },
      onSuccess: async () => {
        selected.forEach(item => window.workloadBatchSelection?.delete(item.id));
        await load(false);
        toast(failed.length ? `已删除 ${selected.length - failed.length} 个 Pod，${failed.length} 个失败` : `已提交删除 ${selected.length} 个 Pod`);
      },
      successText: ''
    });
  };

  function normalizeWorkloadToolbar() {
    if (typeof view !== 'undefined' && view !== 'applications') return;
    const filter = document.querySelector('.workload-filterbar-v65');
    if (!filter) return;
    let tools = filter.querySelector(':scope > .workload-toolbar-actions-v77');
    if (!tools) {
      tools = document.createElement('div');
      tools.className = 'workload-toolbar-actions-v77';
      tools.setAttribute('aria-label', '工作负载列表工具');
      filter.append(tools);
    }
    window.installWorkloadBatchMenuV47?.();
    const settings = document.querySelector('.workload-column-settings');
    if (settings) {
      settings.classList.remove('workload-column-settings-panel-v74');
      if (settings.parentElement !== tools || tools.firstElementChild !== settings) tools.prepend(settings);
    }
    const bars = [...document.querySelectorAll('#workloadBatchBar')];
    if (bars.length) {
      const ready = bars.filter(bar => bar.querySelector('.workload-batch-trigger')).at(-1);
      const batch = ready || bars.at(-1);
      bars.forEach(bar => { if (bar !== batch) bar.remove(); });
      batch.classList.add('workload-batch-inline-v69', 'workload-batch-inline-v74');
      batch.querySelectorAll('.batch-image-button').forEach(button => button.remove());
      if (batch.parentElement !== tools || batch.previousElementSibling !== settings) tools.append(batch);
    }
    tools.querySelectorAll(':scope > .workload-column-settings').forEach((item, index, items) => {
      if (index < items.length - 1) item.remove();
    });
  }

  document.addEventListener('toggle', event => {
    if (!event.target.matches?.('.workload-column-settings[open]')) return;
    document.querySelectorAll('.workload-batch-menu.open').forEach(menu => {
      menu.classList.remove('open');
      menu.querySelector('.workload-batch-trigger')?.setAttribute('aria-expanded', 'false');
    });
  }, true);

  function ensureNodeConsoleEntry() {
    if (typeof view === 'undefined' || view !== 'clusters') return;
    document.querySelectorAll('.cluster-shell-entry').forEach(entry => entry.remove());
    document.querySelectorAll('.node-management-panel .node-cluster-console-v74').forEach(button => button.remove());
    const button = document.querySelector('#moduleView:not(.hidden) > .module-toolbar #createBtn');
    if (!button) return;
    const available = typeof window.openClusterShell === 'function';
    button.type = 'button';
    button.className = 'action-btn primary-action node-cluster-console-v76';
    button.title = available ? '打开当前集群的交互式控制台' : '集群控制台正在初始化';
    button.setAttribute('aria-label', '打开集群控制台');
    button.disabled = !available;
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3m6 0h4"/></svg><span>集群控制台</span>';
    button.onclick = available ? () => window.openClusterShell() : null;
  }

  function polish() {
    polishFrame = 0;
    enhanceServiceRows();
    normalizeWorkloadToolbar();
    enhanceWorkloadTooltips();
    ensureNodeConsoleEntry();
  }

  function schedulePolish() {
    if (!polishFrame) polishFrame = requestAnimationFrame(polish);
  }

  const previousRenderNetworkRows = window.renderNetworkRows;
  if (typeof previousRenderNetworkRows === 'function') window.renderNetworkRows = function() {
    const result = previousRenderNetworkRows.apply(this, arguments);
    schedulePolish();
    return result;
  };

  const previousModule = window.module;
  if (typeof previousModule === 'function') window.module = function(next) {
    const result = previousModule.apply(this, arguments);
    if (next === 'clusters') ensureNodeConsoleEntry();
    schedulePolish();
    return result;
  };

  document.addEventListener('pointerover', event => {
    const target = event.target.closest?.('[data-workload-tooltip-v77]');
    if (!target || target.contains(event.relatedTarget)) return;
    event.target.closest?.('.workload-dense-table td')?.removeAttribute('title');
    showWorkloadTooltip(target);
  });
  document.addEventListener('pointerout', event => {
    const target = event.target.closest?.('[data-workload-tooltip-v77]');
    if (!target || target.contains(event.relatedTarget)) return;
    hideWorkloadTooltip(target);
  });
  document.addEventListener('focusin', event => {
    const target = event.target.closest?.('[data-workload-tooltip-v77]');
    if (target) showWorkloadTooltip(target);
  });
  document.addEventListener('focusout', event => {
    const target = event.target.closest?.('[data-workload-tooltip-v77]');
    if (target && !target.contains(event.relatedTarget)) hideWorkloadTooltip(target);
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hideWorkloadTooltip(); });
  window.addEventListener('resize', () => placeWorkloadTooltip(workloadTooltipTarget));
  window.addEventListener('scroll', () => placeWorkloadTooltip(workloadTooltipTarget), true);

  new MutationObserver(schedulePolish).observe(document.body, {childList: true, subtree: true});
  schedulePolish();
})();
