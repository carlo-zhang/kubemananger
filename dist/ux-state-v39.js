(() => {
  const nav = document.querySelector('#nav');
  const groupedViews = {
    applications: '.app-nav-group',
    services: '.service-nav-group',
    configs: '.config-nav-group',
    rbac: '.rbac-nav-group',
    resources: '.resource-nav-group',
    storage: '.storage-nav-group',
    admin: '.admin-nav-group'
  };
  const validConfigKinds = new Set(['configmaps', 'secrets', 'validatingwebhooks', 'mutatingwebhooks']);
  const validStorageKinds = new Set(['pvc', 'pv', 'sc']);
  const validNetworkKinds = new Set(['service', 'ingress', 'ingressclass', 'gateway', 'gatewayclass', 'httproute']);
  const validWorkloadKinds = new Set(['deployments', 'statefulsets', 'daemonsets', 'jobs.batch', 'cronjobs.batch', 'replicasets', 'pods']);
  const validRbacKinds = new Set(['serviceaccounts', 'roles', 'rolebindings', 'clusterroles', 'clusterrolebindings']);
  const validAdminTabs = new Set(['status', 'users', 'roles', 'groups', 'clusters-admin', 'security', 'identity', 'branding', 'audit', 'forwards', 'shell']);
  const validClusterPanes = new Set(['inventory', 'nodes']);

  const savedConfigKind = localStorage.getItem('kubemanager.configKind');
  const savedStorageKind = localStorage.getItem('kubemanager.storageKind');
  const savedWorkloadKind = localStorage.getItem('kubemanager.workloadKind');
  if (validConfigKinds.has(savedConfigKind)) configKind = savedConfigKind;
  if (validStorageKinds.has(savedStorageKind)) storageKind = savedStorageKind;
  if (validWorkloadKinds.has(savedWorkloadKind)) workloadKind = savedWorkloadKind;

  const groupOpenKey = nextView => `kubemanager.navOpen.${nextView}`;
  const groupShouldOpen = nextView => localStorage.getItem(groupOpenKey(nextView)) !== 'false';
  const setGroupOpen = (group, open) => {
    if (!group) return;
    group.classList.toggle('open', open);
    const button = group.firstElementChild;
    if (button?.matches('button[data-view]')) button.setAttribute('aria-expanded', String(open));
  };
  const currentSubview = nextView => {
    if (nextView === 'applications') return validWorkloadKinds.has(workloadKind) ? workloadKind : 'deployments';
    if (nextView === 'services') {
      const saved = localStorage.getItem('kubemanager.networkKind');
      return validNetworkKinds.has(saved) ? saved : 'service';
    }
    if (nextView === 'configs') return validConfigKinds.has(configKind) ? configKind : 'configmaps';
    if (nextView === 'rbac') {
      const saved = localStorage.getItem('kubemanager.rbacKind');
      return validRbacKinds.has(saved) ? saved : 'serviceaccounts';
    }
    if (nextView === 'storage') return validStorageKinds.has(storageKind) ? storageKind : 'pvc';
    if (nextView === 'resources') return 'crd';
    if (nextView === 'admin') {
      const saved = localStorage.getItem('kubemanager.adminTab');
      return validAdminTabs.has(saved) ? saved : 'status';
    }
    return '';
  };
  const childSelector = nextView => ({
    applications: 'workload',
    services: 'network',
    configs: 'config',
    rbac: 'rbac',
    resources: 'resource',
    storage: 'storage',
    admin: 'admin'
  })[nextView];

  function syncSidebar(nextView = view) {
    if (!nav) return;
    nav.querySelectorAll('button').forEach(button => button.classList.remove('active'));
    nav.querySelectorAll('.nav-group').forEach(group => setGroupOpen(group, false));
    const groupSelector = groupedViews[nextView];
    if (!groupSelector) {
      nav.querySelector(`:scope > button[data-view="${nextView}"]`)?.classList.add('active');
      return;
    }
    const group = nav.querySelector(groupSelector);
    const primary = group?.firstElementChild;
    primary?.classList.add('active');
    setGroupOpen(group, groupShouldOpen(nextView));
    const attribute = childSelector(nextView);
    const selected = currentSubview(nextView);
    if (attribute && selected) group?.querySelector(`[data-${attribute}="${selected}"]`)?.classList.add('active');
  }

  function closeMobileSidebar() {
    if (window.innerWidth > 900) return;
    document.querySelector('.sidebar')?.classList.remove('mobile-open');
    document.querySelector('.nav-backdrop')?.classList.remove('open');
    const toggle = document.querySelector('#mobileNavToggle');
    toggle?.setAttribute('aria-expanded', 'false');
    toggle?.setAttribute('aria-label', '打开导航');
  }

  function navigateGroup(nextView) {
    if (nextView === 'services') {
      window.setNetworkKind(currentSubview('services'));
      return;
    }
    module(nextView);
  }

  nav?.addEventListener('click', event => {
    const button = event.target.closest('button[data-view]');
    const group = button?.closest('.nav-group');
    if (!button || !group || !nav.contains(button)) return;
    event.preventDefault();
    event.stopImmediatePropagation();

    const nextView = button.dataset.view;
    const parentButton = group.firstElementChild;
    if (button === parentButton) {
      if (view === nextView) {
        const open = !group.classList.contains('open');
        localStorage.setItem(groupOpenKey(nextView), String(open));
        setGroupOpen(group, open);
        return;
      }
      localStorage.setItem(groupOpenKey(nextView), 'true');
      navigateGroup(nextView);
      return;
    }

    localStorage.setItem(groupOpenKey(nextView), 'true');
    if (button.dataset.workload) {
      const nextKind = validWorkloadKinds.has(button.dataset.workload) ? button.dataset.workload : 'deployments';
      if (workloadKind !== nextKind) window.workloadBatchSelection?.clear();
      workloadKind = nextKind;
      managedPodNames = null;
      localStorage.removeItem('kubemanager.managedPodNames');
      if (typeof persistWorkloadFilters === 'function') persistWorkloadFilters();
      else localStorage.setItem('kubemanager.workloadKind', workloadKind);
      module('applications');
    } else if (button.dataset.network) {
      const nextKind = validNetworkKinds.has(button.dataset.network) ? button.dataset.network : 'service';
      localStorage.setItem('kubemanager.networkKind', nextKind);
      window.setNetworkKind(nextKind);
    } else if (button.dataset.config) {
      configKind = validConfigKinds.has(button.dataset.config) ? button.dataset.config : 'configmaps';
      localStorage.setItem('kubemanager.configKind', configKind);
      module('configs');
    } else if (button.dataset.storage) {
      storageKind = validStorageKinds.has(button.dataset.storage) ? button.dataset.storage : 'pvc';
      localStorage.setItem('kubemanager.storageKind', storageKind);
      module('storage');
    } else if (button.dataset.resource) {
      module('resources');
    } else if (button.dataset.admin) {
      const nextTab = validAdminTabs.has(button.dataset.admin) ? button.dataset.admin : 'status';
      localStorage.setItem('kubemanager.adminTab', nextTab);
      module('admin');
    }
    closeMobileSidebar();
  }, true);

  function applyClusterPane() {
    const saved = localStorage.getItem('kubemanager.clusterPane');
    const selected = validClusterPanes.has(saved) ? saved : 'inventory';
    const buttons = document.querySelectorAll('[data-cluster-pane]');
    const panes = document.querySelectorAll('[data-cluster-panel]');
    if (!buttons.length || !panes.length) return;
    buttons.forEach(button => button.classList.toggle('on', button.dataset.clusterPane === selected));
    panes.forEach(pane => pane.classList.toggle('hidden', pane.dataset.clusterPanel !== selected));
  }

  document.addEventListener('click', event => {
    const button = event.target.closest('[data-cluster-pane]');
    if (!button || !validClusterPanes.has(button.dataset.clusterPane)) return;
    localStorage.setItem('kubemanager.clusterPane', button.dataset.clusterPane);
    requestAnimationFrame(applyClusterPane);
  }, true);

  const previousModule = module;
  module = function(nextView) {
    if (nextView === 'applications' && validWorkloadKinds.has(workloadKind)) localStorage.setItem('kubemanager.workloadKind', workloadKind);
    if (nextView === 'configs' && validConfigKinds.has(configKind)) localStorage.setItem('kubemanager.configKind', configKind);
    if (nextView === 'storage' && validStorageKinds.has(storageKind)) localStorage.setItem('kubemanager.storageKind', storageKind);
    previousModule(nextView);
    syncSidebar(nextView);
    if (nextView === 'clusters') applyClusterPane();
  };

  let overviewNodeQuery = '';
  const clusterSearch = document.querySelector('#clusterSearch');
  function filterOverviewNodes() {
    const query = overviewNodeQuery.trim().toLowerCase();
    document.querySelectorAll('#clusterRows tr').forEach(row => {
      row.hidden = Boolean(query) && !row.textContent.toLowerCase().includes(query);
    });
  }
  if (clusterSearch) {
    clusterSearch.setAttribute('aria-label', '搜索节点');
    clusterSearch.addEventListener('input', event => {
      overviewNodeQuery = event.target.value;
      filterOverviewNodes();
    });
  }
  const previousOverview = overview;
  overview = function() {
    previousOverview();
    filterOverviewNodes();
  };

  const syncThemeChrome = () => {
    const light = document.body.classList.contains('light-theme');
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', light ? '#f4f7fb' : '#070b14');
    const toggle = document.querySelector('#themeToggle');
    if (toggle) {
      toggle.setAttribute('aria-label', light ? '切换到深色主题' : '切换到明亮主题');
      toggle.setAttribute('aria-pressed', String(light));
    }
  };
  new MutationObserver(syncThemeChrome).observe(document.body, {attributes: true, attributeFilter: ['class']});
  document.querySelector('#themeToggle')?.addEventListener('click', syncThemeChrome);
  syncThemeChrome();
  syncSidebar(view);
})();
