(() => {
  document.body.classList.add('plugin-state-pending');
  let items = [];
  let loadedFor = '';
  let generation = 0;
  let loading = false;
  const saving = new Set();
  let lastAttempt = 0;
  const previousAdminView = adminView;
  adminView = function() {
    const base = previousAdminView();
    return base.replace('</div><section data-admin-pane="status"', '<button data-admin-tab="plugins">插件中心</button></div><section data-admin-pane="status"') + `
      <section data-admin-pane="plugins" class="hidden plugin-center">
        <div class="plugin-center-head"><div><h1>插件中心</h1><p>管理平台内置扩展</p></div><button class="action-btn" type="button" id="pluginRefresh" aria-label="刷新插件列表" title="刷新插件列表">↻</button></div>
        <div class="plugin-center-toolbar"><label class="resource-search"><span>检索</span><input id="pluginSearch" type="search" placeholder="名称或功能"></label><label class="resource-filter"><span>状态</span><select id="pluginStatus"><option value="all">全部</option><option value="enabled">已启用</option><option value="disabled">已停用</option></select></label></div>
        <div id="pluginList" class="plugin-center-list"><div class="empty-state">正在读取插件…</div></div>
      </section>`;
  };

  const plugins = {
    helm: {icon:'▱', css:'helm'},
    'cluster-console': {icon:'⌘', css:'console'},
    'multi-cluster': {icon:'⬡', css:'multicluster', tab:'clusters-admin'},
    'identity-providers': {icon:'♙', css:'identity', tab:'identity'}
  };
  const tabPlugins = new Map(Object.entries(plugins).filter(([,p]) => p.tab).map(([id,p]) => [p.tab,id]));
  const enabled = id => items.some(item => item.id === id && item.enabled === true);
  const blockedTab = tab => tabPlugins.has(tab) && !enabled(tabPlugins.get(tab));

  function applyState() {
    const wasDisabled = document.body.classList.contains('plugin-multicluster-disabled');
    for (const [id, plugin] of Object.entries(plugins)) {
      document.body.classList.toggle('plugin-' + plugin.css + '-disabled', !enabled(id));
    }
    document.body.classList.remove('plugin-state-pending');
    if (!enabled('helm') && typeof view !== 'undefined' && view === 'helm') module('overview');
    if (!enabled('multi-cluster')) document.querySelector('.cluster-switch-modal-v73')?.remove();
    if (!enabled('multi-cluster') && typeof currentClusterId !== 'undefined' && currentClusterId !== 'in-cluster') window.kubemanagerRefreshClusters?.();
    if (wasDisabled && enabled('multi-cluster')) window.kubemanagerRefreshClusters?.();
    const selected = localStorage.getItem('kubemanager.adminTab');
    if (typeof view !== 'undefined' && view === 'admin' && blockedTab(selected)) window.activateAdminPane('plugins');
  }

  function render() {
    const host = document.querySelector('#pluginList');
    if (!host) return;
    const query = (document.querySelector('#pluginSearch')?.value || '').trim().toLowerCase();
    const status = document.querySelector('#pluginStatus')?.value || 'all';
    const visible = items.filter(item => (!query || `${item.name} ${item.description} ${item.category}`.toLowerCase().includes(query)) && (status === 'all' || (item.enabled ? 'enabled' : 'disabled') === status));
    host.innerHTML = visible.length ? visible.map(item => `<article class="panel plugin-card"><div class="plugin-card-icon" aria-hidden="true">${plugins[item.id]?.icon || '◇'}</div><div class="plugin-card-main"><div class="plugin-card-title"><h2>${e(item.name)}</h2><span class="plugin-state ${item.enabled ? 'enabled' : ''}">${item.enabled ? '已启用' : '已停用'}</span></div><p>${e(item.description)}</p><small>${e(item.category)} · ${e(item.version)}${item.updatedAt ? ` · 更新于 ${e(new Date(item.updatedAt).toLocaleString())}` : ''}</small></div><div class="plugin-card-action"><span>${item.enabled ? '开启' : '关闭'}</span><label class="plugin-switch"><input type="checkbox" role="switch" data-plugin-id="${e(item.id)}" aria-label="${e(item.name)}" ${item.enabled ? 'checked' : ''}></label></div></article>`).join('') : '<div class="panel empty-state">没有符合条件的插件</div>';
  }

  async function loadPlugins() {
    const user = window.kubemanagerCurrentUser;
    if (document.hidden || loading || saving.size || !user || user.mustChangePassword || user.totpRequired) return;
    const request = ++generation;
    loading = true;
    lastAttempt = Date.now();
    try {
      const result = await api('/api/platform-plugins');
      if (request !== generation || user !== window.kubemanagerCurrentUser) return;
      if (!Array.isArray(result.items)) throw new Error('插件列表无效');
      items = result.items;
      loadedFor = String(window.kubemanagerCurrentUser?.id || window.kubemanagerCurrentUser?.username || 'session');
      const first = document.body.classList.contains('plugin-state-pending');
      applyState();
      const selected = localStorage.getItem('kubemanager.adminTab');
      if (first && view === 'admin' && tabPlugins.has(selected)) window.activateAdminPane(selected);
      render();
    } catch (error) {
      if (request !== generation || user !== window.kubemanagerCurrentUser) return;
      const host = document.querySelector('#pluginList');
      if (host) host.innerHTML = `<div class="panel empty-state">${e(error.message || '读取插件失败')}</div>`;
    } finally { if (request === generation) loading = false; }
  }

  const previousActivate = window.activateAdminPane;
  window.activateAdminPane = function(tab) {
    // Older admin wrappers call activateAdminPane() without a tab while the
    // view is being rebuilt. Keep the new tab instead of falling back to status.
    const requested = tab ?? localStorage.getItem('kubemanager.adminTab');
    if (requested === 'plugins' || tabPlugins.has(requested)) tab = requested;
    if (!items.length && tabPlugins.has(tab)) {
      loadPlugins();
      return;
    }
    if (blockedTab(tab)) tab = 'plugins';
    if (tab !== 'plugins') return previousActivate?.(tab);
    if (window.kubemanagerCurrentUser?.role !== 'admin') return previousActivate?.('status');
    localStorage.setItem('kubemanager.adminTab', 'plugins');
    document.querySelectorAll('[data-admin-tab]').forEach(button => button.classList.toggle('on', button.dataset.adminTab === 'plugins'));
    document.querySelectorAll('[data-admin-pane]').forEach(pane => pane.classList.toggle('hidden', pane.dataset.adminPane !== 'plugins'));
    document.querySelectorAll('.admin-nav-group [data-admin]').forEach(button => button.classList.toggle('active', button.dataset.admin === 'plugins'));
    render();
    loadPlugins();
  };

  const previousModule = module;
  module = function(nextView) {
    if (nextView === 'helm' && !enabled('helm')) return toast('Helm 插件已停用');
    previousModule(nextView);
    if (nextView === 'admin' && localStorage.getItem('kubemanager.adminTab') === 'plugins') requestAnimationFrame(() => window.activateAdminPane('plugins'));
  };

  const previousLoadAdmin = loadAdmin;
  loadAdmin = async function(...args) {
    await previousLoadAdmin(...args);
    if (localStorage.getItem('kubemanager.adminTab') === 'plugins') window.activateAdminPane('plugins');
  };

  const previousConsole = window.openClusterShell;
  if (previousConsole) {
    window.openClusterShell = function(...args) {
      if (!enabled('cluster-console')) return toast('集群控制台插件已停用');
      return previousConsole(...args);
    };
    window.openClusterConsole = window.openClusterShell;
  }

  const previousOpenClusterSwitch = window.kubemanagerOpenClusterSwitch;
  window.kubemanagerOpenClusterSwitch = function(...args) {
    if (!enabled('multi-cluster')) return;
    return previousOpenClusterSwitch?.(...args);
  };

  // Sidebar navigation stops propagation in the legacy router, so select the
  // plugin pane during capture before that handler rebuilds the admin view.
  document.addEventListener('click', event => {
    if (!enabled('multi-cluster') && event.target.closest('#clusterSwitchTrigger')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const pluginNav = event.target.closest('.admin-nav-group [data-admin="plugins"]');
    if (pluginNav) {
      localStorage.setItem('kubemanager.adminTab', 'plugins');
      requestAnimationFrame(() => window.activateAdminPane('plugins'));
    }
  }, true);
  document.addEventListener('click', event => {
    if (event.target.closest('#pluginRefresh')) loadPlugins();
  });
  document.addEventListener('input', event => { if (event.target.id === 'pluginSearch') render(); });
  document.addEventListener('change', async event => {
    if (event.target.id === 'pluginStatus') return render();
    const input = event.target.closest('[data-plugin-id]');
    if (!input) return;
    const id = input.dataset.pluginId;
    const user = window.kubemanagerCurrentUser;
    const original = !input.checked;
    if (saving.has(id)) { input.checked = original; return; }
    saving.add(id);
    generation++;
    loading = false;
    input.disabled = true;
    try {
      await api('/api/platform-plugins', {method:'PUT', body:JSON.stringify({id:input.dataset.pluginId, enabled:input.checked})});
      if (user !== window.kubemanagerCurrentUser) return;
      const plugin = items.find(item => item.id === id);
      if (plugin) plugin.enabled = input.checked;
      applyState();
      render();
      toast(input.checked ? '插件已启用' : '插件已停用');
    } catch (error) {
      input.checked = original;
      input.disabled = false;
      toast(error.message || '保存插件状态失败');
    } finally {
      saving.delete(id);
      if (!saving.size) loadPlugins();
    }
  });

  function resetPlugins() {
    generation++;
    loading = false;
    lastAttempt = 0;
    loadedFor = '';
    items = [];
    document.body.classList.add('plugin-state-pending');
  }
  window.addEventListener('kubemanager:logout', resetPlugins);
  window.addEventListener('kubemanager:authenticated', loadPlugins);
  loadPlugins();
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastAttempt > 30000) loadPlugins();
  });
  setInterval(() => {
    const user = window.kubemanagerCurrentUser;
    const key = String(user?.id || user?.username || '');
    if (!user) return;
    if ((key !== loadedFor && Date.now() - lastAttempt > 10000) || (key === loadedFor && Date.now() - lastAttempt > 30000)) loadPlugins();
  }, 10000);
})();
