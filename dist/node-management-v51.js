/* Unified node list and detail management. Loaded after the legacy node layers. */
(() => {
  let clusterPane = sessionStorage.getItem('kubemanager.clusterPane') === 'nodes' ? 'nodes' : 'inventory';
  const nodeByName = name => it('nodes').find(node => node.metadata?.name === name);
  const nodePods = name => it('pods').filter(pod => pod.spec?.nodeName === name);
  const nodeReady = node => (node.status?.conditions || []).some(condition => condition.type === 'Ready' && condition.status === 'True');
  const nodeRole = node => node.metadata?.labels?.['node-role.kubernetes.io/control-plane'] !== undefined ? 'control-plane' : 'worker';
  const keyValueRows = values => Object.entries(values || {}).sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `<div><b>${e(key)}</b><span>${e(value)}</span></div>`).join('') || '<div class="node-empty-value">无</div>';

  function labelTooltip(node) {
    const labels = Object.entries(node.metadata?.labels || {}).sort(([left], [right]) => left.localeCompare(right));
    return `<span class="node-label-tooltip" tabindex="0"><span class="badge info node-label-trigger">${labels.length} labels</span><span class="node-label-popover" role="tooltip"><b>节点标签 · ${labels.length} 项</b><span>${labels.map(([key, value]) => `<code><strong>${e(key)}</strong><em>${e(value)}</em></code>`).join('') || '<i>暂无标签</i>'}</span></span></span>`;
  }

  function nodeMenu(name, unschedulable, placement = 'row') {
    return `<div class="node-manage-menu ${placement === 'detail' ? 'node-detail-manage-menu' : ''}"><button type="button" class="node-manage-trigger" aria-haspopup="menu" aria-expanded="false">管理 <i>⌄</i></button><div class="node-manage-popover" role="menu"><button type="button" role="menuitem" data-node-action="schedule" data-node="${e(name)}" data-cordon="${unschedulable ? 'false' : 'true'}">${unschedulable ? '恢复调度' : '暂停调度'}<small>${unschedulable ? '允许新 Pod 调度' : 'Cordon 节点'}</small></button><button type="button" role="menuitem" data-node-action="label" data-node="${e(name)}">管理标签</button><button type="button" role="menuitem" data-node-action="annotate" data-node="${e(name)}">管理注解</button><button type="button" role="menuitem" data-node-action="taint" data-node="${e(name)}">管理污点</button>${placement === 'detail' ? `<button type="button" role="menuitem" data-node-action="diagnose" data-node="${e(name)}">资源诊断</button><button type="button" role="menuitem" data-node-action="yaml" data-node="${e(name)}">高级 YAML</button>` : ''}<button type="button" role="menuitem" class="danger" data-node-action="drain" data-node="${e(name)}">Drain 节点<small>驱逐可驱逐 Pod</small></button></div></div>`;
  }

  function clusterRows(catalog) {
    return catalog.map(cluster => `<tr class="${cluster.id === currentClusterId ? 'current-cluster-row' : ''}"><td class="resource-name"><b><i class="cluster-live-dot ${cluster.status === 'connected' ? '' : 'offline'}"></i>${e(cluster.name)}</b><span>${e(cluster.environment || '未分组')} · ${e(cluster.id)}</span></td><td>${badge(cluster.status === 'connected', cluster.status === 'connected' ? '已连接' : '不可用')}</td><td>${e(cluster.context || '—')}</td><td>${cluster.readyNodes ?? 0} / ${cluster.nodes ?? 0} Ready</td><td>${e(cluster.source || '—')}</td><td>${cluster.lastSeen ? e(new Date(cluster.lastSeen).toLocaleTimeString()) : '—'}</td><td><div class="row-actions"><button ${cluster.id === currentClusterId ? 'disabled' : ''} onclick="kubemanagerSelectCluster('${e(cluster.id)}')">${cluster.id === currentClusterId ? '当前集群' : '切换'}</button></div></td></tr>`).join('');
  }

  function nodeRows(nodes, pods) {
    return nodes.map(node => {
      const name = node.metadata.name;
      const ready = nodeReady(node);
      const taints = node.spec?.taints || [];
      const podCount = pods.filter(pod => pod.spec?.nodeName === name).length;
      return `<tr><td class="resource-name clickable-name" onclick="nodeDetail('${e(name)}')"><b>${e(name)}</b><span>${e(node.status?.nodeInfo?.architecture || '—')} · ${e(node.status?.nodeInfo?.containerRuntimeVersion || '—')}</span></td><td>${badge(ready, ready ? (node.spec?.unschedulable ? 'Ready · SchedulingDisabled' : 'Ready') : 'NotReady')}</td><td>${e(nodeRole(node))}<br><small>${e(node.status?.nodeInfo?.kubeletVersion || '—')}</small></td><td>${labelTooltip(node)}</td><td><div class="node-taint-summary">${taints.length ? taints.map(taint => `<span class="badge warning">${e(taint.key)}${taint.value ? `=${e(taint.value)}` : ''}:${e(taint.effect || '—')}</span>`).join('') : '—'}</div></td><td>${podCount}</td><td class="node-management-cell">${nodeMenu(name, node.spec?.unschedulable === true)}</td></tr>`;
    }).join('');
  }

  clusters = function() {
    const nodes = it('nodes');
    const pods = it('pods');
    const catalog = window.kubemanagerClusters?.() || [];
    const connected = catalog.filter(cluster => cluster.status === 'connected').length;
    const filtered = nodes.filter(node => {
      const state = node.spec?.unschedulable ? 'disabled' : nodeReady(node) ? 'ready' : 'notready';
      return containsName(node, nodeSearch) && (nodeStatus === 'all' || nodeStatus === state);
    });
    const inventoryRows = clusterRows(catalog);
    const rows = nodeRows(filtered, pods);
    return cards([['已注册集群', catalog.length], ['连接正常', connected], ['当前集群节点', nodes.length], ['运行 Pods', pods.filter(pod => pod.status?.phase === 'Running').length]]) + `<div class="cluster-page-tabs"><button class="${clusterPane === 'inventory' ? 'on' : ''}" data-cluster-pane="inventory">集群列表</button><button class="${clusterPane === 'nodes' ? 'on' : ''}" data-cluster-pane="nodes">节点管理</button></div><section data-cluster-panel="inventory" class="${clusterPane === 'inventory' ? '' : 'hidden'}"><article class="panel"><div class="panel-head"><div><h2>集群资产</h2><p>连接状态、运行环境与最近心跳</p></div><button class="action-btn" onclick="kubemanagerRefreshClusters().then(()=>module('clusters'))">刷新状态</button></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>集群</th><th>连接状态</th><th>Kubernetes 上下文</th><th>节点</th><th>凭据来源</th><th>最近心跳</th><th>操作</th></tr></thead><tbody>${inventoryRows || '<tr><td colspan="7" class="empty-state">正在读取集群信息…</td></tr>'}</tbody></table></div></article></section><section data-cluster-panel="nodes" class="${clusterPane === 'nodes' ? '' : 'hidden'}">${filterBar([searchInput(nodeSearch, "nodeSearch=this.value;module('clusters')"), selectFilter('节点状态', nodeStatus, "nodeStatus=this.value;module('clusters')", [['all', '全部状态'], ['ready', 'Ready'], ['notready', 'NotReady'], ['disabled', '暂停调度']])])}<article class="panel node-management-panel"><div class="panel-head"><div><h2>节点管理</h2><p>${e(catalog.find(cluster => cluster.id === currentClusterId)?.name || currentClusterId)} · 详情、调度与维护</p></div></div><div class="table-wrap"><table class="resource-table node-management-table"><thead><tr><th>节点</th><th>状态</th><th>角色 / 版本</th><th>标签</th><th>污点</th><th>Pods</th><th>操作</th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="empty-state">没有匹配当前筛选条件的节点</td></tr>'}</tbody></table></div></article></section>`;
  };

  function closeNodeDetail() {
    document.querySelector('.node-detail-overlay')?.remove();
  }

  function placeFloating(owner, popover, align = 'right') {
    if (!owner || !popover) return;
    const rect = owner.getBoundingClientRect();
    popover.style.position = 'fixed';
    popover.style.right = 'auto';
    const width = Math.min(popover.offsetWidth || 240, window.innerWidth - 20);
    const preferredLeft = align === 'left' ? rect.left : rect.right - width;
    popover.style.left = `${Math.max(10, Math.min(preferredLeft, window.innerWidth - width - 10))}px`;
    requestAnimationFrame(() => {
      if (!popover.isConnected) return;
      const height = Math.min(popover.offsetHeight || 220, window.innerHeight - 20);
      const below = rect.bottom + 6;
      const top = below + height <= window.innerHeight - 10 ? below : Math.max(10, rect.top - height - 6);
      popover.style.top = `${top}px`;
    });
  }

  function runNodeMenuAction(action, name, cordon) {
    document.querySelector('.node-detail-overlay')?.classList.add('operation-context-parent');
    if (action === 'schedule') return nodeSchedule(name, cordon === 'true');
    if (action === 'label') return nodeMeta(name, 'label');
    if (action === 'annotate') return nodeMeta(name, 'annotate');
    if (action === 'taint') return nodeTaint(name);
    if (action === 'drain') return nodeDrain(name);
    if (action === 'diagnose') return resourceDescribe('node', '', name);
    if (action === 'yaml') return yaml('node', 'default', name);
  }

  async function loadNodeMetric(modal, name) {
    const targets = {
      cpu: modal.querySelectorAll('[data-node-cpu]'),
      memory: modal.querySelectorAll('[data-node-memory]')
    };
    try {
      const metric = await api(`/api/node-metrics?name=${encodeURIComponent(name)}`);
      if (!modal.isConnected) return;
      const parts = String(metric.output || '').trim().split(/\s+/);
      const cpu = `${parts[1] || '—'}${parts[2] ? ` · ${parts[2]}` : ''}`;
      const memory = `${parts[3] || '—'}${parts[4] ? ` · ${parts[4]}` : ''}`;
      targets.cpu.forEach(target => { target.textContent = cpu; });
      targets.memory.forEach(target => { target.textContent = memory; });
    } catch (_) {
      if (!modal.isConnected) return;
      [...targets.cpu, ...targets.memory].flat().forEach(target => { target.textContent = 'metrics-server 不可用'; });
    }
  }

  async function loadNodeEvents(box, name) {
    box.innerHTML = '<div class="empty-state compact">正在读取节点事件…</div>';
    try {
      const result = await api('/api/events?scope=all');
      const events = (result.items || []).filter(item => item.involvedObject?.kind === 'Node' && item.involvedObject?.name === name).sort((left, right) => String(right.lastTimestamp || right.eventTime || '').localeCompare(String(left.lastTimestamp || left.eventTime || ''))).slice(0, 30);
      if (!box.isConnected) return;
      box.innerHTML = events.length ? `<div class="event-list">${events.map(item => `<div class="event-item ${item.type === 'Warning' ? 'warning' : ''}"><span>${e(item.type || 'Normal')}</span><b>${e(item.reason || 'Event')}</b><p>${e(item.message || '')}</p><time>${e(item.lastTimestamp || item.eventTime || item.metadata?.creationTimestamp || '—')}</time></div>`).join('')}</div>` : '<div class="empty-state compact">暂无节点事件</div>';
    } catch (cause) {
      if (box.isConnected) box.innerHTML = `<div class="metrics-unavailable">事件读取失败：${e(cause.message)}</div>`;
    }
  }

  window.openNodePod = function(namespace, name) {
    document.querySelector('.node-detail-overlay')?.classList.add('operation-context-parent');
    podDetail(namespace, name);
  };

  nodeDetail = function(name) {
    const node = nodeByName(name);
    if (!node) return toast('节点已不存在');
    const pods = nodePods(name);
    const readyCondition = (node.status?.conditions || []).find(condition => condition.type === 'Ready');
    const modal = document.createElement('div');
    modal.className = 'manage-modal node-detail-overlay';
    modal.innerHTML = `<div class="manage-card service-detail-card node-detail-card"><div class="manage-head"><div><h2>${e(name)}</h2><p>${e(nodeRole(node))} · ${e(node.status?.nodeInfo?.kubeletVersion || '—')}</p></div>${nodeMenu(name, node.spec?.unschedulable === true, 'detail')}<button class="close" type="button" aria-label="关闭">×</button></div><div class="detail-metrics"><div><span>CPU 使用</span><b data-node-cpu>读取中…</b></div><div><span>内存使用</span><b data-node-memory>读取中…</b></div><div><span>运行 Pods</span><b>${pods.length}</b></div><div><span>节点状态</span><b>${e(readyCondition?.status === 'True' ? (node.spec?.unschedulable ? 'Ready · SchedulingDisabled' : 'Ready') : 'NotReady')}</b></div></div><div class="detail-tabs"><button class="on" data-node-tab="overview">概览</button><button data-node-tab="monitor">监控</button><button data-node-tab="pods">Pods</button><button data-node-tab="events">事件</button></div><div class="detail-pane" data-node-pane="overview"><div class="detail-grid"><section class="section-box"><h4>容量 / 可分配</h4><div class="detail-lines">${Object.entries(node.status?.capacity || {}).map(([key, value]) => `<div><span>${e(key)}</span><b>${e(value)} / ${e(node.status?.allocatable?.[key] || '—')}</b></div>`).join('')}</div></section><section class="section-box"><h4>系统信息</h4><div class="detail-lines"><div><span>Kubelet</span><b>${e(node.status?.nodeInfo?.kubeletVersion || '—')}</b></div><div><span>容器运行时</span><b>${e(node.status?.nodeInfo?.containerRuntimeVersion || '—')}</b></div><div><span>OS / 架构</span><b>${e(node.status?.nodeInfo?.operatingSystem || '—')} / ${e(node.status?.nodeInfo?.architecture || '—')}</b></div><div><span>调度</span><b>${node.spec?.unschedulable ? '已暂停' : '可调度'}</b></div></div></section></div><div class="detail-grid"><section class="section-box"><h4>标签</h4><div class="node-detail-kv">${keyValueRows(node.metadata?.labels)}</div></section><section class="section-box"><h4>注解</h4><div class="node-detail-kv">${keyValueRows(node.metadata?.annotations)}</div></section></div><section class="section-box"><h4>污点</h4><div class="node-detail-taints">${(node.spec?.taints || []).map(taint => `<span class="badge warning">${e(taint.key)}${taint.value ? `=${e(taint.value)}` : ''}:${e(taint.effect || '—')}</span>`).join('') || '无'}</div></section></div><div class="detail-pane hidden" data-node-pane="monitor"><div class="detail-grid"><section class="section-box"><h4>实时用量</h4><div class="detail-lines"><div><span>CPU</span><b data-node-cpu>读取中…</b></div><div><span>内存</span><b data-node-memory>读取中…</b></div></div></section><section class="section-box"><h4>节点条件</h4><div class="node-condition-list">${(node.status?.conditions || []).map(condition => `<div class="node-condition ${condition.status === 'True' ? 'on' : ''}"><span>${e(condition.type)}</span><b>${e(condition.status)}</b><small>${e(condition.reason || '—')}</small></div>`).join('')}</div></section></div></div><div class="detail-pane hidden" data-node-pane="pods"><div class="table-wrap"><table class="resource-table"><thead><tr><th>Pod</th><th>命名空间</th><th>状态</th><th>Pod IP</th><th>操作</th></tr></thead><tbody>${pods.map(pod => `<tr><td><button class="pod-name-link" type="button" onclick="openNodePod('${e(ns(pod))}','${e(pod.metadata.name)}')">${e(pod.metadata.name)}</button></td><td><span class="badge info">${e(ns(pod))}</span></td><td>${badge(pod.status?.phase === 'Running', pod.status?.phase || 'Unknown')}</td><td>${e(pod.status?.podIP || '—')}</td><td><div class="row-actions"><button onclick="podLogsV3('${e(ns(pod))}','${e(pod.metadata.name)}')">日志</button>${pod.status?.phase === 'Running' ? `<button onclick="podTerminal('${e(ns(pod))}','${e(pod.metadata.name)}')">终端</button>` : ''}</div></td></tr>`).join('') || '<tr><td colspan="5" class="empty-state">节点上暂无 Pod</td></tr>'}</tbody></table></div></div><div class="detail-pane hidden" data-node-pane="events"><div class="node-events"><div class="empty-state compact">切换到本页后读取事件</div></div></div></div>`;
    document.body.append(modal);
    modal.querySelector('.close').onclick = () => modal.remove();
    modal.addEventListener('mousedown', event => { if (event.target === modal) modal.remove(); });
    modal.querySelectorAll('[data-node-tab]').forEach(button => button.onclick = () => {
      modal.querySelectorAll('[data-node-tab]').forEach(value => value.classList.toggle('on', value === button));
      modal.querySelectorAll('[data-node-pane]').forEach(value => value.classList.toggle('hidden', value.dataset.nodePane !== button.dataset.nodeTab));
      if (button.dataset.nodeTab === 'events') loadNodeEvents(modal.querySelector('.node-events'), name);
    });
    loadNodeMetric(modal, name);
  };

  function lightweightConfirm(options) {
    const modal = document.createElement('div');
    modal.className = 'manage-modal node-inline-confirm';
    modal.innerHTML = `<div class="manage-card node-inline-confirm-card"><div class="manage-head"><div><h2>${e(options.title)}</h2><p>${e(options.node)}</p></div><button type="button" class="close" aria-label="关闭">×</button></div><div class="node-confirm-target"><span>${e(options.label)}</span><code>${e(options.value)}</code></div><div class="form-error hidden"></div><div class="form-footer"><button type="button" class="action-btn cancel">取消</button><button type="button" class="action-btn danger confirm">确认删除</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    modal.querySelector('.close').onclick = close;
    modal.querySelector('.cancel').onclick = close;
    modal.addEventListener('mousedown', event => { if (event.target === modal) close(); });
    modal.querySelector('.confirm').onclick = async () => {
      const button = modal.querySelector('.confirm');
      const error = modal.querySelector('.form-error');
      button.disabled = true;
      button.textContent = '正在删除…';
      error.classList.add('hidden');
      try {
        await options.run();
        close();
        options.source?.remove();
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '确认删除';
      }
    };
  }

  removeNodeMeta = function(button, name, action, key) {
    lightweightConfirm({
      title: action === 'label' ? '删除节点标签' : '删除节点注解',
      node: name,
      label: action === 'label' ? '标签键' : '注解键',
      value: key,
      source: button.closest('.manage-modal'),
      run: () => runNode({name, action: action === 'label' ? 'remove-label' : 'remove-annotate', key}, action === 'label' ? '标签已删除' : '注解已删除')
    });
  };

  removeNodeTaint = function(button, name, key, effect) {
    lightweightConfirm({
      title: '删除节点污点',
      node: name,
      label: '污点',
      value: `${key}:${effect}`,
      source: button.closest('.manage-modal'),
      run: () => runNode({name, action: 'remove-taint', key, effect}, '节点污点已删除')
    });
  };

  document.addEventListener('click', event => {
    const pane = event.target.closest('[data-cluster-pane]');
    if (pane) {
      clusterPane = pane.dataset.clusterPane;
      sessionStorage.setItem('kubemanager.clusterPane', clusterPane);
    }
    const trigger = event.target.closest('.node-manage-trigger');
    if (trigger) {
      event.preventDefault();
      event.stopPropagation();
      const menu = trigger.closest('.node-manage-menu');
      document.querySelectorAll('.node-manage-menu.open').forEach(value => { if (value !== menu) value.classList.remove('open'); });
      menu.classList.toggle('open');
      trigger.setAttribute('aria-expanded', String(menu.classList.contains('open')));
      if (menu.classList.contains('open')) placeFloating(menu, menu.querySelector('.node-manage-popover'));
      return;
    }
    const action = event.target.closest('[data-node-action]');
    if (action) {
      event.preventDefault();
      event.stopPropagation();
      action.closest('.node-manage-menu')?.classList.remove('open');
      runNodeMenuAction(action.dataset.nodeAction, action.dataset.node, action.dataset.cordon);
      return;
    }
    document.querySelectorAll('.node-manage-menu.open').forEach(menu => menu.classList.remove('open'));
  });

  document.addEventListener('pointerover', event => {
    const label = event.target.closest('.node-label-tooltip');
    if (label) placeFloating(label, label.querySelector('.node-label-popover'), 'left');
    const menu = event.target.closest('.node-manage-menu');
    if (menu) placeFloating(menu, menu.querySelector('.node-manage-popover'));
  });

  document.addEventListener('focusin', event => {
    const label = event.target.closest('.node-label-tooltip');
    if (label) placeFloating(label, label.querySelector('.node-label-popover'), 'left');
    const menu = event.target.closest('.node-manage-menu');
    if (menu) placeFloating(menu, menu.querySelector('.node-manage-popover'));
  });

  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = document.querySelector('.node-manage-menu.open');
    if (open) {
      open.classList.remove('open');
      open.querySelector('.node-manage-trigger')?.focus();
      return;
    }
    document.querySelector('.node-inline-confirm')?.remove();
  });
})();
