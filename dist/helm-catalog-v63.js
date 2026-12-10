(() => {
  const sections = new Set(['apps', 'repositories', 'store']);
  let helmCatalogSection = sections.has(localStorage.getItem('kubemanager.helmSection')) ? localStorage.getItem('kubemanager.helmSection') : 'apps';
  let repositories = [];
  let storeItems = [];
  let storeQuery = '';
  let storeRepository = '';
  let storePage = 1;
  const savedStorePageSize = Number(localStorage.getItem('kubemanager.helmStorePageSize'));
  let storePageSize = [10, 20, 50, 100].includes(savedStorePageSize) ? savedStorePageSize : 10;
  let storeTotal = 0;
  let storeController = null;

  const sectionMeta = {
    apps: ['Helm 应用', '查看、升级、回滚和卸载集群中的 Helm Release', '浏览 Helm 商店'],
    repositories: ['Helm 仓库', '管理 Chart 仓库、认证信息与索引同步周期', '＋ 添加仓库'],
    store: ['Helm 商店', '从已同步仓库中检索、预览并安装 Chart', '↻ 刷新商店']
  };

  function setHelmSection(section) {
    if (!sections.has(section)) section = 'apps';
    helmCatalogSection = section;
    localStorage.setItem('kubemanager.helmSection', section);
    module('helm');
  }

  function syncHelmNavigation() {
    const group = document.querySelector('.helm-nav-group');
    if (!group) return;
    const scoped = Boolean(window.kubemanagerHasNamespaceScope?.());
    const user = window.kubemanagerCurrentUser;
    const deniedByRole = Boolean(user && user.roleId !== user.role && Array.isArray(user.platformModules) && !user.platformModules.includes('helm'));
    group.classList.toggle('helm-access-hidden', scoped || deniedByRole);
    if (view !== 'helm') return;
    document.querySelectorAll('#nav button').forEach(button => button.classList.remove('active'));
    group.classList.add('open');
    group.querySelector(':scope > button')?.classList.add('active');
    group.querySelector(':scope > button')?.setAttribute('aria-expanded', 'true');
    group.querySelectorAll('[data-helm]').forEach(button => button.classList.toggle('active', button.dataset.helm === helmCatalogSection));
  }

  function bindHelmNavigation() {
    document.querySelectorAll('.helm-nav-group [data-helm]').forEach(button => {
      button.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        setHelmSection(button.dataset.helm);
      };
    });
    syncHelmNavigation();
  }

  function helmApplicationsView() {
    setTimeout(() => helmLoad(), 0);
    return `${filterBar([
      searchInput(helmSearch, "helmSearch=this.value;renderHelmRows()", '按 Release、Chart 或应用版本匹配'),
      `<label class="resource-filter"><span>命名空间</span><select id="helmNsFilter" onchange="helmNamespace=this.value;renderHelmRows()"><option value="all">全部命名空间</option>${[...new Set(helmRows.map(item => item.namespace))].map(namespace => `<option value="${e(namespace)}" ${namespace === helmNamespace ? 'selected' : ''}>${e(namespace)}</option>`).join('')}</select></label>`,
      selectFilter('状态', helmStatus, "helmStatus=this.value;renderHelmRows()", [['all','全部状态'],['deployed','已部署'],['failed','失败'],['pending-install','等待安装'],['pending-upgrade','等待升级'],['pending-rollback','等待回滚'],['pending-uninstall','等待卸载'],['uninstalling','卸载中'],['superseded','已替代'],['uninstalled','已卸载'],['unknown','未知']])
    ])}<article class="panel"><div id="helmContent" class="empty-state">正在读取 Helm Release…</div></article>`;
  }

  function helmRepositoriesView() {
    setTimeout(loadHelmCatalogRepositories, 0);
    return `<article class="panel"><div id="helmRepositoryContent" class="empty-state">正在读取 Helm 仓库…</div></article>`;
  }

  function helmStoreView() {
    setTimeout(loadHelmStore, 0);
    return `<div class="resource-filterbar helm-store-filter helm-store-filter-v86"><label class="resource-search"><span>Chart 检索</span><div>⌕ <input id="helmStoreSearch" value="${e(storeQuery)}" placeholder="按名称、仓库、说明或关键字模糊检索"></div></label><label class="resource-filter"><span>仓库</span><select id="helmStoreRepository"><option value="">全部仓库</option>${repositories.map(repository => `<option value="${e(repository.id)}" ${repository.id === storeRepository ? 'selected' : ''}>${e(repository.name)}</option>`).join('')}</select></label><label class="resource-filter helm-page-size"><span>每页</span><select id="helmStorePageSize">${[10,20,50,100].map(size => `<option value="${size}" ${storePageSize === size ? 'selected' : ''}>${size}</option>`).join('')}</select></label><button class="clear-filters" id="helmStoreClear">清空条件</button></div><div id="helmStoreContent" class="helm-store-grid"><div class="empty-state">正在读取 Chart…</div></div><div id="helmStorePager" class="pagination"></div>`;
  }

  helmView = function() {
    if (helmCatalogSection === 'repositories') return helmRepositoriesView();
    if (helmCatalogSection === 'store') return helmStoreView();
    return helmApplicationsView();
  };

  const previousModule = module;
  module = function(nextView) {
    previousModule(nextView);
    if (nextView !== 'helm') {
      syncHelmNavigation();
      return;
    }
    const [title, description, action] = sectionMeta[helmCatalogSection];
    const toolbar = document.querySelector('#moduleView .module-toolbar');
    if (toolbar) {
      toolbar.querySelector('h1').textContent = title;
      let paragraph = toolbar.querySelector('p');
      if (!paragraph) {
        paragraph = document.createElement('p');
        toolbar.querySelector(':scope > div')?.append(paragraph);
      }
      if (paragraph) paragraph.textContent = description;
      const actions = toolbar.querySelector('.toolbar-actions');
      const create = toolbar.querySelector('#createBtn');
      let syncButton = toolbar.querySelector('#helmCatalogRefresh');
      if (!syncButton && actions) {
        syncButton = document.createElement('button');
        syncButton.id = 'helmCatalogRefresh';
        syncButton.className = 'action-btn';
        actions.insertBefore(syncButton, create || null);
      }
      if (syncButton) {
        syncButton.textContent = '↻ 刷新';
        syncButton.onclick = () => {
          if (helmCatalogSection === 'apps') helmLoad();
          if (helmCatalogSection === 'repositories') loadHelmCatalogRepositories();
          if (helmCatalogSection === 'store') loadHelmStore();
        };
      }
      if (create) {
        create.textContent = action;
        create.onclick = () => {
          if (helmCatalogSection === 'apps') setHelmSection('store');
          if (helmCatalogSection === 'repositories') openHelmRepositoryForm();
          if (helmCatalogSection === 'store') loadHelmStore();
        };
      }
    }
    syncHelmNavigation();
    if (helmCatalogSection === 'store') bindHelmStoreFilters();
  };

  async function loadHelmCatalogRepositories() {
    const box = document.querySelector('#helmRepositoryContent');
    if (box) box.innerHTML = '<div class="empty-state">正在读取 Helm 仓库…</div>';
    try {
      const result = await api('/api/helm/repositories');
      repositories = result.items || [];
      renderHelmCatalogRepositories();
      if (helmCatalogSection === 'store') {
        const select = document.querySelector('#helmStoreRepository');
        if (select) select.innerHTML = `<option value="">全部仓库</option>${repositories.map(repository => `<option value="${e(repository.id)}" ${repository.id === storeRepository ? 'selected' : ''}>${e(repository.name)}</option>`).join('')}`;
      }
    } catch (cause) {
      if (box) box.innerHTML = `<div class="empty-state">读取失败：${e(cause.message)}</div>`;
    }
  }

  function repositoryStatus(repository) {
    const labels = {ready:'已就绪', syncing:'同步中', pending:'等待同步', error:'同步失败'};
    const warning = repository.status === 'error' || repository.status === 'pending';
    return `<span class="badge ${warning ? 'warning' : repository.status === 'ready' ? '' : 'info'}">${e(labels[repository.status] || repository.status || '未知')}</span>`;
  }

  function formatTimestamp(value) {
    const timestamp = Number(value);
    if (!timestamp) return '尚未同步';
    return new Date(timestamp).toLocaleString();
  }

  function renderHelmCatalogRepositories() {
    const box = document.querySelector('#helmRepositoryContent');
    if (!box) return;
    box.className = 'table-wrap helm-repository-table';
    box.innerHTML = `<table class="resource-table"><thead><tr><th>仓库</th><th>认证 / TLS</th><th>同步周期</th><th>最后同步</th><th>Chart</th><th>状态</th><th>操作</th></tr></thead><tbody>${repositories.map(repository => `<tr><td class="resource-name"><b>${e(repository.name)}</b><span title="${e(repository.url)}">${e(repository.url)}</span></td><td>${repository.username ? `${e(repository.username)}${repository.hasPassword ? ' · 已保存密码' : ''}` : '匿名'}${repository.insecureSkipTLS ? '<br><span class="badge warning">跳过 TLS 校验</span>' : ''}</td><td>${e(repository.syncIntervalMinutes)} 分钟</td><td>${e(formatTimestamp(repository.lastSyncAt))}</td><td><b>${e(repository.chartCount || 0)}</b></td><td>${repositoryStatus(repository)}${repository.syncError ? `<button class="helm-error-detail" title="${e(repository.syncError)}">查看原因</button>` : ''}</td><td><div class="row-actions"><button onclick="syncHelmRepository('${e(repository.id)}')">同步</button><button onclick="openHelmRepositoryForm('${e(repository.id)}')">修改</button><button class="danger" onclick="deleteHelmRepository('${e(repository.id)}')">删除</button></div></td></tr>`).join('') || '<tr><td colspan="7" class="empty-state">尚未配置 Helm 仓库</td></tr>'}</tbody></table>`;
  }

  function openHelmRepositoryForm(id = '') {
    const repository = repositories.find(item => item.id === id);
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card helm-repository-form"><div class="manage-head"><div><h2>${repository ? '修改 Helm 仓库' : '添加 Helm 仓库'}</h2><p>仓库定义保存在平台数据存储中，认证凭据不会返回浏览器。</p></div><button class="close" type="button">×</button></div><div class="form-grid"><label>名称<input id="helmRepoName" value="${e(repository?.name || '')}" placeholder="例如 bitnami"></label><label>同步周期（分钟）<input id="helmRepoInterval" type="number" min="5" max="10080" value="${e(repository?.syncIntervalMinutes || 60)}"></label><label class="full">仓库 URL<input id="helmRepoURL" value="${e(repository?.url || '')}" placeholder="https://charts.example.com/stable"></label><label>用户名（可选）<input id="helmRepoUsername" value="${e(repository?.username || '')}" autocomplete="off"></label><label>密码 / Token（可选）<input id="helmRepoPassword" type="password" value="" placeholder="${repository?.hasPassword ? '已保存；留空表示保持不变' : '未配置'}" autocomplete="new-password"></label><label class="full inline-check"><input id="helmRepoSkipTLS" type="checkbox" ${repository?.insecureSkipTLS ? 'checked' : ''}> 跳过 TLS 证书校验（仅用于可信内网或自签名仓库）</label>${repository?.hasPassword ? '<label class="full inline-check"><input id="helmRepoClearPassword" type="checkbox"> 清除已保存的密码 / Token</label>' : ''}</div><div id="helmRepoFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="helmRepoSave" type="button">保存并同步</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.querySelector('#helmRepoSave').onclick = async event => {
      const button = event.currentTarget;
      const error = overlay.querySelector('#helmRepoFormError');
      const payload = {
        id: repository?.id || '',
        name: overlay.querySelector('#helmRepoName').value.trim(),
        url: overlay.querySelector('#helmRepoURL').value.trim(),
        username: overlay.querySelector('#helmRepoUsername').value.trim(),
        password: overlay.querySelector('#helmRepoPassword').value,
        clearPassword: Boolean(overlay.querySelector('#helmRepoClearPassword')?.checked),
        insecureSkipTLS: overlay.querySelector('#helmRepoSkipTLS').checked,
        syncIntervalMinutes: Number(overlay.querySelector('#helmRepoInterval').value)
      };
      if (!payload.name || !payload.url) {
        error.textContent = '请填写仓库名称和 URL';
        error.classList.remove('hidden');
        return;
      }
      button.disabled = true;
      button.textContent = '保存中…';
      error.classList.add('hidden');
      try {
        await api(repository ? `/api/helm/repositories?id=${encodeURIComponent(repository.id)}` : '/api/helm/repositories', {method: repository ? 'PUT' : 'POST', body: JSON.stringify(payload)});
        close();
        await loadHelmCatalogRepositories();
        toast(repository ? '仓库已更新，正在同步索引' : '仓库已添加，正在同步索引');
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '保存并同步';
      }
    };
  }

  async function syncHelmRepository(id) {
    const repository = repositories.find(item => item.id === id);
    if (!repository) return;
    repository.status = 'syncing';
    renderHelmCatalogRepositories();
    try {
      await api(`/api/helm/repositories/sync?id=${encodeURIComponent(id)}`, {method:'POST', body:'{}'});
      await loadHelmCatalogRepositories();
      toast(`${repository.name} 索引同步完成`);
    } catch (cause) {
      toast(cause.message);
      await loadHelmCatalogRepositories();
    }
  }

  function deleteHelmRepository(id) {
    const repository = repositories.find(item => item.id === id);
    if (!repository) return;
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>删除 Helm 仓库</h2><p>缓存的 Chart 索引将同时删除，不会卸载已安装的 Release。</p></div><button class="close">×</button></div><label class="confirm-name-field">输入 <b>${e(repository.name)}</b> 确认删除<input id="helmRepoDeleteName" autocomplete="off"></label><div id="helmRepoDeleteError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn danger" id="helmRepoDeleteConfirm" disabled>确认删除</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    const input = overlay.querySelector('#helmRepoDeleteName');
    const button = overlay.querySelector('#helmRepoDeleteConfirm');
    input.oninput = () => { button.disabled = input.value !== repository.name; };
    button.onclick = async () => {
      button.disabled = true;
      try {
        await api(`/api/helm/repositories?id=${encodeURIComponent(id)}`, {method:'DELETE'});
        close();
        await loadHelmCatalogRepositories();
        toast('Helm 仓库已删除');
      } catch (cause) {
        const error = overlay.querySelector('#helmRepoDeleteError');
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
      }
    };
  }

  function bindHelmStoreFilters() {
    const search = document.querySelector('#helmStoreSearch');
    const repository = document.querySelector('#helmStoreRepository');
    const pageSize = document.querySelector('#helmStorePageSize');
    const clear = document.querySelector('#helmStoreClear');
    let timer = 0;
    if (search) search.oninput = event => {
      storeQuery = event.target.value;
      storePage = 1;
      clearTimeout(timer);
      timer = setTimeout(loadHelmStore, 220);
    };
    if (repository) repository.onchange = event => { storeRepository = event.target.value; storePage = 1; loadHelmStore(); };
    if (pageSize) pageSize.onchange = event => { storePageSize = [10,20,50,100].includes(Number(event.target.value)) ? Number(event.target.value) : 10; localStorage.setItem('kubemanager.helmStorePageSize', String(storePageSize)); storePage = 1; loadHelmStore(); };
    if (clear) clear.onclick = () => { storeQuery = ''; storeRepository = ''; storePage = 1; module('helm'); };
  }

  async function loadHelmStore() {
    if (!repositories.length) {
      try { repositories = (await api('/api/helm/repositories')).items || []; } catch (_) {}
    }
    const repositorySelect = document.querySelector('#helmStoreRepository');
    if (repositorySelect) repositorySelect.innerHTML = `<option value="">全部仓库</option>${repositories.map(repository => `<option value="${e(repository.id)}" ${repository.id === storeRepository ? 'selected' : ''}>${e(repository.name)}</option>`).join('')}`;
    storeController?.abort();
    storeController = new AbortController();
    const query = new URLSearchParams({q:storeQuery, page:String(storePage), pageSize:String(storePageSize)});
    if (storeRepository) query.set('repositoryId', storeRepository);
    const box = document.querySelector('#helmStoreContent');
    if (box) box.classList.add('is-loading');
    try {
      const result = await api(`/api/helm/catalog?${query}`, {signal:storeController.signal});
      storeItems = result.items || [];
      storeTotal = Number(result.total || 0);
      renderHelmStore();
    } catch (cause) {
      if (cause?.name === 'AbortError') return;
      if (box) box.innerHTML = `<div class="empty-state helm-store-empty">读取失败：${e(cause.message)}</div>`;
    } finally {
      box?.classList.remove('is-loading');
    }
  }

  function chartKey(chart) {
    return `${chart.repositoryId}\u0000${chart.name}`;
  }

  function renderHelmStore() {
    const box = document.querySelector('#helmStoreContent');
    if (!box) return;
    box.className = 'helm-store-grid';
    box.innerHTML = storeItems.map(chart => `<article class="helm-chart-card" tabindex="0" role="button" data-helm-chart-repository="${e(chart.repositoryId)}" data-helm-chart-name="${e(chart.name)}"><div class="helm-chart-icon">${chart.icon ? `<img src="${e(chart.icon)}" loading="lazy" alt="" onerror="this.remove();this.parentElement.textContent='◈'">` : '◈'}</div><div class="helm-chart-copy"><div class="helm-chart-heading"><h3>${e(chart.name)}</h3>${chart.deprecated ? '<span class="badge warning">已弃用</span>' : ''}</div><p>${e(chart.description || '该 Chart 暂无说明')}</p><div class="helm-chart-meta"><span>${e(chart.repositoryName)}</span><span>Chart ${e(chart.version || '—')}</span><span>App ${e(chart.appVersion || '—')}</span></div>${chart.keywords?.length ? `<div class="helm-chart-keywords">${chart.keywords.slice(0,4).map(keyword => `<i>${e(keyword)}</i>`).join('')}</div>` : ''}</div><button class="action-btn primary-action" type="button">预览安装</button></article>`).join('') || `<div class="empty-state helm-store-empty">${repositories.length ? '没有匹配条件的 Chart' : '<b>Helm 商店暂无可用 Chart</b><span>请先在「Helm 仓库」中添加并同步仓库索引；已安装的 Release 请在「Helm 应用」中查看。</span>'}</div>`;
    box.onclick = event => {
      const card = event.target.closest('[data-helm-chart-repository][data-helm-chart-name]');
      if (card) openHelmChart(card.dataset.helmChartRepository, card.dataset.helmChartName);
    };
    box.onkeydown = event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.target.closest('button')) return;
      const card = event.target.closest('[data-helm-chart-repository][data-helm-chart-name]');
      if (!card) return;
      event.preventDefault();
      openHelmChart(card.dataset.helmChartRepository, card.dataset.helmChartName);
    };
    const pages = Math.max(1, Math.ceil(storeTotal / storePageSize));
    const pager = document.querySelector('#helmStorePager');
    if (pager) pager.innerHTML = `<button class="action-btn" ${storePage <= 1 ? 'disabled' : ''} onclick="changeHelmStorePage(-1)">上一页</button><span>第 ${storePage} / ${pages} 页 · ${storeTotal} 个 Chart</span><button class="action-btn" ${storePage >= pages ? 'disabled' : ''} onclick="changeHelmStorePage(1)">下一页</button>`;
  }

  function changeHelmStorePage(delta) {
    const pages = Math.max(1, Math.ceil(storeTotal / storePageSize));
    storePage = Math.max(1, Math.min(pages, storePage + delta));
    loadHelmStore();
  }

  function findStoreChart(repositoryID, name) {
    return storeItems.find(chart => chartKey(chart) === `${repositoryID}\u0000${name}`);
  }

  function parseValuesFields(source) {
    const lines = String(source || '').split('\n');
    const stack = [];
    const fields = [];
    lines.forEach((line, index) => {
      if (!line.trim() || line.trimStart().startsWith('#') || line.trimStart().startsWith('-')) return;
      const match = line.match(/^(\s*)([A-Za-z0-9_.-]+):(.*)$/);
      if (!match) return;
      const indent = match[1].length;
      const key = match[2];
      const raw = match[3].trim();
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      if (!raw || raw === '|' || raw === '>' || raw.startsWith('{') || raw.startsWith('[') || raw === 'null' || raw === '~') {
        stack.push({indent, key});
        return;
      }
      if (fields.length >= 100) return;
      fields.push({index, indent, key, path:[...stack.map(item => item.key), key].join('.'), value:raw, prefix:`${match[1]}${key}: `});
    });
    return {lines, fields};
  }

  function valuesFormMarkup(values) {
    const parsed = parseValuesFields(values);
    if (!parsed.fields.length) return '<div class="empty-state">默认 Values 没有可安全表单化的标量字段，请使用 Values YAML 编辑。</div>';
    return `<div class="helm-values-form">${parsed.fields.map(field => {
      const raw = field.value;
      const boolean = raw === 'true' || raw === 'false';
      const numeric = /^-?(?:\d+\.?\d*|\.\d+)$/.test(raw);
      const input = boolean ? `<select data-values-line="${field.index}"><option value="true" ${raw === 'true' ? 'selected' : ''}>true</option><option value="false" ${raw === 'false' ? 'selected' : ''}>false</option></select>` : `<input data-values-line="${field.index}" ${numeric ? 'type="number" step="any"' : 'type="text"'} value="${e(raw)}">`;
      return `<label title="${e(field.path)}"><span>${e(field.path)}</span>${input}</label>`;
    }).join('')}</div>`;
  }

  async function openHelmChart(repositoryID, name) {
    const chart = findStoreChart(repositoryID, name);
    if (!chart) return;
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card helm-store-install"><div class="manage-head"><div class="helm-install-title"><div class="helm-chart-icon">${chart.icon ? `<img src="${e(chart.icon)}" alt="" onerror="this.remove();this.parentElement.textContent='◈'">` : '◈'}</div><div><h2>${e(chart.name)}</h2><p>${e(chart.repositoryName)} · ${e(chart.description || 'Helm Chart')}</p></div></div><button class="close">×</button></div><div class="form-grid helm-install-basics"><label>Release 名称<input id="helmStoreRelease" value="${e(chart.name.replace(/[^a-zA-Z0-9.-]+/g, '-').toLowerCase())}"></label><label>命名空间<select id="helmStoreNamespace">${it('namespaces').map(item => `<option value="${e(item.metadata.name)}" ${item.metadata.name === 'default' ? 'selected' : ''}>${e(item.metadata.name)}</option>`).join('') || '<option value="default">default</option>'}</select></label><label>Chart 版本<select id="helmStoreVersion">${(chart.versions || [chart.version]).map(version => `<option value="${e(version)}" ${version === chart.version ? 'selected' : ''}>${e(version)}</option>`).join('')}</select></label><label>应用版本<input value="${e(chart.appVersion || '—')}" disabled></label></div><div class="helm-values-tabs"><button class="on" data-values-tab="form">表单配置</button><button data-values-tab="yaml">Values YAML</button></div><section id="helmValuesFormPane" class="helm-values-pane"><div class="empty-state">正在读取默认 Values…</div></section><section id="helmValuesYAMLPan" class="helm-values-pane hidden"><textarea id="helmStoreValues" class="helm-code-editor" spellcheck="false"></textarea></section><div class="helm-option-grid"><label><input id="helmStoreWait" type="checkbox" checked> 等待资源就绪</label><label><input id="helmStoreAtomic" type="checkbox"> 失败自动回滚</label><label>超时（秒）<input id="helmStoreTimeout" type="number" min="15" max="600" value="180"></label></div><div id="helmStoreInstallError" class="form-error hidden"></div><pre id="helmStorePreview" class="helm-manifest-preview hidden"></pre><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn" id="helmStoreRender">预览渲染清单</button><button class="action-btn primary-action" id="helmStoreInstall">安装 Chart</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    const textarea = overlay.querySelector('#helmStoreValues');
    const formPane = overlay.querySelector('#helmValuesFormPane');

    const bindFormFields = () => {
      formPane.querySelectorAll('[data-values-line]').forEach(input => input.oninput = () => {
        const parsed = parseValuesFields(textarea.value);
        const field = parsed.fields.find(item => item.index === Number(input.dataset.valuesLine));
        if (!field) return;
        parsed.lines[field.index] = field.prefix + input.value;
        textarea.value = parsed.lines.join('\n');
      });
    };
    const refreshForm = () => {
      formPane.innerHTML = valuesFormMarkup(textarea.value);
      bindFormFields();
    };
    const loadValues = async () => {
      formPane.innerHTML = '<div class="empty-state">正在读取默认 Values…</div>';
      try {
        const params = new URLSearchParams({repositoryId:chart.repositoryId, chart:chart.name, version:overlay.querySelector('#helmStoreVersion').value});
        const result = await api(`/api/helm/catalog/values?${params}`);
        textarea.value = result.valuesYaml || '';
        refreshForm();
      } catch (cause) {
        formPane.innerHTML = `<div class="empty-state">默认 Values 读取失败：${e(cause.message)}</div>`;
      }
    };
    overlay.querySelector('#helmStoreVersion').onchange = loadValues;
    overlay.querySelectorAll('[data-values-tab]').forEach(button => button.onclick = () => {
      overlay.querySelectorAll('[data-values-tab]').forEach(item => item.classList.toggle('on', item === button));
      const form = button.dataset.valuesTab === 'form';
      if (form) refreshForm();
      formPane.classList.toggle('hidden', !form);
      overlay.querySelector('#helmValuesYAMLPan').classList.toggle('hidden', form);
    });

    const payload = () => ({
      repositoryId: chart.repositoryId,
      chart: chart.name,
      version: overlay.querySelector('#helmStoreVersion').value,
      release: overlay.querySelector('#helmStoreRelease').value.trim(),
      namespace: overlay.querySelector('#helmStoreNamespace').value,
      valuesYaml: textarea.value,
      wait: overlay.querySelector('#helmStoreWait').checked,
      atomic: overlay.querySelector('#helmStoreAtomic').checked,
      timeoutSeconds: Number(overlay.querySelector('#helmStoreTimeout').value)
    });
    const showError = cause => {
      const error = overlay.querySelector('#helmStoreInstallError');
      error.textContent = cause.message;
      error.classList.remove('hidden');
    };
    overlay.querySelector('#helmStoreRender').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '渲染中…';
      try {
        const result = await api('/api/helm/catalog/render', {method:'POST', body:JSON.stringify(payload())});
        const preview = overlay.querySelector('#helmStorePreview');
        preview.textContent = result.manifest || '# 未生成清单';
        preview.classList.remove('hidden');
        overlay.querySelector('#helmStoreInstallError').classList.add('hidden');
      } catch (cause) { showError(cause); }
      finally { button.disabled = false; button.textContent = '预览渲染清单'; }
    };
    overlay.querySelector('#helmStoreInstall').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '安装中…';
      try {
        await api('/api/helm/catalog/install', {method:'POST', body:JSON.stringify(payload())});
        close();
        helmCatalogSection = 'apps';
        localStorage.setItem('kubemanager.helmSection', 'apps');
        module('helm');
        toast(`${chart.name} 已安装`);
      } catch (cause) {
        showError(cause);
        button.disabled = false;
        button.textContent = '安装 Chart';
      }
    };
    await loadValues();
  }

  Object.assign(window, {
    setHelmSection,
    loadHelmCatalogRepositories,
    openHelmRepositoryForm,
    syncHelmRepository,
    deleteHelmRepository,
    loadHelmStore,
    changeHelmStorePage,
    openHelmChart
  });

  bindHelmNavigation();
  new MutationObserver(syncHelmNavigation).observe(document.querySelector('.head-actions') || document.body, {childList:true, subtree:true});
})();
