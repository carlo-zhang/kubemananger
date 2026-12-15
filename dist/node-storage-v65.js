/* Compact node inventory and Kubernetes-safe storage updates. */
(() => {
  const savedNodePageSize = Number(localStorage.getItem('kubemanager.nodePageSize'));
  const savedStoragePageSize = Number(localStorage.getItem('kubemanager.storagePageSize'));
  const state = {
    nodePage: 1,
    nodePageSize: [10,20,50,100].includes(savedNodePageSize) ? savedNodePageSize : 10,
    storagePage: {pvc:1, pv:1, sc:1},
    storagePageSize: [10,20,50,100].includes(savedStoragePageSize) ? savedStoragePageSize : 10,
    storageFilterMode: {pvc:'all', pv:'all', sc:'all'},
    metrics: new Map(),
    metricsCluster: '',
    metricsLoading: null
  };
  const serverMetadata = ['managedFields','resourceVersion','uid','generation','creationTimestamp','deletionTimestamp','deletionGracePeriodSeconds','selfLink'];
  let storageSearchTimerV76 = 0;

  function cpuMilli(value) {
    const text = String(value || '0').trim(), number = Number.parseFloat(text) || 0;
    if (text.endsWith('n')) return number / 1e6;
    if (text.endsWith('u')) return number / 1e3;
    if (text.endsWith('m')) return number;
    return number * 1000;
  }
  function bytes(value) {
    const text = String(value || '0').trim(), number = Number.parseFloat(text) || 0;
    const units = {Ki:1024,Mi:1024**2,Gi:1024**3,Ti:1024**4,Pi:1024**5,K:1e3,M:1e6,G:1e9,T:1e12};
    const unit = Object.keys(units).find(suffix => text.endsWith(suffix));
    return unit ? number * units[unit] : number;
  }
  function decimal(value, digits = 1) {
    return String(Number(Number(value || 0).toFixed(digits)));
  }
  // Render a raw byte count as a Kubernetes binary size (e.g. 1073741824 -> 1Gi).
  // Values that already carry a unit are returned unchanged.
  function humanSize(value) {
    const text = String(value ?? '').trim();
    if (!text || /[A-Za-z]$/.test(text)) return text;
    const size = Number(text);
    if (!Number.isFinite(size) || size < 0) return text;
    const units = ['Pi', 'Ti', 'Gi', 'Mi', 'Ki'];
    const factors = [1024 ** 5, 1024 ** 4, 1024 ** 3, 1024 ** 2, 1024];
    for (let index = 0; index < units.length; index += 1) {
      if (size >= factors[index] && size % factors[index] === 0) return `${size / factors[index]}${units[index]}`;
    }
    if (size > 0 && size < 1024) return `${size}`;
    return `${decimal(size / 1024 ** 3, 2)}Gi`;
  }
  function cpuText(value) {
    const milli = typeof value === 'number' ? value : cpuMilli(value);
    return milli >= 1000 ? `${decimal(milli / 1000, milli >= 10000 ? 0 : 2)} C` : `${Math.round(milli)}m`;
  }
  function byteText(value) {
    const amount = typeof value === 'number' ? value : bytes(value);
    if (amount >= 1024**4) return `${decimal(amount / 1024**4, 2)} Ti`;
    if (amount >= 1024**3) return `${decimal(amount / 1024**3, 2)} Gi`;
    if (amount >= 1024**2) return `${decimal(amount / 1024**2, 1)} Mi`;
    if (amount >= 1024) return `${decimal(amount / 1024, 1)} Ki`;
    return `${Math.round(amount)} B`;
  }
  function percent(value, total) {
    return total > 0 ? Math.max(0, Math.min(999, value / total * 100)) : 0;
  }
  function percentText(value) { return `${decimal(value, value < 10 ? 1 : 0)}%`; }
  function ready(node) { return (node.status?.conditions || []).some(item => item.type === 'Ready' && item.status === 'True'); }
  function role(node) { return node.metadata?.labels?.['node-role.kubernetes.io/control-plane'] !== undefined ? 'control-plane' : 'worker'; }

  function podRequest(pod, resource, parser) {
    const sum = (pod.spec?.containers || []).reduce((total, container) => total + parser(container.resources?.requests?.[resource]), 0);
    const init = (pod.spec?.initContainers || []).reduce((maximum, container) => Math.max(maximum, parser(container.resources?.requests?.[resource])), 0);
    const podLevel = parser(pod.spec?.resources?.requests?.[resource]);
    const overhead = parser(pod.spec?.overhead?.[resource]);
    return Math.max(sum, init, podLevel) + overhead;
  }
  function nodeRequests(name) {
    return it('pods').filter(pod => pod.spec?.nodeName === name && !['Succeeded','Failed'].includes(pod.status?.phase)).reduce((total, pod) => ({
      cpu: total.cpu + podRequest(pod, 'cpu', cpuMilli),
      memory: total.memory + podRequest(pod, 'memory', bytes),
      disk: total.disk + podRequest(pod, 'ephemeral-storage', bytes)
    }), {cpu:0,memory:0,disk:0});
  }
  function usageCell(kind, primary, usage, request, title) {
    const usageValue = Math.max(0, Number(usage) || 0), requestValue = Math.max(0, Number(request) || 0);
    return `<div class="node-resource-cell" title="${e(title)}"><b>${e(primary)}</b><span><i class="usage" style="--value:${Math.min(100,usageValue)}%"></i>使用 ${e(percentText(usageValue))}</span><span><i class="request" style="--value:${Math.min(100,requestValue)}%"></i>请求 ${e(percentText(requestValue))}</span></div>`;
  }
  function diskCell(node, request) {
    const capacity = bytes(node.status?.capacity?.['ephemeral-storage']), allocatable = bytes(node.status?.allocatable?.['ephemeral-storage']);
    const requestPercent = percent(request, allocatable);
    return `<div class="node-resource-cell disk" title="容量 ${e(byteText(capacity))}；可分配 ${e(byteText(allocatable))}；Pod 请求 ${e(byteText(request))}"><b>${e(byteText(allocatable))}</b><span>可分配空间</span><span><i class="request" style="--value:${Math.min(100,requestPercent)}%"></i>请求 ${e(percentText(requestPercent))}</span></div>`;
  }
  function metricFor(name) { return state.metricsCluster === currentClusterId ? state.metrics.get(name) : null; }
  function nodeResourceCells(node) {
    const name = node.metadata.name, request = nodeRequests(name), metric = metricFor(name);
    const allocCPU = cpuMilli(node.status?.allocatable?.cpu), allocMemory = bytes(node.status?.allocatable?.memory);
    const cpuUsage = metric ? percent(metric.cpuMilli, allocCPU) : 0, memoryUsage = metric ? percent(metric.memoryBytes, allocMemory) : 0;
    return `<td data-node-v65-resource="cpu">${usageCell('cpu', metric ? cpuText(metric.cpuMilli) : '读取中', cpuUsage, percent(request.cpu, allocCPU), `可分配 ${cpuText(allocCPU)}；使用 ${metric ? cpuText(metric.cpuMilli) : '读取中'}；Pod 请求 ${cpuText(request.cpu)}`)}</td><td data-node-v65-resource="memory">${usageCell('memory', metric ? byteText(metric.memoryBytes) : '读取中', memoryUsage, percent(request.memory, allocMemory), `可分配 ${byteText(allocMemory)}；使用 ${metric ? byteText(metric.memoryBytes) : '读取中'}；Pod 请求 ${byteText(request.memory)}`)}</td><td data-node-v65-resource="disk">${diskCell(node, request.disk)}</td>`;
  }
  function nodeRows(nodes) {
    const pods = it('pods');
    return nodes.map(node => {
      const name = node.metadata.name, podCount = pods.filter(pod => pod.spec?.nodeName === name).length;
      return `<tr data-node-v65="${e(name)}"><td class="resource-name clickable-name" onclick="nodeDetail('${e(name)}')"><b>${e(name)}</b><span>${e(node.status?.nodeInfo?.architecture || '—')} · ${e(node.status?.nodeInfo?.containerRuntimeVersion || '—')}</span></td><td>${badge(ready(node), ready(node) ? node.spec?.unschedulable ? 'Ready · 已暂停调度' : 'Ready' : 'NotReady')}</td><td><b>${e(role(node))}</b><small>${e(node.status?.nodeInfo?.kubeletVersion || '—')}</small></td>${nodeResourceCells(node)}<td>${podCount}</td><td class="node-management-cell">${nodeManageMenu(name,node.spec?.unschedulable===true)}</td></tr>`;
    }).join('');
  }
  function nodeManageMenu(name, unschedulable) {
    return `<div class="node-manage-menu"><button type="button" class="node-manage-trigger" aria-haspopup="menu" aria-expanded="false">管理 <i>⌄</i></button><div class="node-manage-popover" role="menu"><button type="button" role="menuitem" data-node-action="schedule" data-node="${e(name)}" data-cordon="${unschedulable?'false':'true'}">${unschedulable?'恢复调度':'暂停调度'}</button><button type="button" role="menuitem" data-node-action="label" data-node="${e(name)}">管理标签</button><button type="button" role="menuitem" data-node-action="annotate" data-node="${e(name)}">管理注解</button><button type="button" role="menuitem" data-node-action="taint" data-node="${e(name)}">管理污点</button><button type="button" role="menuitem" class="danger" data-node-action="drain" data-node="${e(name)}">Drain 节点</button></div></div>`;
  }
  function pager(type, page, total, size) {
    return `<div class="resource-pager-v65 list-pager" data-list-page="${type}">${listPagerMarkup({
      total, page, size, id: type + 'ListPageSize'
    })}</div>`;
  }
  document.addEventListener('change', event => {
    const type = event.target.closest('[data-list-page]')?.dataset.listPage;
    if (type === 'node') nodePageSizeV65(event.target.value);
    if (type === 'storage') storagePageSizeV65(event.target.value);
  });
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-list-page] button');
    if (!button) return;
    const type = button.closest('[data-list-page]').dataset.listPage;
    const delta = Number(button.dataset.delta);
    if (type === 'node') nodePageChangeV65(delta);
    if (type === 'storage') storagePageChangeV65(delta);
  });

  let nodeMode = 'all';
  function filteredNodes() {
    const query = nodeSearch.trim().toLowerCase();
    const nodes = it('nodes').filter(node => {
      const status = node.spec?.unschedulable ? 'disabled' : ready(node) ? 'ready' : 'notready';
      if (nodeMode === 'status' && nodeStatus !== 'all' && nodeStatus !== status) return false;
      if (nodeMode === 'name') return containsName(node, nodeSearch);
      return !query || [node.metadata?.name, status, node.status?.nodeInfo?.kubeletVersion,
        node.status?.nodeInfo?.architecture, ...Object.entries(node.metadata?.labels || {}).flat(),
        ...(node.status?.addresses || []).map(item => item.address)]
        .some(value => String(value || '').toLowerCase().includes(query));
    });
    const total = nodes.length, pages = Math.max(1, Math.ceil(total / state.nodePageSize));
    state.nodePage = Math.min(state.nodePage, pages);
    const start = (state.nodePage - 1) * state.nodePageSize, rows = nodeRows(nodes.slice(start, start + state.nodePageSize));
    return {rows: rows || '<tr><td colspan="8" class="empty-state">没有匹配当前筛选条件的节点</td></tr>',
      total};
  }
  window.filterNodesV98 = (field,value) => {
    state.nodePage = 1;
    if (field === 'mode') {
      nodeMode = value;
      nodeStatus = 'all';
      module('clusters');
      return;
    }
    if (field === 'status') nodeStatus = value;
    else nodeSearch = value;
    const {rows,total} = filteredNodes();
    const panel = document.querySelector('.node-management-v65');
    panel.querySelector('tbody').innerHTML = rows;
    panel.querySelector('.resource-pager-v65').outerHTML = pager('node', state.nodePage, total, state.nodePageSize);
  };
  clusters = function() {
    const {rows,total} = filteredNodes();
    queueMicrotask(loadNodeMetricsV65);
    const status = nodeMode === 'status' ? `<select aria-label="节点状态" onchange="filterNodesV98('status',this.value)">
      ${[['all','全部状态'],['ready','运行中'],['notready','未就绪'],['disabled','暂停调度']].map(([key,title]) =>
        `<option value="${key}" ${key === nodeStatus ? 'selected' : ''}>${title}</option>`).join('')}</select><i></i>` : '';
    return `<div class="compact-resource-toolbar node-toolbar-v65">
      <div class="workload-combined-search"><span>检索</span><div>
        <select aria-label="检索范围" onchange="filterNodesV98('mode',this.value)">
          ${[['all','全部'],['name','名称'],['status','运行状态']].map(([key,title]) =>
            `<option value="${key}" ${key === nodeMode ? 'selected' : ''}>${title}</option>`).join('')}
        </select><i></i>${status}<input aria-label="节点关键词" value="${e(nodeSearch)}" placeholder="输入关键词检索" oninput="filterNodesV98('query',this.value)">
      </div></div><button class="action-btn" type="button" onclick="nodeSearch='';filterNodesV98('mode','all')">清空条件</button><div class="node-toolbar-summary"><span>${it('nodes').length} 个节点</span><span>${it('pods').filter(pod=>pod.status?.phase==='Running').length} 个运行 Pod</span></div></div><article class="panel node-management-panel node-management-v65"><div class="panel-head"><div><h2>节点管理</h2><p>${e(window.kubemanagerClusters?.().find(cluster => cluster.id === currentClusterId)?.name || currentClusterId)} · 容量、使用率、请求率与维护</p></div><button class="action-btn" type="button" onclick="loadNodeMetricsV65(true)">刷新指标</button></div><div class="table-wrap"><table class="resource-table node-management-table node-table-v65"><thead><tr><th>节点</th><th>状态</th><th>角色 / 版本</th><th>CPU</th><th>内存</th><th>磁盘</th><th>Pods</th><th>操作</th></tr></thead><tbody>${rows}</tbody></table></div>${pager('node', state.nodePage, total, state.nodePageSize)}</article>`;
  };
  window.nodePageResetV65 = () => { state.nodePage = 1; };
  window.nodePageChangeV65 = delta => { state.nodePage = Math.max(1, state.nodePage + Number(delta)); module('clusters'); };
  window.nodePageSizeV65 = value => { state.nodePageSize = Number(value) || 10; state.nodePage = 1; localStorage.setItem('kubemanager.nodePageSize', state.nodePageSize); module('clusters'); };

  function parseNodeMetrics(output) {
    const metrics = new Map();
    String(output || '').trim().split('\n').filter(Boolean).forEach(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 5) metrics.set(parts[0], {cpuMilli:cpuMilli(parts[1]), memoryBytes:bytes(parts[3]), cpuPercent:parts[2], memoryPercent:parts[4]});
    });
    return metrics;
  }
  async function loadNodeMetricsV65(force = false) {
    if (!force && state.metricsCluster === currentClusterId && state.metrics.size) return patchNodeMetricsV65();
    if (state.metricsLoading) return state.metricsLoading;
    const cluster = currentClusterId;
    state.metricsLoading = api('/api/metrics-snapshot').then(result => {
      if (cluster !== currentClusterId) return;
      state.metrics = parseNodeMetrics(result.nodesOutput);
      state.metricsCluster = cluster;
      patchNodeMetricsV65();
    }).catch(() => {}).finally(() => { state.metricsLoading = null; });
    return state.metricsLoading;
  }
  window.loadNodeMetricsV65 = loadNodeMetricsV65;
  function patchNodeMetricsV65() {
    document.querySelectorAll('[data-node-v65]').forEach(row => {
      const node = it('nodes').find(item => item.metadata?.name === row.dataset.nodeV65);
      if (!node) return;
      const holder = document.createElement('tbody');
      holder.innerHTML = `<tr>${nodeResourceCells(node)}</tr>`;
      ['cpu','memory','disk'].forEach((kind,index) => row.querySelector(`[data-node-v65-resource="${kind}"]`)?.replaceWith(holder.firstElementChild.children[index].cloneNode(true)));
    });
    document.querySelectorAll('[data-node-resource-state-v65]').forEach(box => renderNodeResourceState(box, box.dataset.nodeResourceStateV65));
  }

  function capacityRows(node) {
    const labels = {cpu:'CPU',memory:'内存','ephemeral-storage':'临时存储',pods:'Pod 上限'};
    return ['cpu','memory','ephemeral-storage','pods'].map(key => {
      const capacity = node.status?.capacity?.[key], allocatable = node.status?.allocatable?.[key];
      const format = key === 'cpu' ? cpuText : key === 'memory' || key === 'ephemeral-storage' ? byteText : value => String(value || '—');
      return `<div><span>${labels[key]}</span><b>${e(format(allocatable))} 可分配 / ${e(format(capacity))} 容量</b></div>`;
    }).join('');
  }
  function renderNodeResourceState(box, name) {
    const node = it('nodes').find(item => item.metadata?.name === name); if (!node || !box) return;
    const request = nodeRequests(name), metric = metricFor(name), allocCPU = cpuMilli(node.status?.allocatable?.cpu), allocMemory = bytes(node.status?.allocatable?.memory), allocDisk = bytes(node.status?.allocatable?.['ephemeral-storage']);
    const rows = [
      ['CPU', metric ? cpuText(metric.cpuMilli) : 'Metrics API 不可用', metric ? percent(metric.cpuMilli,allocCPU) : 0, cpuText(request.cpu), percent(request.cpu,allocCPU)],
      ['内存', metric ? byteText(metric.memoryBytes) : 'Metrics API 不可用', metric ? percent(metric.memoryBytes,allocMemory) : 0, byteText(request.memory), percent(request.memory,allocMemory)],
      ['临时存储', 'kubelet 未上报实时用量', 0, byteText(request.disk), percent(request.disk,allocDisk)]
    ];
    box.innerHTML = `<div class="node-resource-state-grid">${rows.map(([label,used,usedPercent,requested,requestedPercent]) => `<article><div><span>${e(label)}</span><b>${e(used)}</b></div><small>使用率 ${e(percentText(usedPercent))}</small><i class="usage"><em style="width:${Math.min(100,usedPercent)}%"></em></i><small>请求 ${e(requested)} · ${e(percentText(requestedPercent))}</small><i class="request"><em style="width:${Math.min(100,requestedPercent)}%"></em></i></article>`).join('')}</div><p class="node-metric-source">CPU/内存来自 Metrics API；容量与临时存储来自 kubelet Node Status；请求率按当前节点非终态 Pod 的 requests 计算。</p>`;
  }
  const previousNodeDetail = nodeDetail;
  nodeDetail = function(name) {
    const result = previousNodeDetail(name);
    requestAnimationFrame(() => {
      const card = [...document.querySelectorAll('.node-detail-card')].at(-1), node = it('nodes').find(item => item.metadata?.name === name);
      if (!card || !node || card.dataset.nodeV65 === 'true') return;
      card.dataset.nodeV65 = 'true';
      const capacity = [...card.querySelectorAll('.section-box')].find(box => box.querySelector('h4')?.textContent.includes('容量'));
      if (capacity) capacity.querySelector('.detail-lines').innerHTML = capacityRows(node);
      const monitor = card.querySelector('[data-node-pane="monitor"]');
      if (monitor) {
        const section = document.createElement('section'); section.className = 'section-box node-resource-state-v65'; section.innerHTML = `<h4>资源使用状态</h4><div data-node-resource-state-v65="${e(name)}"></div>`; monitor.prepend(section);
        renderNodeResourceState(section.querySelector('[data-node-resource-state-v65]'), name);
      }
      const metrics = card.querySelector('.detail-metrics');
      if (metrics && !metrics.querySelector('[data-node-disk-v65]')) metrics.insertAdjacentHTML('beforeend', `<div data-node-disk-v65><span>磁盘可分配</span><b>${e(byteText(node.status?.allocatable?.['ephemeral-storage']))}</b></div>`);
      loadNodeMetricsV65();
    });
    return result;
  };

  function storageList() {
    return storageKind === 'pvc' ? it('persistentvolumeclaims') : storageKind === 'pv' ? it('persistentvolumes') : it('storageclasses.storage.k8s.io');
  }
  function storageMatches(item) {
    const status = storageKind === 'sc' ? item.reclaimPolicy : item.status?.phase;
    const mode = state.storageFilterMode[storageKind] || 'all';
    const query = String(storageSearch || '').trim().toLowerCase();
    const values = storageKind === 'pvc'
      ? [item.metadata?.name, ns(item), item.status?.phase, item.spec?.storageClassName, item.spec?.volumeName, ...(item.spec?.accessModes || [])]
      : storageKind === 'pv'
        ? [item.metadata?.name, item.status?.phase, item.spec?.storageClassName, item.spec?.claimRef?.namespace, item.spec?.claimRef?.name, ...(item.spec?.accessModes || [])]
        : [item.metadata?.name, item.provisioner, item.reclaimPolicy, item.volumeBindingMode, ...(item.mountOptions || [])];
    const searchMatch = !query || (mode === 'name'
      ? String(item.metadata?.name || '').toLowerCase().includes(query)
      : values.some(value => String(value || '').toLowerCase().includes(query)));
    const statusMatch = mode !== 'status' || storageStatus === 'all' || status === storageStatus;
    return searchMatch && statusMatch && (storageKind !== 'pvc' || storageNamespace === 'all' || ns(item) === storageNamespace);
  }
  function storageActions(kind, namespace, name) {
    const update = kind === 'pvc' ? `openPvcUpdateV65('${e(namespace)}','${e(name)}')` : kind === 'pv' ? `openPvPolicyV56('${e(name)}')` : `openStorageClassUpdateV65('${e(name)}')`;
    const apiKind = kind === 'sc' ? 'storageclass' : kind;
    return `<div class="row-actions" data-resource-v65-actions><button type="button" onclick="${update}">更新</button><button type="button" onclick="yaml('${apiKind}','${e(namespace)}','${e(name)}')">YAML</button><button type="button" class="danger" onclick="del('${apiKind}','${e(namespace)}','${e(name)}')">删除</button></div>`;
  }
  function storageRows(items) {
    return items.map(item => {
      const name = item.metadata.name, namespace = storageKind === 'pvc' ? ns(item) : '';
      if (storageKind === 'pvc') return `<tr data-resource-v56="true"><td class="resource-name clickable-name" onclick="storageResourceDetailV56('pvc','${e(namespace)}','${e(name)}')"><b>${e(name)}</b><span>点击查看 PVC 详情</span></td><td><span class="badge info">${e(namespace)}</span></td><td>${e(item.status?.phase || 'Pending')}</td><td><b>${e(item.status?.capacity?.storage || item.spec?.resources?.requests?.storage || '—')}</b><small>申请 ${e(item.spec?.resources?.requests?.storage || '—')}</small></td><td>${e(item.spec?.storageClassName || '默认类')}<br><small>${e(item.spec?.volumeName || '动态供给 / 未绑定')}</small></td><td>${e((item.spec?.accessModes || []).join(', ') || '—')}</td><td>${storageActions('pvc',namespace,name)}</td></tr>`;
      if (storageKind === 'pv') return `<tr data-resource-v56="true"><td class="resource-name clickable-name" onclick="storageResourceDetailV56('pv','','${e(name)}')"><b>${e(name)}</b><span>点击查看 PV 详情</span></td><td>${e(item.status?.phase || 'Unknown')}</td><td>${e(item.spec?.capacity?.storage || '—')}</td><td>${e((item.spec?.accessModes || []).join(', ') || '—')}</td><td>${e(item.spec?.storageClassName || '未指定')}<br><small>${e(item.spec?.claimRef ? `${item.spec.claimRef.namespace}/${item.spec.claimRef.name}` : '未绑定 PVC')}</small></td><td>${e(item.spec?.nfs?'NFS':item.spec?.hostPath?'HostPath':item.spec?.csi?'CSI':'其他')}</td><td>${storageActions('pv','',name)}</td></tr>`;
      const isDefault = item.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' || item.metadata?.annotations?.['storageclass.beta.kubernetes.io/is-default-class'] === 'true';
      return `<tr data-resource-v56="true"><td class="resource-name clickable-name" onclick="storageResourceDetailV56('sc','','${e(name)}')"><b>${e(name)}</b><span>点击查看 StorageClass 详情</span></td><td>${e(item.provisioner || '—')}</td><td>${isDefault?'<span class="badge">默认</span>':'—'}</td><td>${item.allowVolumeExpansion?'允许':'不允许'}</td><td>${e(item.reclaimPolicy || 'Delete')}<br><small>${e(item.volumeBindingMode || 'Immediate')}</small></td><td>${e((item.mountOptions || []).join(', ') || '默认')}</td><td>${storageActions('sc','',name)}</td></tr>`;
    }).join('');
  }
  function storageSummaryCards() {
    const items = storageList();
    if (storageKind === 'pvc') {
      const namespaces = new Set(items.map(item => ns(item)).filter(Boolean));
      return cards([
        ['PVC', items.length],
        ['已绑定', items.filter(item => item.status?.phase === 'Bound').length],
        ['等待绑定', items.filter(item => item.status?.phase === 'Pending').length],
        ['命名空间', namespaces.size]
      ]);
    }
    if (storageKind === 'pv') return cards([
      ['PV', items.length],
      ['可用', items.filter(item => item.status?.phase === 'Available').length],
      ['已绑定', items.filter(item => item.status?.phase === 'Bound').length],
      ['已释放', items.filter(item => item.status?.phase === 'Released').length]
    ]);
    const isDefault = item => item.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true'
      || item.metadata?.annotations?.['storageclass.beta.kubernetes.io/is-default-class'] === 'true';
    return cards([
      ['StorageClass', items.length],
      ['默认存储类', items.filter(isDefault).length],
      ['允许扩容', items.filter(item => item.allowVolumeExpansion).length],
      ['Provisioner', new Set(items.map(item => item.provisioner).filter(Boolean)).size]
    ]);
  }
  storagePage = function() {
    const statusChoices = storageKind === 'pvc' ? ['Pending','Bound','Lost'] : storageKind === 'pv' ? ['Available','Bound','Released','Failed'] : ['Delete','Retain','Recycle'];
    if (!['all', ...statusChoices].includes(storageStatus)) storageStatus = 'all';
    const all = storageList(), filtered = all.filter(storageMatches), size = state.storagePageSize, total = filtered.length, pages = Math.max(1,Math.ceil(total/size));
    state.storagePage[storageKind] = Math.min(state.storagePage[storageKind] || 1,pages);
    const page = state.storagePage[storageKind], items = filtered.slice((page-1)*size,page*size), title = storageKind==='pvc'?'PVC':storageKind==='pv'?'PV':'StorageClass';
    const mode = state.storageFilterMode[storageKind] || 'all';
    const namespaceFilter = storageKind === 'pvc' ? `<label class="resource-filter storage-namespace-filter-v74"><span>命名空间</span><select onchange="storageNamespace=this.value;storagePageResetV65();module('storage')">${namespaceOptions(storageNamespace)}</select></label>` : '';
    const statusControl = storageKind === 'sc'
      ? `<select aria-label="回收策略" onchange="storageStatus=this.value;storagePageResetV65();module('storage')"><option value="all">全部策略</option>${statusChoices.map(value=>`<option ${storageStatus===value?'selected':''}>${value}</option>`).join('')}</select>`
      : `<select aria-label="资源状态" onchange="storageStatus=this.value;storagePageResetV65();module('storage')"><option value="all">全部状态</option>${statusChoices.map(value=>`<option ${storageStatus===value?'selected':''}>${value}</option>`).join('')}</select>`;
    const searchInput = `<input value="${e(storageSearch)}" placeholder="${mode==='name'?'按名称模糊匹配':mode==='status'?'继续输入关键字缩小结果':'输入关键字，默认检索全部字段'}" oninput="storageSearchInputV76(this,event)" oncompositionend="storageSearchInputV76(this,event,true)">`;
    const searchControl = mode === 'status' ? `${statusControl}<i></i>${searchInput}` : searchInput;
    const searchFilter = `<label class="resource-search workload-combined-search storage-combined-search-v74 ${mode==='status'?'storage-status-search-v76':''}"><span>检索</span><div><select aria-label="检索类型" onchange="setStorageFilterModeV74(this.value)"><option value="all" ${mode==='all'?'selected':''}>全部</option><option value="name" ${mode==='name'?'selected':''}>名称</option><option value="status" ${mode==='status'?'selected':''}>${storageKind==='sc'?'回收策略':'状态'}</option></select><i></i>${searchControl}</div></label>`;
    const headers = storageKind === 'pvc' ? ['名称','命名空间','状态','容量','StorageClass / Volume','访问模式','操作'] : storageKind === 'pv' ? ['名称','状态','容量','访问模式','StorageClass / PVC','来源','操作'] : ['名称','Provisioner','默认类','卷扩容','回收 / 绑定','挂载选项','操作'];
    return `${storageSummaryCards()}<div class="compact-resource-toolbar storage-toolbar-v65 ${storageKind==='pvc'?'storage-toolbar-pvc-v74':''}">${namespaceFilter}${searchFilter}</div><article class="panel storage-panel-v65"><div class="table-wrap"><table class="resource-table storage-table-v65"><thead><tr>${headers.map(value=>`<th>${value}</th>`).join('')}</tr></thead><tbody>${storageRows(items)||`<tr><td colspan="${headers.length}" class="empty-state">没有匹配当前条件的 ${title}</td></tr>`}</tbody></table></div>${pager('storage',page,total,size)}</article>`;
  };
  window.setStorageFilterModeV74 = value => {
    state.storageFilterMode[storageKind] = ['all','name','status'].includes(value) ? value : 'all';
    if (state.storageFilterMode[storageKind] !== 'status') storageStatus = 'all';
    state.storagePage[storageKind] = 1;
    module('storage');
  };
  window.storageSearchInputV76 = (input, event, compositionEnded = false) => {
    storageSearch = input.value;
    if (event?.isComposing && !compositionEnded) return;
    clearTimeout(storageSearchTimerV76);
    const caret = input.selectionStart;
    storageSearchTimerV76 = setTimeout(() => {
      storagePageResetV65();
      module('storage');
      requestAnimationFrame(() => {
        const next = document.querySelector('#moduleView .storage-combined-search-v74 input');
        if (!next) return;
        next.focus({preventScroll:true});
        if (Number.isInteger(caret)) next.setSelectionRange(caret, caret);
      });
    }, compositionEnded ? 0 : 140);
  };
  window.storagePageResetV65 = () => { state.storagePage[storageKind] = 1; };
  window.storagePageChangeV65 = delta => { state.storagePage[storageKind] = Math.max(1,(state.storagePage[storageKind]||1)+Number(delta)); module('storage'); };
  window.storagePageSizeV65 = value => { state.storagePageSize=Number(value)||10; state.storagePage[storageKind]=1; localStorage.setItem('kubemanager.storagePageSize',state.storagePageSize); module('storage'); };

  function clean(source) {
    const object = structuredClone(source); delete object.status;
    if (object.metadata) serverMetadata.forEach(key => delete object.metadata[key]);
    return object;
  }
  function applyObject(object) { return api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:JSON.stringify(object)}); }
  function updateModal({title,subtitle,body,save}) {
    const modal=document.createElement('div'); modal.className='manage-modal'; modal.innerHTML=`<div class="manage-card storage-update-v65"><div class="manage-head"><div><h2>${e(title)}</h2><p>${e(subtitle)}</p></div><button class="close" type="button">×</button></div>${body}<div class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action save" type="button">校验并更新</button></div></div>`; document.body.append(modal);
    const close=()=>modal.remove(); modal.querySelectorAll('.close').forEach(button=>button.onclick=close); modal.onmousedown=event=>{if(event.target===modal)close()}; modal.querySelector('.save').onclick=async event=>{const error=modal.querySelector('.form-error');event.currentTarget.disabled=true;try{await save(modal);close();await load(false);toast('存储资源已更新')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');event.currentTarget.disabled=false}};
  }
  window.openPvcUpdateV65 = function(namespace,name) {
    const source=it('persistentvolumeclaims').find(item=>ns(item)===namespace&&item.metadata?.name===name); if(!source)return toast('PVC 已不存在'); const current=source.spec?.resources?.requests?.storage||source.status?.capacity?.storage||'';
    updateModal({title:`更新 PVC · ${name}`,subtitle:`${namespace} · Kubernetes 仅允许扩容存储请求`,body:`<div class="immutable-note">StorageClass、访问模式、绑定卷等字段创建后不可通过此表单修改。</div><div class="form-grid"><label class="full">申请容量<input id="storageV65Size" value="${e(humanSize(current))}" placeholder="例如 20Gi"></label></div>`,save:async modal=>{const value=modal.querySelector('#storageV65Size').value.trim();if(!value)throw Error('申请容量不能为空');if(bytes(value)<bytes(current))throw Error(`PVC 不能缩容，当前申请容量为 ${humanSize(current)}`);const object=clean(source);object.spec.resources=object.spec.resources||{};object.spec.resources.requests={...(object.spec.resources.requests||{}),storage:value};await applyObject(object)}});
  };
  window.openStorageClassUpdateV65 = function(name) {
    const source=it('storageclasses.storage.k8s.io').find(item=>item.metadata?.name===name);if(!source)return toast('StorageClass 已不存在');const isDefault=source.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class']==='true'||source.metadata?.annotations?.['storageclass.beta.kubernetes.io/is-default-class']==='true';
    updateModal({title:`更新 StorageClass · ${name}`,subtitle:'仅开放 Kubernetes 允许变更的默认类注解与卷扩容开关',body:`<div class="immutable-note">Provisioner、参数、回收策略和绑定模式创建后不可变更。</div><div class="storage-update-options"><label><input id="storageV65Default" type="checkbox" ${isDefault?'checked':''}> 设为默认 StorageClass</label><label><input id="storageV65Expansion" type="checkbox" ${source.allowVolumeExpansion?'checked':''}> 允许卷扩容</label></div>`,save:async modal=>{const makeDefault=modal.querySelector('#storageV65Default').checked, allow=modal.querySelector('#storageV65Expansion').checked, classes=it('storageclasses.storage.k8s.io'), affected=makeDefault?classes.filter(item=>item.metadata.name===name||item.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class']==='true'):[source];for(const item of affected){const object=clean(item);object.metadata.annotations={...(object.metadata.annotations||{}),'storageclass.kubernetes.io/is-default-class':String(makeDefault&&item.metadata.name===name)};if(item.metadata.name===name)object.allowVolumeExpansion=allow;await applyObject(object)}}});
  };
})();
