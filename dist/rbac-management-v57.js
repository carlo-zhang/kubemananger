/* RBAC inventory, relationships and safe management workflows. */
(() => {
  const definitions = {
    serviceaccounts: {
      title: 'ServiceAccount', label: '服务账户', resource: 'serviceaccounts', apiKind: 'serviceaccount', namespaced: true,
      description: 'Pod 身份、镜像拉取凭据与权限绑定'
    },
    roles: {
      title: 'Role', label: '角色', resource: 'roles.rbac.authorization.k8s.io', apiKind: 'role', namespaced: true,
      description: '命名空间内的资源访问规则'
    },
    clusterroles: {
      title: 'ClusterRole', label: '集群角色', resource: 'clusterroles.rbac.authorization.k8s.io', apiKind: 'clusterrole', namespaced: false,
      description: '集群级资源和可复用权限规则'
    },
    rolebindings: {
      title: 'RoleBinding', label: '角色绑定', resource: 'rolebindings.rbac.authorization.k8s.io', apiKind: 'rolebinding', namespaced: true,
      description: '在命名空间内将角色授予用户、组或服务账户'
    },
    clusterrolebindings: {
      title: 'ClusterRoleBinding', label: '集群角色绑定', resource: 'clusterrolebindings.rbac.authorization.k8s.io', apiKind: 'clusterrolebinding', namespaced: false,
      description: '在整个集群范围授予 ClusterRole'
    }
  };
  const keys = Object.keys(definitions);
  const clusterScopedRbac = kind => kind === 'clusterroles' || kind === 'clusterrolebindings';
  const canRbac = (kind, verb) => !clusterScopedRbac(kind) || window.kubemanagerRbacCan?.(kind, verb) === true;
  const canOpenRbac = kind => !clusterScopedRbac(kind) || canRbac(kind, 'list') || canRbac(kind, 'create');
  const deniedRbac = () => toast('当前用户没有此集群 RBAC 操作权限');
  const savedKind = localStorage.getItem('kubemanager.rbacKind');
  const savedPageSize = Number(localStorage.getItem('kubemanager.rbacPageSize'));
  const state = {
    kind: definitions[savedKind] ? savedKind : 'serviceaccounts',
    cluster: '', namespace: 'all', search: '', page: 1, pageSize: [10, 20, 50, 100].includes(savedPageSize) ? savedPageSize : 10,
    loading: false, loaded: false, generation: 0, items: {}, errors: {}, discovery: [], listAccess: '',
    capabilitiesChecked: false, capabilityUser: null, capabilityCluster: ''
  };
  const capabilitiesReady = () => state.capabilitiesChecked && state.capabilityUser === window.kubemanagerCurrentUser && state.capabilityCluster === currentClusterId;
  keys.forEach(key => { state.items[key] = []; });
  cfg.rbac = [definitions[state.kind].label, '', `创建${definitions[state.kind].label}`];
  window.kubemanagerRbacState = state;

  const def = () => definitions[state.kind];
  const namespaceNames = () => it('namespaces').map(item => item.metadata?.name).filter(Boolean).sort((a, b) => a.localeCompare(b));
  const namespaceOptions = selected => `<option value="all" ${selected === 'all' ? 'selected' : ''}>全部命名空间</option>${namespaceNames().map(name => `<option value="${e(name)}" ${selected === name ? 'selected' : ''}>${e(name)}</option>`).join('')}`;
  const scopeText = item => def().namespaced ? (item.metadata?.namespace || 'default') : '集群级';
  const csv = value => String(value || '').split(',').map(part => part.trim()).filter(Boolean);
  const lines = value => String(value || '').split('\n').map(part => part.trim()).filter(Boolean);
  const formatTime = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
  };
  const entriesText = object => Object.entries(object || {}).map(([key, value]) => `${key}=${value}`).join('\n');
  const cleanResource = source => {
    const result = structuredClone(source || {});
    delete result.status;
    result.metadata ||= {};
    ['managedFields', 'resourceVersion', 'uid', 'generation', 'creationTimestamp', 'selfLink'].forEach(key => delete result.metadata[key]);
    return result;
  };
  const resourceFor = (kind, namespace, name) => state.items[kind].find(item => item.metadata?.name === name && (!definitions[kind].namespaced || (item.metadata?.namespace || 'default') === namespace));
  const itemIdentity = item => `${item.metadata?.namespace || ''}/${item.metadata?.name || ''}`;
  const isSystemResource = item => String(item?.metadata?.name || '').startsWith('system:') || Object.entries(item?.metadata?.labels || {}).some(([key, value]) => key.includes('bootstrapping') || String(value).includes('rbac-defaults'));
  const serviceAccountPods = item => {
    const namespace = item.metadata?.namespace || 'default';
    const name = item.metadata?.name || 'default';
    return it('pods').filter(pod => ns(pod) === namespace && (pod.spec?.serviceAccountName || 'default') === name);
  };

  function normalizeCapabilities(value) {
    if (!value || typeof value !== 'object') return null;
    const source = value.permissions || value.capabilities || value;
    const allowed = Object.values(source).filter(Boolean).length;
    const total = Object.keys(source).length;
    return total ? {source, allowed, total} : null;
  }

  async function fetchRbacKind(key) {
    const current = definitions[key];
    const namespace = current.namespaced ? 'all' : '';
    try {
      return await api(`/api/rbac?resource=${encodeURIComponent(key)}${namespace ? `&namespace=${namespace}` : ''}`);
    } catch (primaryError) {
      try {
        return await api(`/api/custom?resource=${encodeURIComponent(current.resource)}${namespace ? `&namespace=${namespace}` : ''}`);
      } catch (_) {
        const summary = data[key] || data[current.resource];
        if (summary?.items) return summary;
        throw primaryError;
      }
    }
  }

  async function loadRbacResources(force = false) {
    const cluster = currentClusterId;
    const user = window.kubemanagerCurrentUser || null;
    if (!user) {
      state.capabilitiesChecked = false;
      state.loading = true;
      renderRbacTable();
      return;
    }
    if (state.capabilityUser !== user || state.capabilityCluster !== cluster) {
      state.loaded = false;
      keys.forEach(key => { state.items[key] = []; });
    }
    try { await window.kubemanagerLoadRbacCapabilities?.(force); } catch (_) { /* 权限加载失败时默认拒绝集群级操作。 */ }
    if (user !== window.kubemanagerCurrentUser || cluster !== currentClusterId) return;
    state.capabilitiesChecked = true;
    state.capabilityUser = user;
    state.capabilityCluster = cluster;
    const listAccess = ['clusterroles', 'clusterrolebindings'].map(kind => String(canRbac(kind, 'list'))).join(':');
    if (state.listAccess !== listAccess) force = true;
    state.listAccess = listAccess;
    if (!canOpenRbac(state.kind)) {
      state.kind = 'serviceaccounts';
      state.page = 1;
      localStorage.setItem('kubemanager.rbacKind', state.kind);
    }
    for (const kind of ['clusterroles', 'clusterrolebindings']) {
      if (!canRbac(kind, 'list')) state.items[kind] = [];
    }
    if (!force && state.loaded && state.cluster === cluster) {
      renderRbacView(false);
      return;
    }
    const generation = ++state.generation;
    if (state.cluster && state.cluster !== cluster) {
      state.loaded = false;
      keys.forEach(key => { state.items[key] = []; });
      state.discovery = [];
    }
    state.cluster = cluster;
    state.loading = true;
    state.errors = {};
    renderRbacTable();
    const [results, discovery] = await Promise.all([
      Promise.allSettled(keys.map(key => canRbac(key, 'list') ? fetchRbacKind(key) : Promise.resolve({items: []}))),
      api('/api/rbac/discovery').catch(() => ({items: []}))
    ]);
    if (generation !== state.generation || cluster !== currentClusterId) return;
    results.forEach((result, index) => {
      const key = keys[index];
      if (result.status === 'fulfilled') state.items[key] = result.value?.items || [];
      else state.errors[key] = result.reason?.message || '读取失败';
    });
    state.discovery = discovery?.items || [];
    state.loading = false;
    state.loaded = true;
    renderRbacView(false);
  }

  function resourceSearchText(item) {
    const subjects = (item.subjects || []).map(subject => `${subject.kind} ${subject.namespace || ''} ${subject.name}`).join(' ');
    const rules = (item.rules || []).map(rule => `${(rule.apiGroups || []).join(' ')} ${(rule.resources || []).join(' ')} ${(rule.verbs || []).join(' ')} ${(rule.resourceNames || []).join(' ')} ${(rule.nonResourceURLs || []).join(' ')}`).join(' ');
    return [item.metadata?.name, item.metadata?.namespace, item.roleRef?.kind, item.roleRef?.name, subjects, rules, entriesText(item.metadata?.labels)].join(' ').toLocaleLowerCase();
  }

  function filteredItems() {
    const query = state.search.trim().toLocaleLowerCase();
    return state.items[state.kind]
      .filter(item => !def().namespaced || state.namespace === 'all' || (item.metadata?.namespace || 'default') === state.namespace)
      .filter(item => !query || resourceSearchText(item).includes(query))
      .sort((left, right) => `${left.metadata?.namespace || ''}/${left.metadata?.name || ''}`.localeCompare(`${right.metadata?.namespace || ''}/${right.metadata?.name || ''}`));
  }

  function permissionSummary(item) {
    if (state.kind === 'serviceaccounts') {
      const pulls = item.imagePullSecrets?.length || 0;
      const tokens = item.secrets?.length || 0;
      return `<span class="rbac-cell-main">${pulls} 个拉取凭据</span><small>${tokens} 个 Secret 引用</small>`;
    }
    if (state.kind === 'roles' || state.kind === 'clusterroles') {
      const rules = item.rules || [];
      const verbs = new Set(rules.flatMap(rule => rule.verbs || []));
      const resources = new Set(rules.flatMap(rule => [...(rule.resources || []), ...(rule.nonResourceURLs || [])]));
      return `<span class="rbac-cell-main">${rules.length} 条规则</span><small>${resources.size} 类资源 · ${verbs.size} 个动作</small>`;
    }
    return `<span class="rbac-role-ref">${e(item.roleRef?.kind || '—')} / ${e(item.roleRef?.name || '—')}</span>`;
  }

  function subjectSummary(item) {
    if (state.kind === 'serviceaccounts') return item.automountServiceAccountToken === false ? '<span class="badge warning">不自动挂载令牌</span>' : '<span class="badge info">令牌继承默认值</span>';
    if (state.kind === 'roles' || state.kind === 'clusterroles') {
      const names = (item.rules || []).flatMap(rule => rule.resourceNames || []);
      return names.length ? `<span title="${e(names.join('\n'))}">${names.length} 个名称约束</span>` : '<span>全部资源名称</span>';
    }
    const subjects = item.subjects || [];
    return `<span class="rbac-cell-main">${subjects.length} 个主体</span><small>${[...new Set(subjects.map(subject => subject.kind))].join('、') || '未绑定'}</small>`;
  }

  function rbacRows(items) {
    return items.map(item => {
      const name = item.metadata?.name || '';
      const namespace = item.metadata?.namespace || 'default';
      const edit = canRbac(state.kind, 'patch');
      const describe = canRbac(state.kind, 'get');
      const remove = canRbac(state.kind, 'delete');
      const actions = `${edit ? `<button onclick="rbacOpenForm('${state.kind}','${e(namespace)}','${e(name)}')">表单更新</button>` : ''}${edit && describe ? `<button onclick="rbacOpenYaml('${state.kind}','${e(namespace)}','${e(name)}')">高级 YAML</button>` : ''}${describe ? `<button onclick="rbacDescribe('${state.kind}','${e(namespace)}','${e(name)}')">资源诊断</button>` : ''}${remove ? `<button class="danger" onclick="rbacDelete('${state.kind}','${e(namespace)}','${e(name)}')">删除</button>` : ''}`;
      return `<tr><td class="resource-name rbac-resource-name" onclick="rbacDetail('${state.kind}','${e(namespace)}','${e(name)}')"><b>${e(name)}</b><span>${e(def().title)} · 点击查看详情</span>${isSystemResource(item) ? '<i class="rbac-system-chip">系统资源</i>' : ''}</td><td>${def().namespaced ? `<span class="badge info">${e(namespace)}</span>` : '<span class="scope-badge cluster">集群</span>'}</td><td>${permissionSummary(item)}</td><td>${subjectSummary(item)}</td><td>${e(formatTime(item.metadata?.creationTimestamp))}</td><td><div class="row-actions">${actions}</div></td></tr>`;
    }).join('');
  }

  function renderRbacTable() {
    const pane = document.querySelector('#rbacTablePane');
    if (!pane) return;
    if (!capabilitiesReady()) {
      pane.innerHTML = '<article class="panel rbac-loading"><i></i><b>正在读取权限与资源</b></article>';
      return;
    }
    if (!canRbac(state.kind, 'list')) {
      pane.innerHTML = '<article class="panel rbac-api-error"><b>没有查看列表的权限</b><span>列表需要 Kubernetes list 权限。</span><button class="action-btn" type="button" onclick="rbacReload()">刷新权限</button></article>';
      return;
    }
    if (state.loading && !state.loaded) {
      pane.innerHTML = '<article class="panel rbac-loading"><i></i><b>正在读取 RBAC 资源</b><span>按当前集群加载身份、角色与绑定</span></article>';
      return;
    }
    const error = state.errors[state.kind];
    if (error) {
      pane.innerHTML = `<article class="panel rbac-api-error"><b>${e(def().title)} 读取失败</b><span>${e(error)}</span><button class="action-btn" onclick="rbacReload()">重新读取</button></article>`;
      return;
    }
    const rows = filteredItems();
    const totalPages = Math.max(1, Math.ceil(rows.length / state.pageSize));
    state.page = Math.min(state.page, totalPages);
    const start = (state.page - 1) * state.pageSize;
    const pageRows = rows.slice(start, start + state.pageSize);
    pane.innerHTML = `<article class="panel rbac-table-panel"><div class="table-wrap"><table class="resource-table rbac-table"><thead><tr><th>名称</th><th>${def().namespaced ? '命名空间' : '作用域'}</th><th>${state.kind.includes('binding') ? '角色引用' : '权限规则'}</th><th>${state.kind.includes('binding') ? '授权主体' : '约束 / 状态'}</th><th>创建时间</th><th>操作</th></tr></thead><tbody>${rbacRows(pageRows) || `<tr><td colspan="6" class="empty-state">没有匹配当前条件的 ${e(def().title)}</td></tr>`}</tbody></table></div><div class="rbac-pagination"><span>共 ${rows.length} 项 · 第 ${state.page} / ${totalPages} 页</span><label>每页<select onchange="rbacSetPageSize(this.value)">${[10, 20, 50, 100].map(size => `<option value="${size}" ${size === state.pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label><button class="action-btn" ${state.page <= 1 ? 'disabled' : ''} onclick="rbacPage(-1)">上一页</button><button class="action-btn" ${state.page >= totalPages ? 'disabled' : ''} onclick="rbacPage(1)">下一页</button></div></article>`;
    requestAnimationFrame(() => window.enhancePlatformRowMenus?.(pane));
  }

  function summaryCards() {
    const items = state.items[state.kind] || [];
    const namespaces = new Set(items.map(item => item.metadata?.namespace).filter(Boolean));
    if (state.kind === 'serviceaccounts') {
      const podCount = items.reduce((total, item) => total + serviceAccountPods(item).length, 0);
      const imagePullSecrets = items.reduce((total, item) => total + (item.imagePullSecrets?.length || 0), 0);
      return cards([['服务账户', items.length], ['命名空间', namespaces.size], ['关联 Pods', podCount], ['镜像拉取凭据', imagePullSecrets]]);
    }
    if (state.kind === 'roles' || state.kind === 'clusterroles') {
      const ruleCount = items.reduce((total, item) => total + (item.rules?.length || 0), 0);
      const boundNames = new Set(items.map(item => item.metadata?.name).filter(Boolean));
      const bindingItems = [...state.items.rolebindings, ...state.items.clusterrolebindings];
      const bindingCount = bindingItems.filter(item => boundNames.has(item.roleRef?.name) && item.roleRef?.kind === def().title).length;
      const systemCount = items.filter(isSystemResource).length;
      return cards([[def().label, items.length], [def().namespaced ? '命名空间' : '权限规则', def().namespaced ? namespaces.size : ruleCount], [def().namespaced ? '权限规则' : '关联绑定', def().namespaced ? ruleCount : bindingCount], ['系统内置', systemCount]]);
    }
    const subjectCount = items.reduce((total, item) => total + (item.subjects?.length || 0), 0);
    const roleCount = new Set(items.map(item => `${item.roleRef?.kind || ''}/${item.roleRef?.name || ''}`).filter(value => value !== '/')).size;
    return cards([[def().label, items.length], [def().namespaced ? '命名空间' : '角色引用', def().namespaced ? namespaces.size : roleCount], ['授权主体', subjectCount], [def().namespaced ? '角色引用' : '系统内置', def().namespaced ? roleCount : items.filter(isSystemResource).length]]);
  }

  function renderRbacView(fetch = true) {
    if (capabilitiesReady() && !canOpenRbac(state.kind)) state.kind = 'serviceaccounts';
    view = 'rbac';
    localStorage.setItem('kubemanager.view', 'rbac');
    document.querySelector('#overviewView')?.classList.add('hidden');
    const moduleView = document.querySelector('#moduleView');
    if (!moduleView) return;
    moduleView.classList.remove('hidden');
    cfg.rbac = [def().label, '', `创建${def().label}`];
    moduleView.innerHTML = moduleShell('rbac', `${capabilitiesReady() && canRbac(state.kind, 'list') ? summaryCards() : ''}${capabilitiesReady() && canRbac(state.kind, 'list') ? `<div class="resource-filterbar rbac-filterbar">${def().namespaced ? `<label class="resource-filter"><span>命名空间</span><select onchange="rbacSetNamespace(this.value)">${namespaceOptions(state.namespace)}</select></label>` : ''}<label class="resource-search"><span>检索</span><div>⌕ <input value="${e(state.search)}" oninput="rbacSetSearch(this.value)" placeholder="模糊检索 ${e(def().label)}"></div></label><button class="clear-filters rbac-filter-tool" type="button" title="清空条件" aria-label="清空条件" onclick="rbacClearFilters()">×</button><button class="clear-filters rbac-filter-tool filter-refresh-v72" type="button" title="刷新资源" aria-label="刷新资源" onclick="rbacReload()">↻</button></div>` : ''}<div id="rbacTablePane"></div>`);
    moduleView.querySelector('.module-toolbar .toolbar-actions > .action-btn:not(#createBtn)')?.remove();
    const heading = moduleView.querySelector('.module-toolbar h1');
    if (heading) heading.textContent = def().label;
    const create = document.querySelector('#createBtn');
    if (create) {
      create.textContent = `＋ 创建${def().label}`;
      create.onclick = () => rbacOpenForm(state.kind);
      create.hidden = !capabilitiesReady() || !canRbac(state.kind, 'create');
      create.style.display = create.hidden ? 'none' : '';
      const check = document.createElement('button');
      check.className = 'action-btn';
      check.textContent = '权限测试';
      check.onclick = () => rbacPermissionCheck();
      create.before(check);
    }
    syncRbacNavigation();
    renderRbacTable();
    if (fetch) loadRbacResources(false);
  }

  function syncRbacNavigation() {
    const nav = document.querySelector('#nav');
    if (!nav) return;
    nav.querySelectorAll('button').forEach(button => button.classList.remove('active'));
    nav.querySelectorAll('.nav-group').forEach(group => group.classList.remove('open'));
    const group = nav.querySelector('.rbac-nav-group');
    group?.classList.add('open');
    group?.querySelector('#rbacNav')?.classList.add('active');
    group?.querySelector(`[data-rbac="${state.kind}"]`)?.classList.add('active');
    group?.querySelector('#rbacNav')?.setAttribute('aria-expanded', 'true');
  }

  window.rbacSetSearch = value => { state.search = value; state.page = 1; renderRbacTable(); };
  window.rbacSetNamespace = value => { state.namespace = value; state.page = 1; renderRbacTable(); };
  window.rbacClearFilters = () => {
    state.search = '';
    state.namespace = 'all';
    state.page = 1;
    renderRbacView(false);
  };
  window.rbacSetPageSize = value => { const next = Number(value); state.pageSize = [10, 20, 50, 100].includes(next) ? next : 10; state.page = 1; localStorage.setItem('kubemanager.rbacPageSize', String(state.pageSize)); renderRbacTable(); };
  window.rbacPage = offset => { state.page += Number(offset) || 0; renderRbacTable(); };
  window.rbacReload = () => loadRbacResources(true);
  window.rbacOpenYaml = (kind, namespace, name) => {
    if (!canRbac(kind, 'get') || !canRbac(kind, 'patch')) return deniedRbac();
    const current = definitions[kind];
    if (current) yaml(current.apiKind, current.namespaced ? namespace : '', name);
  };
  window.rbacDescribe = (kind, namespace, name) => {
    if (!canRbac(kind, 'get')) return deniedRbac();
    const current = definitions[kind];
    if (current) resourceDescribe(current.apiKind, current.namespaced ? namespace : '', name);
  };

  function permissionRulesHTML(item) {
    const rules = item.rules || [];
    if (!rules.length) return '<div class="empty-state">没有显式权限规则</div>';
    return `<div class="rbac-rule-list">${rules.map((rule, index) => `<div class="rbac-rule-view"><div><b>规则 ${index + 1}</b><span>${e((rule.apiGroups || ['']).map(group => group || 'core').join('、'))}</span></div><dl><dt>资源</dt><dd>${e([...(rule.resources || []), ...(rule.nonResourceURLs || [])].join('、') || '—')}</dd><dt>动作</dt><dd>${(rule.verbs || []).map(verb => `<i>${e(verb)}</i>`).join('') || '—'}</dd>${rule.resourceNames?.length ? `<dt>资源名称</dt><dd>${e(rule.resourceNames.join('、'))}</dd>` : ''}</dl></div>`).join('')}</div>`;
  }

  function subjectsHTML(item) {
    const subjects = item.subjects || [];
    if (!subjects.length) return '<div class="empty-state">没有授权主体</div>';
    return `<div class="rbac-subject-list">${subjects.map(subject => `<div><span>${e(subject.kind)}</span><b>${e(subject.name)}</b><small>${e(subject.namespace || subject.apiGroup || '集群身份')}</small></div>`).join('')}</div>`;
  }

  function relatedItems(kind, item) {
    const namespace = item.metadata?.namespace || 'default';
    if (kind === 'serviceaccounts') {
      return [...state.items.rolebindings, ...state.items.clusterrolebindings].filter(binding => (binding.subjects || []).some(subject => subject.kind === 'ServiceAccount' && subject.name === item.metadata?.name && (subject.namespace || binding.metadata?.namespace || 'default') === namespace));
    }
    if (kind === 'roles') return state.items.rolebindings.filter(binding => (binding.metadata?.namespace || 'default') === namespace && binding.roleRef?.kind === 'Role' && binding.roleRef?.name === item.metadata?.name);
    if (kind === 'clusterroles') return [...state.items.rolebindings, ...state.items.clusterrolebindings].filter(binding => binding.roleRef?.kind === 'ClusterRole' && binding.roleRef?.name === item.metadata?.name);
    return [];
  }

  function relatedHTML(kind, item) {
    const related = relatedItems(kind, item);
    if (!related.length) return '<div class="empty-state">没有关联的权限绑定</div>';
    return `<div class="rbac-related-list">${related.map(binding => {
      const bindingKind = binding.kind === 'ClusterRoleBinding' ? 'clusterrolebindings' : 'rolebindings';
      const namespace = binding.metadata?.namespace || 'default';
      return `<button onclick="rbacDetail('${bindingKind}','${e(namespace)}','${e(binding.metadata?.name)}')"><span>${e(binding.kind)}</span><b>${e(binding.metadata?.name)}</b><small>${bindingKind === 'rolebindings' ? e(namespace) : '集群级'}</small></button>`;
    }).join('')}</div>`;
  }

  window.rbacDetail = function(kind, namespace, name) {
    const current = definitions[kind];
    if (!current) return;
    if (!canRbac(kind, 'list')) return deniedRbac();
    const item = resourceFor(kind, namespace, name);
    if (!item) return toast('资源已不存在，请刷新列表');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal rbac-detail-overlay';
    const ruleCount = item.rules?.length || 0;
    const subjectCount = item.subjects?.length || 0;
    const labels = Object.entries(item.metadata?.labels || {});
    const annotations = Object.entries(item.metadata?.annotations || {});
    const pods = kind === 'serviceaccounts' ? serviceAccountPods(item) : [];
    const requestNamespace = current.namespaced ? namespace : '';
    const detailActions = `${canRbac(kind, 'patch') ? '<button type="button" data-rbac-detail-action="edit">表单更新</button>' : ''}${canRbac(kind, 'patch') && canRbac(kind, 'get') ? '<button type="button" data-rbac-detail-action="yaml">高级 YAML</button>' : ''}${canRbac(kind, 'get') ? '<button type="button" data-rbac-detail-action="describe">资源诊断</button>' : ''}${canRbac(kind, 'delete') ? `<button type="button" class="danger" data-rbac-detail-action="delete">删除 ${e(current.title)}</button>` : ''}`;
    const mainSection = kind === 'roles' || kind === 'clusterroles'
      ? `<section class="section-box"><h4>权限规则</h4>${permissionRulesHTML(item)}</section>`
      : kind === 'rolebindings' || kind === 'clusterrolebindings'
        ? `<section class="section-box"><h4>授权主体</h4>${subjectsHTML(item)}</section>`
        : `<section class="section-box"><h4>凭据引用</h4><div class="detail-lines"><div><span>自动挂载令牌</span><b>${item.automountServiceAccountToken === false ? '否' : item.automountServiceAccountToken === true ? '是' : '继承默认值'}</b></div><div><span>ImagePullSecrets</span><b>${e((item.imagePullSecrets || []).map(secret => secret.name).join('、') || '无')}</b></div><div><span>Secret 引用</span><b>${e((item.secrets || []).map(secret => secret.name).join('、') || '无')}</b></div></div></section>`;
    const podSection = kind === 'serviceaccounts' ? `<section class="section-box"><div class="container-head"><div><h4>使用此身份的 Pods</h4><small>根据 spec.serviceAccountName 关联</small></div><span class="badge info">${pods.length} 个</span></div><div class="rbac-pod-list">${pods.map(pod => `<button type="button" data-rbac-pod="${e(pod.metadata?.name)}"><span>${e(pod.status?.phase || 'Unknown')}</span><b>${e(pod.metadata?.name)}</b><small>${e(pod.spec?.nodeName || 'Pending')}</small></button>`).join('') || '<div class="empty-state">当前没有 Pod 使用此 ServiceAccount</div>'}</div></section>` : '';
    overlay.innerHTML = `<div class="manage-card rbac-detail-card" data-platform-unified="true"><div class="manage-head"><div><h2>${e(current.title)} · ${e(name)}</h2><p>${current.namespaced ? e(namespace) : '集群级资源'}${isSystemResource(item) ? ' · 系统资源' : ''}</p></div>${detailActions ? `<details class="platform-function-menu rbac-detail-menu"><summary>管理 <i>⌄</i></summary><div>${detailActions}</div></details>` : ""}<button class="close" type="button" aria-label="关闭">×</button></div><div class="detail-metrics"><div><span>作用域</span><b>${current.namespaced ? '命名空间' : '集群'}</b></div><div><span>${kind === 'serviceaccounts' ? '关联 Pods' : '规则'}</span><b>${kind === 'serviceaccounts' ? pods.length : ruleCount}</b></div><div><span>${kind === 'serviceaccounts' ? '权限绑定' : '主体'}</span><b>${kind === 'serviceaccounts' ? relatedItems(kind, item).length : subjectCount}</b></div><div><span>创建时间</span><b>${e(formatTime(item.metadata?.creationTimestamp))}</b></div></div>${(kind === 'rolebindings' || kind === 'clusterrolebindings') ? `<section class="section-box"><h4>角色引用</h4><div class="rbac-role-reference"><span>${e(item.roleRef?.kind || '—')}</span><b>${e(item.roleRef?.name || '—')}</b><small>roleRef 创建后不可修改</small></div></section>` : ''}${mainSection}${podSection}${!kind.includes('binding') ? `<section class="section-box"><h4>关联绑定</h4>${relatedHTML(kind, item)}</section>` : ''}<section class="section-box"><h4>标签与注解</h4><div class="rbac-metadata-grid"><div><span>标签</span>${labels.map(([key, value]) => `<code>${e(key)}=${e(value)}</code>`).join('') || '<small>无</small>'}</div><div><span>注解</span>${annotations.map(([key, value]) => `<code>${e(key)}=${e(value)}</code>`).join('') || '<small>无</small>'}</div></div></section></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    const runDetailAction = callback => {
      overlay.classList.add('operation-context-parent');
      setTimeout(callback, 0);
    };
    overlay.querySelector('[data-rbac-detail-action="edit"]')?.addEventListener("click", () => runDetailAction(() => rbacOpenForm(kind, namespace, name)));
    overlay.querySelector('[data-rbac-detail-action="yaml"]')?.addEventListener("click", () => runDetailAction(() => rbacOpenYaml(kind, namespace, name)));
    overlay.querySelector('[data-rbac-detail-action="describe"]')?.addEventListener('click', () => runDetailAction(() => rbacDescribe(kind, namespace, name)));
    overlay.querySelector('[data-rbac-detail-action="delete"]')?.addEventListener("click", () => runDetailAction(() => rbacDelete(kind, namespace, name)));
    overlay.querySelectorAll('[data-rbac-pod]').forEach(button => button.onclick = () => runDetailAction(() => podDetail(namespace, button.dataset.rbacPod)));
  };

  function yamlTemplate(kind, namespace) {
    const nsLine = `  namespace: ${namespace || 'default'}\n`;
    if (kind === 'serviceaccounts') return `apiVersion: v1\nkind: ServiceAccount\nmetadata:\n  name: app-service-account\n${nsLine}automountServiceAccountToken: true\n`;
    if (kind === 'roles') return `apiVersion: rbac.authorization.k8s.io/v1\nkind: Role\nmetadata:\n  name: workload-reader\n${nsLine}rules:\n- apiGroups: [\"\"]\n  resources: [\"pods\", \"configmaps\"]\n  verbs: [\"get\", \"list\", \"watch\"]\n`;
    if (kind === 'clusterroles') return `apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: platform-reader\nrules:\n- apiGroups: [\"\"]\n  resources: [\"nodes\", \"namespaces\", \"pods\"]\n  verbs: [\"get\", \"list\", \"watch\"]\n`;
    if (kind === 'rolebindings') return `apiVersion: rbac.authorization.k8s.io/v1\nkind: RoleBinding\nmetadata:\n  name: workload-readers\n${nsLine}roleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: Role\n  name: workload-reader\nsubjects:\n- kind: ServiceAccount\n  name: default\n  namespace: ${namespace || 'default'}\n`;
    return `apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRoleBinding\nmetadata:\n  name: platform-readers\nroleRef:\n  apiGroup: rbac.authorization.k8s.io\n  kind: ClusterRole\n  name: view\nsubjects:\n- kind: Group\n  name: platform-readers\n  apiGroup: rbac.authorization.k8s.io\n`;
  }

  const verbs = ['*', 'get', 'list', 'watch', 'create', 'update', 'patch', 'delete', 'deletecollection', 'impersonate', 'bind', 'escalate'];
  const discoveryIdentity = item => `${item.apiGroup || 'core'}/${item.name}`;
  const discoveryFor = (apiGroup, resource) => state.discovery.find(item => item.apiGroup === apiGroup && item.name === resource);
  const discoveryForKind = kind => state.discovery
    .filter(item => kind === 'clusterroles' || item.namespaced)
    .sort((left, right) => discoveryIdentity(left).localeCompare(discoveryIdentity(right)));

  window.rbacOpenForm = function(kind = state.kind, namespace = '', name = '') {
    const current = definitions[kind];
    if (!current) return;
    if (!canRbac(kind, name ? 'patch' : 'create')) return deniedRbac();
    const source = name ? resourceFor(kind, namespace, name) : null;
    if (name && !source) return toast('资源已不存在，请刷新列表');
    const editing = Boolean(source);
    let selectedNamespace = current.namespaced ? (source?.metadata?.namespace || (state.namespace !== 'all' ? state.namespace : 'default')) : '';
    let rules = (source?.rules || [{apiGroups: [''], resources: [], verbs: []}]).map(rule => {
      const apiGroups = rule.apiGroups || [''];
      const resources = rule.resources || [];
      return {
        apiGroups: apiGroups.join(','), resources: resources.join(','), verbs: [...(rule.verbs || [])],
        resourceNames: (rule.resourceNames || []).join(','), nonResourceURLs: (rule.nonResourceURLs || []).join(','),
        availableVerbs: discoveryFor(apiGroups[0] || '', resources[0])?.verbs || null
      };
    });
    let subjects = (source?.subjects || [{kind: 'ServiceAccount', name: '', namespace: selectedNamespace || 'default'}]).map(subject => ({...subject}));
    let pullSecrets = (source?.imagePullSecrets || []).map(secret => secret.name);
    const aggregated = kind === 'clusterroles' && Boolean(source?.aggregationRule);
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal rbac-form-overlay';
    overlay.innerHTML = `<div class="manage-card rbac-form-card"><div class="manage-head"><div><h2>${editing ? '更新' : '创建'} ${e(current.title)}</h2><p>${current.namespaced ? e(selectedNamespace) : '集群级资源'}</p></div><button class="close" type="button">×</button></div>${!editing ? '<div class="create-modes"><button class="on" data-rbac-mode="form">表单创建</button><button data-rbac-mode="yaml">YAML 创建</button></div>' : ''}<div id="rbacFormMode"><section class="section-box"><h4>基本信息</h4><div class="form-grid"><label>名称<input id="rbacName" value="${e(source?.metadata?.name || '')}" placeholder="输入${e(current.title)}名称" ${editing ? 'disabled' : ''}></label>${current.namespaced ? `<label>命名空间<select id="rbacNamespace" ${editing ? 'disabled' : ''}>${namespaceNames().map(value => `<option ${value === selectedNamespace ? 'selected' : ''}>${e(value)}</option>`).join('')}</select></label>` : '<label>作用域<input value="集群级" disabled></label>'}</div><div class="rbac-metadata-editors"><section class="section-box config-meta-section"><div class="container-head"><h4>标签</h4><button class="action-btn config-meta-add" type="button">＋ 添加标签</button></div><div id="rbacLabels" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section><section class="section-box config-meta-section"><div class="container-head"><h4>注解</h4><button class="action-btn config-meta-add" type="button">＋ 添加注解</button></div><div id="rbacAnnotations" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section></div></section><div id="rbacSpecificFields"></div></div>${!editing ? `<div id="rbacYamlMode" class="hidden"><textarea id="rbacCreateYaml" class="yaml-editor yaml-mode" placeholder="${e(yamlTemplate(kind, selectedNamespace))}"></textarea></div>` : ''}<div id="rbacFormError" class="form-error hidden"></div><div class="form-footer">${editing && canRbac(kind, 'get') ? `<button class="action-btn" id="rbacAdvancedYaml" type="button">高级 YAML</button>` : ''}<button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="rbacSave" type="button">${editing ? '校验并更新' : '校验并创建'}</button></div></div>`;
    document.body.append(overlay);
    const specific = overlay.querySelector('#rbacSpecificFields');
    const error = overlay.querySelector('#rbacFormError');
    const save = overlay.querySelector('#rbacSave');
    const labelEditor = configMetadataEditor(overlay.querySelector('#rbacLabels'), source?.metadata?.labels || {}, '标签');
    const annotationEditor = configMetadataEditor(overlay.querySelector('#rbacAnnotations'), source?.metadata?.annotations || {}, '注解');
    let mode = 'form';

    const drawPullSecrets = () => {
      specific.innerHTML = `<section class="section-box"><div class="container-head"><div><h4>Pod 身份设置</h4><small>镜像拉取 Secret 必须位于同一命名空间</small></div><button class="action-btn" id="rbacAddPullSecret" type="button">＋ 添加凭据</button></div><div class="form-grid"><label>自动挂载 API 令牌<select id="rbacAutomount"><option value="inherit" ${source?.automountServiceAccountToken == null ? 'selected' : ''}>继承默认值</option><option value="true" ${source?.automountServiceAccountToken === true ? 'selected' : ''}>是</option><option value="false" ${source?.automountServiceAccountToken === false ? 'selected' : ''}>否</option></select></label></div><div id="rbacPullSecretRows" class="rbac-simple-rows"></div><datalist id="rbacSecretNames">${it('secrets').filter(secret => ns(secret) === selectedNamespace).map(secret => `<option value="${e(secret.metadata?.name)}"></option>`).join('')}</datalist></section>`;
      const drawRows = () => {
        const box = overlay.querySelector('#rbacPullSecretRows');
        box.innerHTML = pullSecrets.map((value, index) => `<div><input list="rbacSecretNames" value="${e(value)}" data-pull-secret="${index}" placeholder="选择或输入 Secret 名称"><button type="button" data-remove-pull="${index}">−</button></div>`).join('') || '<div class="empty-state">未配置镜像拉取凭据</div>';
        box.querySelectorAll('[data-pull-secret]').forEach(input => input.oninput = () => { pullSecrets[Number(input.dataset.pullSecret)] = input.value; });
        box.querySelectorAll('[data-remove-pull]').forEach(button => button.onclick = () => { pullSecrets.splice(Number(button.dataset.removePull), 1); drawRows(); });
      };
      overlay.querySelector('#rbacAddPullSecret').onclick = () => { pullSecrets.push(''); drawRows(); };
      drawRows();
    };

    const drawRules = () => {
      if (aggregated) {
        specific.innerHTML = `<section class="section-box"><h4>聚合规则</h4><div class="rbac-immutable-note"><b>此 ClusterRole 由 aggregationRule 自动聚合</b><span>表单仅更新元数据；权限规则由 Kubernetes 控制器维护。需要修改聚合选择器时请使用高级 YAML。</span></div></section>`;
        return;
      }
      const discovered = discoveryForKind(kind);
      specific.innerHTML = `<section class="section-box"><div class="container-head"><div><h4>权限规则</h4><small>从集群 API 搜索选择，也可直接输入 CRD 或未来资源</small></div><button class="action-btn" id="rbacAddRule" type="button">＋ 添加规则</button></div><datalist id="rbacDiscoveredResources">${discovered.map(item => `<option value="${e(discoveryIdentity(item))}" label="${e(`${item.kind} · ${item.namespaced ? '命名空间' : '集群'} · ${(item.verbs || []).join(', ')}`)}"></option>`).join('')}</datalist><div id="rbacRuleRows" class="rbac-rule-editor"></div></section>`;
      const drawRows = () => {
        const box = overlay.querySelector('#rbacRuleRows');
        box.innerHTML = rules.map((rule, index) => `<div class="rbac-rule-edit"><div class="rbac-rule-edit-head"><b>规则 ${index + 1}</b><button type="button" data-remove-rule="${index}">删除</button></div><div class="form-grid"><label>API Groups<input data-rule="${index}:apiGroups" value="${e(rule.apiGroups)}" placeholder="核心 API 留空；多个用逗号分隔"></label><label>已选资源 / 自定义输入<input data-rule="${index}:resources" value="${e(rule.resources)}" placeholder="例如 pods 或自定义 CRD 资源"></label><label class="full">限定资源名称（可选）<input data-rule="${index}:resourceNames" value="${e(rule.resourceNames)}" placeholder="多个名称用逗号分隔"></label>${kind === 'clusterroles' ? `<label class="full">非资源 URL（与资源规则二选一）<input data-rule="${index}:nonResourceURLs" value="${e(rule.nonResourceURLs)}" placeholder="/healthz, /metrics"></label>` : ''}</div>${rule.availableVerbs ? `<div class="rbac-discovery-hint">API 支持：${e(rule.availableVerbs.join('、') || '未声明')}</div>` : ''}<div class="rbac-verb-grid">${[...new Set([...verbs, ...rule.verbs])].map(verb => `<label class="${!verbs.includes(verb) ? 'custom ' : ''}${rule.availableVerbs && verb !== '*' && !rule.availableVerbs.includes(verb) ? 'unsupported' : ''}" title="${rule.availableVerbs && verb !== '*' && !rule.availableVerbs.includes(verb) ? '该资源的 API Discovery 未声明此动作，仍可手动授权' : ''}"><input type="checkbox" data-rule-verb="${index}" value="${verb}" ${rule.verbs.includes(verb) ? 'checked' : ''}> ${verb}</label>`).join('')}</div></div>`).join('') || '<div class="empty-state">至少添加一条权限规则</div>';
        box.querySelectorAll('[data-rule]').forEach(input => input.oninput = () => { const [index, field] = input.dataset.rule.split(':'); rules[Number(index)][field] = input.value; });
        box.onchange = event => {
          const input = event.target.closest?.('[data-rule-verb]');
          if (!input) return;
          const index = Number(input.dataset.ruleVerb);
          if (!rules[index]) return;
          rules[index].verbs = [...box.querySelectorAll(`[data-rule-verb="${index}"]:checked`)].map(value => value.value);
        };
        box.querySelectorAll('[data-remove-rule]').forEach(button => button.onclick = () => { rules.splice(Number(button.dataset.removeRule), 1); drawRows(); });
      };
      overlay.querySelector('#rbacAddRule').onclick = () => { rules.push({apiGroups: '', resources: '', verbs: [], resourceNames: '', nonResourceURLs: '', availableVerbs: null}); drawRows(); };
      drawRows();
    };

    const drawBindings = () => {
      specific.innerHTML = `<section class="section-box"><div class="container-head"><div><h4>角色引用</h4><small>${editing ? 'roleRef 创建后不可修改' : '优先从当前集群已有角色中选择'}</small></div></div><div id="rbacRoleRefFields"></div></section><section class="section-box"><div class="container-head"><div><h4>授权主体</h4><small>User、Group 或 ServiceAccount</small></div><button class="action-btn" id="rbacAddSubject" type="button">＋ 添加主体</button></div><div id="rbacSubjectRows" class="rbac-subject-editor"></div></section><datalist id="rbacNamespaceNames">${namespaceNames().map(value => `<option value="${e(value)}"></option>`).join('')}</datalist>`;
      const roleRef = overlay.querySelector('#rbacRoleRefFields');
      if (editing) roleRef.innerHTML = `<div class="rbac-role-reference"><span>${e(source.roleRef?.kind)}</span><b>${e(source.roleRef?.name)}</b><small>不可变字段</small></div>`;
      else {
        const allowedKinds = kind === 'clusterrolebindings' ? ['ClusterRole'] : ['Role', 'ClusterRole'];
        roleRef.innerHTML = `<div class="form-grid"><label>角色类型<select id="rbacRoleKind">${allowedKinds.map(value => `<option>${value}</option>`).join('')}</select></label><label>选择已有角色<select id="rbacRoleName"></select></label><label class="full">自定义角色名称（可选，优先使用）<input id="rbacRoleCustom" placeholder="输入未在列表中显示的角色名称"></label></div>`;
        const drawRoleNames = () => {
          const roleKind = overlay.querySelector('#rbacRoleKind').value;
          const candidates = roleKind === 'Role' ? state.items.roles.filter(role => (role.metadata?.namespace || 'default') === selectedNamespace) : state.items.clusterroles;
          overlay.querySelector('#rbacRoleName').innerHTML = '<option value="">请选择角色</option>' + candidates.map(role => `<option>${e(role.metadata?.name)}</option>`).join('');
        };
        overlay.querySelector('#rbacRoleKind').onchange = drawRoleNames;
        drawRoleNames();
      }
      const drawSubjects = () => {
        const box = overlay.querySelector('#rbacSubjectRows');
        box.innerHTML = subjects.map((subject, index) => `<div class="rbac-subject-edit"><select data-subject="${index}:kind"><option ${subject.kind === 'ServiceAccount' ? 'selected' : ''}>ServiceAccount</option><option ${subject.kind === 'User' ? 'selected' : ''}>User</option><option ${subject.kind === 'Group' ? 'selected' : ''}>Group</option></select><input data-subject="${index}:name" value="${e(subject.name || '')}" placeholder="名称"><input list="rbacNamespaceNames" data-subject="${index}:namespace" value="${e(subject.namespace || selectedNamespace || '')}" placeholder="ServiceAccount 命名空间" ${subject.kind === 'ServiceAccount' ? '' : 'disabled'}><button type="button" data-remove-subject="${index}">−</button></div>`).join('') || '<div class="empty-state">至少添加一个授权主体</div>';
        box.querySelectorAll('[data-subject]').forEach(input => {
          input.onchange = input.oninput = () => {
            const [index, field] = input.dataset.subject.split(':');
            subjects[Number(index)][field] = input.value;
            if (field === 'kind') drawSubjects();
          };
        });
        box.querySelectorAll('[data-remove-subject]').forEach(button => button.onclick = () => { subjects.splice(Number(button.dataset.removeSubject), 1); drawSubjects(); });
      };
      overlay.querySelector('#rbacAddSubject').onclick = () => { subjects.push({kind: 'ServiceAccount', name: '', namespace: selectedNamespace || 'default'}); drawSubjects(); };
      drawSubjects();
    };

    const drawSpecific = () => {
      if (kind === 'serviceaccounts') drawPullSecrets();
      else if (kind === 'roles' || kind === 'clusterroles') drawRules();
      else drawBindings();
    };
    drawSpecific();

    const namespaceSelect = overlay.querySelector('#rbacNamespace');
    if (namespaceSelect && !editing) namespaceSelect.onchange = () => {
      selectedNamespace = namespaceSelect.value;
      if (kind === 'rolebindings') subjects.forEach(subject => { if (subject.kind === 'ServiceAccount') subject.namespace = selectedNamespace; });
      drawSpecific();
      const yaml = overlay.querySelector('#rbacCreateYaml');
      if (yaml) yaml.placeholder = yamlTemplate(kind, selectedNamespace);
    };
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.querySelector('#rbacAdvancedYaml')?.addEventListener('click', () => {
      if (!canRbac(kind, 'patch') || !canRbac(kind, 'get')) return deniedRbac();
      overlay.classList.add('operation-context-parent');
      yaml(current.apiKind, current.namespaced ? selectedNamespace : '', name);
    });
    overlay.querySelectorAll('[data-rbac-mode]').forEach(button => button.onclick = () => {
      mode = button.dataset.rbacMode;
      overlay.querySelectorAll('[data-rbac-mode]').forEach(candidate => candidate.classList.toggle('on', candidate === button));
      overlay.querySelector('#rbacFormMode').classList.toggle('hidden', mode !== 'form');
      overlay.querySelector('#rbacYamlMode').classList.toggle('hidden', mode !== 'yaml');
    });

    const buildResource = () => {
      const nameValue = overlay.querySelector('#rbacName').value.trim();
      if (!nameValue) throw new Error('名称不能为空');
      const labels = labelEditor.read();
      const annotations = annotationEditor.read();
      let object = editing ? cleanResource(source) : {
        apiVersion: kind === 'serviceaccounts' ? 'v1' : 'rbac.authorization.k8s.io/v1',
        kind: current.title,
        metadata: {name: nameValue}
      };
      object.metadata.name = nameValue;
      if (current.namespaced) object.metadata.namespace = selectedNamespace;
      if (Object.keys(labels).length) object.metadata.labels = labels; else delete object.metadata.labels;
      if (Object.keys(annotations).length) object.metadata.annotations = annotations; else delete object.metadata.annotations;
      if (kind === 'serviceaccounts') {
        const automount = overlay.querySelector('#rbacAutomount').value;
        if (automount === 'inherit') delete object.automountServiceAccountToken;
        else object.automountServiceAccountToken = automount === 'true';
        const names = pullSecrets.map(value => value.trim()).filter(Boolean);
        if (new Set(names).size !== names.length) throw new Error('镜像拉取凭据不能重复');
        if (names.length) object.imagePullSecrets = names.map(value => ({name: value})); else delete object.imagePullSecrets;
      } else if (kind === 'roles' || kind === 'clusterroles') {
        if (aggregated) {
          delete object.rules;
        } else {
          if (!rules.length) throw new Error('至少添加一条权限规则');
          object.rules = rules.map((rule, index) => {
          const resources = csv(rule.resources);
          const nonResourceURLs = csv(rule.nonResourceURLs);
          if (!rule.verbs.length) throw new Error(`规则 ${index + 1} 至少选择一个动作`);
          if (!resources.length && !nonResourceURLs.length) throw new Error(`规则 ${index + 1} 必须填写资源`);
          if (resources.length && nonResourceURLs.length) throw new Error(`规则 ${index + 1} 不能同时设置资源与非资源 URL`);
          if (kind === 'roles' && nonResourceURLs.length) throw new Error('Role 不支持非资源 URL');
          const result = {verbs: [...rule.verbs]};
          if (resources.length) {
            result.apiGroups = csv(rule.apiGroups);
            if (!result.apiGroups.length) result.apiGroups = [''];
            result.resources = resources;
            const names = csv(rule.resourceNames);
            if (names.length) result.resourceNames = names;
          } else result.nonResourceURLs = nonResourceURLs;
            return result;
          });
        }
      } else if (kind === 'rolebindings' || kind === 'clusterrolebindings') {
        const cleanSubjects = subjects.map((subject, index) => {
          if (!subject.name?.trim()) throw new Error(`主体 ${index + 1} 的名称不能为空`);
          if (subject.kind === 'ServiceAccount') return {kind: 'ServiceAccount', name: subject.name.trim(), namespace: (subject.namespace || selectedNamespace || 'default').trim()};
          return {kind: subject.kind, name: subject.name.trim(), apiGroup: 'rbac.authorization.k8s.io'};
        });
        if (!cleanSubjects.length) throw new Error('至少添加一个授权主体');
        const identities = cleanSubjects.map(subject => `${subject.kind}/${subject.namespace || ''}/${subject.name}`);
        if (new Set(identities).size !== identities.length) throw new Error('授权主体不能重复');
        object.subjects = cleanSubjects;
        if (!editing) {
          const roleKind = overlay.querySelector('#rbacRoleKind').value;
          const roleName = overlay.querySelector('#rbacRoleCustom').value.trim() || overlay.querySelector('#rbacRoleName').value;
          if (!roleName) throw new Error('请选择或输入角色名称');
          object.roleRef = {apiGroup: 'rbac.authorization.k8s.io', kind: roleKind, name: roleName};
        }
      }
      return object;
    };

    save.onclick = async () => {
      if (!canRbac(kind, editing ? 'patch' : 'create')) return deniedRbac();
      save.disabled = true;
      save.textContent = editing ? '校验并更新中…' : '校验并创建中…';
      error.classList.add('hidden');
      try {
        const body = mode === 'yaml' ? overlay.querySelector('#rbacCreateYaml').value : JSON.stringify(buildResource(), null, 2);
        if (!body.trim()) throw Error('请输入 YAML');
        await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body});
        overlay.remove();
        await loadRbacResources(true);
        toast(`${current.title} 已${editing ? '更新' : '创建'}`);
      } catch (cause) {
        error.textContent = cause.message || String(cause);
        error.classList.remove('hidden');
        save.disabled = false;
        save.textContent = editing ? '校验并更新' : '校验并创建';
      }
    };
  };

  window.rbacDelete = function(kind, namespace, name) {
    const current = definitions[kind];
    if (!current) return;
    if (!canRbac(kind, 'delete')) return deniedRbac();
    const item = resourceFor(kind, namespace, name);
    const system = isSystemResource(item);
    return window.openTypedDelete(current.apiKind, current.namespaced ? namespace : '', name, {
      reload: false,
      warning: system
        ? '这是 Kubernetes 系统 RBAC 对象。删除或改动可能导致控制器、节点或平台组件立即失去权限。'
        : kind === 'clusterroles' || kind === 'clusterrolebindings'
        ? '这是集群级权限对象，删除可能立即影响多个命名空间和主体的访问能力。'
        : '删除后相关主体可能立即失去 Kubernetes API 访问权限。',
      onSuccess: async () => loadRbacResources(true),
      successText: `${current.title} 删除请求已提交`
    });
  };

  window.rbacPermissionCheck = function() {
    const current = def();
    const overlay = document.createElement('div');
    const defaultNamespace = current.namespaced ? (state.namespace === 'all' ? 'default' : state.namespace) : '';
    const defaultResource = state.kind === 'serviceaccounts' ? 'serviceaccounts' : state.kind;
    overlay.className = 'manage-modal rbac-check-overlay';
    overlay.innerHTML = `<div class="manage-card rbac-check-card"><div class="manage-head"><div><h2>RBAC 权限测试</h2><p>使用 Kubernetes SubjectAccessReview 验证实际授权结果</p></div><button class="close" type="button">×</button></div><div class="form-grid"><label>测试身份<select id="rbacCheckMode"><option value="self">当前平台凭据</option><option value="subject">指定用户或组</option></select></label><label>动作<select id="rbacCheckVerb">${['get','list','watch','create','update','patch','delete','impersonate','bind','escalate'].map(value => `<option>${value}</option>`).join('')}</select></label><label>API Group<input id="rbacCheckGroup" value="${state.kind === 'serviceaccounts' ? '' : 'rbac.authorization.k8s.io'}" placeholder="核心 API 留空"></label><label>资源<input id="rbacCheckResource" value="${e(defaultResource)}" placeholder="例如 pods"></label><label>命名空间<input id="rbacCheckNamespace" value="${e(defaultNamespace)}" placeholder="集群级资源留空"></label><label>资源名称（可选）<input id="rbacCheckName" placeholder="留空检查集合权限"></label></div><section id="rbacSubjectCheckFields" class="section-box hidden"><h4>指定主体</h4><div class="form-grid"><label>用户名<input id="rbacCheckUser" placeholder="例如 alice@example.com"></label><label>用户组（每行一个）<textarea id="rbacCheckGroups" class="mini-area" placeholder="developers\nsystem:authenticated"></textarea></label></div></section><div id="rbacCheckResult" class="rbac-check-result idle"><b>等待测试</b><span>结果由目标 Kubernetes API Server 返回</span></div><div class="form-footer"><button class="action-btn close" type="button">关闭</button><button class="action-btn primary-action" id="rbacRunCheck" type="button">执行权限测试</button></div></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    const mode = overlay.querySelector('#rbacCheckMode');
    mode.onchange = () => overlay.querySelector('#rbacSubjectCheckFields').classList.toggle('hidden', mode.value !== 'subject');
    overlay.querySelector('#rbacRunCheck').onclick = async () => {
      const button = overlay.querySelector('#rbacRunCheck');
      const result = overlay.querySelector('#rbacCheckResult');
      const subjectMode = mode.value === 'subject';
      const body = {
        verb: overlay.querySelector('#rbacCheckVerb').value,
        resource: overlay.querySelector('#rbacCheckResource').value.trim(),
        apiGroup: overlay.querySelector('#rbacCheckGroup').value.trim(),
        namespace: overlay.querySelector('#rbacCheckNamespace').value.trim(),
        name: overlay.querySelector('#rbacCheckName').value.trim()
      };
      if (subjectMode) {
        body.user = overlay.querySelector('#rbacCheckUser').value.trim();
        body.groups = lines(overlay.querySelector('#rbacCheckGroups').value);
        if (!body.user && !body.groups.length) {
          result.className = 'rbac-check-result denied';
          result.innerHTML = '<b>请输入用户或用户组</b><span>指定主体测试至少需要一个身份字段</span>';
          return;
        }
      }
      button.disabled = true;
      button.textContent = '正在测试…';
      result.className = 'rbac-check-result checking';
      result.innerHTML = '<b>正在请求 API Server</b><span>计算当前角色与绑定后的实际权限</span>';
      try {
        const response = await api('/api/rbac/check', {method: 'POST', body: JSON.stringify(body)});
        const allowed = response.allowed === true && response.denied !== true;
        result.className = `rbac-check-result ${allowed ? 'allowed' : 'denied'}`;
        result.innerHTML = `<b>${allowed ? '允许访问' : '拒绝访问'}</b><span>${e(response.reason || response.evaluationError || (allowed ? 'RBAC 规则允许此操作' : '没有匹配的允许规则'))}</span><dl><dt>模式</dt><dd>${e(response.mode === 'subject' ? '指定主体' : '当前凭据')}</dd><dt>请求</dt><dd>${e(`${body.verb} ${body.apiGroup ? `${body.apiGroup}/` : ''}${body.resource}${body.name ? `/${body.name}` : ''}`)}</dd><dt>范围</dt><dd>${e(body.namespace || '集群级')}</dd></dl>`;
      } catch (cause) {
        result.className = 'rbac-check-result denied';
        result.innerHTML = `<b>权限测试失败</b><span>${e(cause.message || String(cause))}</span>`;
      } finally {
        button.disabled = false;
        button.textContent = '重新测试';
      }
    };
  };

  const previousModule = module;
  module = function(nextView) {
    if (nextView !== 'rbac') return previousModule(nextView);
    renderRbacView(true);
  };

  document.querySelectorAll('[data-rbac]').forEach(button => {
    button.onclick = event => {
      event.preventDefault();
      event.stopPropagation();
      if (!canOpenRbac(button.dataset.rbac)) return deniedRbac();
      state.kind = definitions[button.dataset.rbac] ? button.dataset.rbac : 'serviceaccounts';
      state.page = 1;
      state.search = '';
      state.namespace = 'all';
      localStorage.setItem('kubemanager.rbacKind', state.kind);
      localStorage.setItem('kubemanager.navOpen.rbac', 'true');
      module('rbac');
      if (window.innerWidth <= 900) {
        document.querySelector('.sidebar')?.classList.remove('mobile-open');
        document.querySelector('.nav-backdrop')?.classList.remove('open');
      }
    };
  });

  const nav = document.querySelector('#rbacNav');
  if (nav) nav.onclick = event => {
    event.preventDefault();
    event.stopPropagation();
    if (view === 'rbac') {
      const group = document.querySelector('.rbac-nav-group');
      const open = !group?.classList.contains('open');
      group?.classList.toggle('open', open);
      nav.setAttribute('aria-expanded', String(open));
      localStorage.setItem('kubemanager.navOpen.rbac', String(open));
    } else module('rbac');
  };

  if (localStorage.getItem('kubemanager.view') === 'rbac') {
    view = 'rbac';
    queueMicrotask(() => module('rbac'));
  }
})();
