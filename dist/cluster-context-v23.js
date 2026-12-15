(() => {
  let catalog = [];
  let catalogGeneration = 0;
  const selector = document.querySelector('#globalCluster');
  const contextBox = document.querySelector('#clusterContext');
  const environment = document.querySelector('#clusterEnvironment');
  const trigger = document.querySelector('#clusterSwitchTrigger');
  const triggerName = document.querySelector('#clusterSwitchName');
  const triggerReady = document.querySelector('#clusterSwitchReady');

  const updateURL = id => {
    const url = new URL(location.href);
    url.searchParams.set('cluster', id);
    history.replaceState(history.state, '', url);
  };
  const currentName = id => catalog.find(cluster => cluster.id === id)?.name || id;
  const clusterStatusText = cluster => cluster?.status === 'connected' ? '运行中' : '连接异常';
  const readyText = cluster => cluster ? `${cluster.readyNodes || 0}/${cluster.nodes || 0} Ready` : '正在读取';

  function renderTrigger(cluster) {
    const available = Boolean(cluster);
    if (triggerName) triggerName.textContent = cluster?.name || '暂无可用集群';
    if (triggerReady) triggerReady.textContent = cluster ? readyText(cluster) : '请刷新集群列表';
    if (environment) environment.textContent = cluster?.environment || (available ? '未分组' : '—');
    if (trigger) {
      trigger.disabled = !available;
      trigger.classList.toggle('unavailable', !available || cluster.status !== 'connected');
      trigger.setAttribute('aria-label', cluster ? `切换集群，当前为 ${cluster.name}` : '没有可用集群');
    }
  }

  const applyCluster = cluster => {
    if (!cluster) {
      renderTrigger(null);
      return;
    }
    contextBox?.classList.toggle('unavailable', cluster.status !== 'connected');
    contextBox.title = `${cluster.name}\n上下文：${cluster.context}\n节点：${readyText(cluster)}\n凭据来源：${cluster.source}`;
    document.documentElement.dataset.cluster = cluster.id;
    renderTrigger(cluster);
  };

  const setConnectionState = (state, message) => {
    const indicator = document.querySelector('.online');
    if (!indicator) return;
    indicator.classList.toggle('loading', state === 'loading');
    indicator.classList.toggle('warning', state === 'failed');
    indicator.innerHTML = `<i></i>${e(message)}`;
  };

  const renderSwitchState = (cluster, state, message) => {
    document.querySelectorAll('.metrics article strong').forEach(value => { value.textContent = '—'; });
    const rows = document.querySelector('#clusterRows');
    if (rows) rows.innerHTML = '';
    const clusterStatus = document.querySelector('.cluster-panel .panel-head p');
    if (clusterStatus) clusterStatus.textContent = state === 'loading' ? `正在读取 ${currentName(cluster)} 的节点…` : `${currentName(cluster)} 的资源读取失败`;
    if (view === 'overview') {
      const strip = document.querySelector('.status-strip');
      if (strip) {
        strip.classList.toggle('warning', state === 'failed');
        const title = strip.querySelector('b');
        const detail = strip.querySelector('span');
        if (title) title.textContent = state === 'loading' ? '正在切换集群' : '集群切换失败';
        if (detail) detail.textContent = message;
      }
      return;
    }
    const moduleView = document.querySelector('#moduleView');
    if (!moduleView) return;
    moduleView.classList.remove('hidden');
    moduleView.innerHTML = `<article class="panel empty-state cluster-switch-state ${state}"><b>${state === 'loading' ? '正在切换集群' : '无法读取目标集群'}</b><span>${e(message)}</span>${state === 'failed' ? '<button class="action-btn primary-action" type="button" onclick="kubemanagerRetryCluster()">重新读取</button>' : ''}</article>`;
  };

  const invalidateClusterState = (previous, id) => {
    data = {};
    window.kubemanagerForwardSessions = [];
    const rbac = window.kubemanagerRbacState;
    if (rbac) {
      rbac.generation += 1;
      rbac.cluster = '';
      rbac.loaded = false;
    }
    window.dispatchEvent(new CustomEvent('kubemanager:clusterchange', {detail:{previous, id}}));
  };

  async function switchCluster(id) {
    const target = catalog.find(cluster => cluster.id === id);
    if (!target) {
      if (selector) selector.value = currentClusterId;
      toast('目标集群已不存在，请刷新集群列表');
      return false;
    }
    if (id === currentClusterId) return true;
    const previous = currentClusterId;
    currentClusterId = id;
    localStorage.setItem('kubemanager.cluster', id);
    updateURL(id);
    applyCluster(target);
    if (selector) selector.value = id;
    document.querySelectorAll('.manage-modal').forEach(node => node.remove());
    document.querySelectorAll('.drawer.open').forEach(node => node.classList.remove('open'));
    invalidateClusterState(previous, id);
    setConnectionState('loading', `正在连接 ${currentName(id)}`);
    renderSwitchState(id, 'loading', `正在读取 ${currentName(id)} 的节点、工作负载与资源`);
    toast('正在切换集群…');
    try {
      await load(false);
      if (currentClusterId !== id) return false;
      setConnectionState('ready', '系统正常');
      toast(`已切换到 ${currentName(id)}`);
      return true;
    } catch (cause) {
      if (currentClusterId !== id) return false;
      const message = cause?.name === 'AbortError' ? '请求已取消' : (cause.message || '目标集群不可用');
      setConnectionState('failed', '集群连接异常');
      renderSwitchState(id, 'failed', message);
      toast(`集群切换失败：${message}`);
      return false;
    }
  }

  function renderClusterChoices(modal) {
    const list = modal.querySelector('#clusterSwitchListV73');
    const empty = modal.querySelector('#clusterSwitchEmptyV73');
    const query = modal.querySelector('#clusterSwitchSearchV73')?.value.trim().toLowerCase() || '';
    const selected = modal.dataset.selected || currentClusterId;
    const visible = catalog.filter(cluster => [cluster.name, cluster.id, cluster.context, cluster.environment, cluster.source]
      .some(value => String(value || '').toLowerCase().includes(query)));
    if (empty) empty.hidden = visible.length > 0;
    if (!list) return;
    list.innerHTML = visible.map(cluster => {
      const checked = cluster.id === selected;
      const connected = cluster.status === 'connected';
      return `<label class="cluster-switch-option-v73${checked ? ' selected' : ''}${connected ? '' : ' unavailable'}">
        <input type="radio" name="cluster-switch-v73" value="${e(cluster.id)}" ${checked ? 'checked' : ''}>
        <span class="cluster-switch-radio-v73" aria-hidden="true"></span>
        <span class="cluster-switch-identity-v73"><b>${e(cluster.name)}</b><small>${e(cluster.id)}</small></span>
        <span class="cluster-switch-environment-v73">${e(cluster.environment || '未分组')}</span>
        <span class="cluster-switch-state-v73 ${connected ? 'connected' : 'failed'}"><i></i>${e(clusterStatusText(cluster))}</span>
        <span class="cluster-switch-meta-v73"><b>${e(readyText(cluster))}</b><small>${e(cluster.source || cluster.context || 'KubeConfig')}</small></span>
      </label>`;
    }).join('');
    list.querySelectorAll('input[type="radio"]').forEach(radio => {
      radio.onchange = () => {
        modal.dataset.selected = radio.value;
        list.querySelectorAll('.cluster-switch-option-v73').forEach(row => row.classList.toggle('selected', row.contains(radio)));
        const confirm = modal.querySelector('#clusterSwitchConfirmV73');
        if (confirm) confirm.disabled = false;
      };
    });
  }

  function closeClusterSwitcher(modal) {
    if (modal?.isConnected) modal.remove();
    trigger?.focus({preventScroll:true});
  }

  function openClusterSwitcher() {
    document.querySelector('.cluster-switch-modal-v73')?.remove();
    if (!catalog.length) {
      toast('暂无可切换的集群');
      return;
    }
    const modal = document.createElement('div');
    modal.className = 'manage-modal cluster-switch-modal-v73';
    modal.dataset.selected = currentClusterId;
    modal.innerHTML = `<section class="manage-card cluster-switch-card-v73" role="dialog" aria-modal="true" aria-labelledby="clusterSwitchTitleV73">
      <div class="manage-head"><div><h2 id="clusterSwitchTitleV73">切换集群</h2><p>选择要管理的 Kubernetes 集群</p></div><button class="close" type="button" aria-label="关闭">×</button></div>
      <div class="cluster-switch-toolbar-v73"><label><span aria-hidden="true">⌕</span><input id="clusterSwitchSearchV73" type="search" autocomplete="off" placeholder="搜索集群名称、环境或上下文" aria-label="搜索集群"></label><button class="action-btn cluster-switch-refresh-v73" id="clusterSwitchRefreshV73" type="button" title="刷新集群列表" aria-label="刷新集群列表">↻</button></div>
      <div class="cluster-switch-list-v73" id="clusterSwitchListV73" role="radiogroup" aria-label="集群列表"></div>
      <div class="empty-state cluster-switch-empty-v73" id="clusterSwitchEmptyV73" hidden>没有匹配的集群</div>
      <div class="form-footer"><button class="action-btn" id="clusterSwitchCancelV73" type="button">取消</button><button class="action-btn primary-action" id="clusterSwitchConfirmV73" type="button">确定</button></div>
    </section>`;
    document.body.append(modal);
    renderClusterChoices(modal);
    const close = () => closeClusterSwitcher(modal);
    modal.querySelector('.close').onclick = close;
    modal.querySelector('#clusterSwitchCancelV73').onclick = close;
    modal.onclick = event => { if (event.target === modal) close(); };
    modal.querySelector('#clusterSwitchSearchV73').oninput = () => renderClusterChoices(modal);
    modal.querySelector('#clusterSwitchRefreshV73').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      button.classList.add('loading');
      await init(true);
      modal.dataset.selected = catalog.some(cluster => cluster.id === modal.dataset.selected) ? modal.dataset.selected : currentClusterId;
      renderClusterChoices(modal);
      button.disabled = false;
      button.classList.remove('loading');
    };
    modal.querySelector('#clusterSwitchConfirmV73').onclick = async event => {
      const id = modal.dataset.selected;
      if (!id) return;
      event.currentTarget.disabled = true;
      if (id === currentClusterId) {
        close();
        return;
      }
      await switchCluster(id);
    };
    requestAnimationFrame(() => modal.querySelector('#clusterSwitchSearchV73')?.focus({preventScroll:true}));
  }

  async function init(force = false) {
    if (!window.kubemanagerCurrentUser) return catalog.slice();
    const generation = ++catalogGeneration;
    try {
      const response = await fetch(force === true ? '/api/clusters?refresh=1' : '/api/clusters', {headers:{'X-Kubemanager-Cluster':currentClusterId}});
      const result = await response.json();
      if (response.status === 401) window.dispatchEvent(new CustomEvent('kubemanager:authrequired'));
      if (!response.ok) throw Error(result.error || '集群列表读取失败');
      if (generation !== catalogGeneration) return catalog.slice();
      catalog = Array.isArray(result) ? result : [];
      const previous = currentClusterId;
      if (!catalog.some(cluster => cluster.id === currentClusterId)) currentClusterId = catalog[0]?.id || 'in-cluster';
      localStorage.setItem('kubemanager.cluster', currentClusterId);
      updateURL(currentClusterId);
      if (selector) {
        selector.innerHTML = catalog.map(cluster => `<option value="${e(cluster.id)}" ${cluster.id === currentClusterId ? 'selected' : ''}>${e(cluster.name)} · ${readyText(cluster)}</option>`).join('') || '<option>没有可用集群</option>';
        selector.disabled = catalog.length < 2;
        selector.onchange = () => switchCluster(selector.value);
      }
      applyCluster(catalog.find(cluster => cluster.id === currentClusterId));
      if (previous !== currentClusterId) {
        const id = currentClusterId;
        document.querySelectorAll('.manage-modal').forEach(node => node.remove());
        document.querySelectorAll('.drawer.open').forEach(node => node.classList.remove('open'));
        invalidateClusterState(previous, id);
        if (catalog.length) {
          setConnectionState('loading', `正在连接 ${currentName(id)}`);
          renderSwitchState(id, 'loading', `正在读取 ${currentName(id)} 的节点、工作负载与资源`);
          load(false).then(() => {
            if (currentClusterId === id) setConnectionState('ready', '系统正常');
          }).catch(cause => {
            if (currentClusterId !== id) return;
            setConnectionState('failed', '集群连接异常');
            renderSwitchState(id, 'failed', cause.message || '目标集群不可用');
          });
        } else {
          setConnectionState('failed', '没有可用集群');
          renderSwitchState(id, 'failed', '当前账号没有可用的集群');
        }
      }
      const modal = document.querySelector('.cluster-switch-modal-v73');
      if (modal) renderClusterChoices(modal);
      if (view === 'clusters' && !document.querySelector('[data-cluster-panel]')) module('clusters');
      return catalog.slice();
    } catch (cause) {
      if (generation !== catalogGeneration) return catalog.slice();
      contextBox?.classList.add('unavailable');
      if (selector) {
        selector.innerHTML = '<option>集群信息读取失败</option>';
        selector.disabled = true;
      }
      if (environment) environment.textContent = '不可用';
      if (contextBox) contextBox.title = cause.message;
      renderTrigger(null);
      return [];
    }
  }

  window.kubemanagerRetryCluster = () => {
    const id = currentClusterId;
    invalidateClusterState('', id);
    setConnectionState('loading', `正在连接 ${currentName(id)}`);
    renderSwitchState(id, 'loading', `正在重新读取 ${currentName(id)} 的资源`);
    return load(false).then(() => {
      if (currentClusterId === id) {
        setConnectionState('ready', '系统正常');
        toast(`已刷新 ${currentName(id)}`);
      }
    }).catch(cause => {
      if (currentClusterId === id) {
        setConnectionState('failed', '集群连接异常');
        renderSwitchState(id, 'failed', cause.message || '目标集群不可用');
      }
    });
  };
  window.kubemanagerClusters = () => catalog.slice();
  window.kubemanagerClearClusterCatalog = () => {
    catalogGeneration += 1;
    catalog = [];
    if (selector) {
      selector.innerHTML = '<option>请先登录</option>';
      selector.disabled = true;
    }
    contextBox?.classList.remove('connected', 'unavailable');
    renderTrigger(null);
    document.querySelector('.cluster-switch-modal-v73')?.remove();
  };
  window.kubemanagerSelectCluster = id => switchCluster(id);
  window.kubemanagerRefreshClusters = init;
  window.kubemanagerOpenClusterSwitch = openClusterSwitcher;
  trigger?.addEventListener('click', openClusterSwitcher);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') document.querySelector('.cluster-switch-modal-v73')?.remove();
  });
  if (window.kubemanagerCurrentUser) init();
  setInterval(() => { if (!document.hidden && window.kubemanagerCurrentUser) init(); }, 30000);
})();
