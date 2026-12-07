(() => {
  const kinds = new Set(['service','ingress','ingressclass','gateway','gatewayclass','httproute']);
  const definitions = {
    ingressclass: {
      title: 'IngressClass',
      short: 'Ingress 入口类',
      resource: 'ingressclasses.networking.k8s.io',
      kind: 'ingressclass.networking.k8s.io',
      apiVersion: 'networking.k8s.io/v1',
      controller: 'k8s.io/ingress-nginx'
    },
    gatewayclass: {
      title: 'GatewayClass',
      short: 'Gateway 网关类',
      resource: 'gatewayclasses.gateway.networking.k8s.io',
      kind: 'gatewayclass.gateway.networking.k8s.io',
      apiVersion: 'gateway.networking.k8s.io/v1',
      controller: 'example.net/gateway-controller'
    }
  };
  const saved = localStorage.getItem('kubemanager.networkKind');
  let currentKind = kinds.has(saved) ? saved : 'service';
  let classSearch = '';
  let classItems = [];
  let classAvailable = true;

  Object.defineProperty(window, 'networkClassSearch', {
    configurable: true,
    get: () => classSearch,
    set: value => { classSearch = String(value || ''); }
  });

  const isClassKind = () => Boolean(definitions[currentKind]);
  const previousSetNetworkKind = window.setNetworkKind;
  window.setNetworkKind = kind => {
    if (!kinds.has(kind)) return;
    if (currentKind !== kind) {
      classItems = [];
      classAvailable = true;
    }
    currentKind = kind;
    localStorage.setItem('kubemanager.networkKind', kind);
    previousSetNetworkKind(kind);
  };

  const previousServices = services;
  services = function() {
    if (!isClassKind()) return previousServices();
    const def = definitions[currentKind];
    setTimeout(loadNetworkResources, 0);
    return cards([
      [def.title, classAvailable ? classItems.length : '未安装'],
      ['Controller', new Set(classItems.map(controllerName).filter(Boolean)).size],
      [currentKind === 'ingressclass' ? '默认入口类' : 'Accepted', classItems.filter(isReady).length],
      ['作用域', '集群']
    ]) + filterBar([
      searchInput(classSearch, "networkClassSearch=this.value;renderNetworkRows()")
    ]) + `<article class="panel network-scope-cluster"><div id="networkNotice"></div><div class="table-wrap"><table class="resource-table human-table"><thead id="networkHead"></thead><tbody id="networkRows"><tr><td colspan="6" class="empty-state">正在读取 ${e(def.title)}…</td></tr></tbody></table></div></article>`;
  };

  const previousLoadNetworkResources = window.loadNetworkResources;
  window.loadNetworkResources = async function() {
    if (!isClassKind()) return previousLoadNetworkResources();
    const requestedKind = currentKind;
    const requestedCluster = currentClusterId;
    const def = definitions[requestedKind];
    try {
      const result = await api(`/api/custom?resource=${encodeURIComponent(def.resource)}`);
      if (currentKind !== requestedKind || currentClusterId !== requestedCluster || view !== 'services') return;
      classItems = result.items || [];
      classAvailable = true;
    } catch (cause) {
      if (currentKind !== requestedKind || currentClusterId !== requestedCluster || view !== 'services') return;
      classItems = [];
      classAvailable = false;
      const notice = document.querySelector('#networkNotice');
      if (notice) notice.innerHTML = `<div class="network-unavailable"><b>${e(def.title)} API 当前不可用</b><span>${requestedKind === 'gatewayclass' ? '请先安装 Gateway API CRD；安装后列表会在刷新时自动发现。' : e(cause.message)}</span></div>`;
    }
    renderNetworkRows();
  };

  const previousRenderNetworkRows = window.renderNetworkRows;
  window.renderNetworkRows = function() {
    if (!isClassKind()) return previousRenderNetworkRows();
    const def = definitions[currentKind];
    const head = document.querySelector('#networkHead');
    const body = document.querySelector('#networkRows');
    const notice = document.querySelector('#networkNotice');
    if (!head || !body) return;
    const summary = document.querySelector('#moduleView .resource-summary');
    if (summary) summary.outerHTML = cards([
      [def.title, classAvailable ? classItems.length : '未安装'],
      ['Controller', new Set(classItems.map(controllerName).filter(Boolean)).size],
      [currentKind === 'ingressclass' ? '默认入口类' : 'Accepted', classItems.filter(isReady).length],
      ['作用域', '集群']
    ]);
    if (notice && classAvailable) notice.innerHTML = '';
    const query = classSearch.trim().toLowerCase();
    const rows = classItems.filter(item => !query || `${item.metadata?.name || ''} ${controllerName(item)} ${parameterText(item)}`.toLowerCase().includes(query));
    if (currentKind === 'ingressclass') {
      head.innerHTML = '<tr><th>名称</th><th>Controller</th><th>默认类</th><th>参数引用</th><th>创建时间</th><th>操作</th></tr>';
      body.innerHTML = rows.map(item => `<tr class="network-class-row"><td class="resource-name"><b>${e(item.metadata.name)}</b><span>IngressClass · 集群级</span></td><td class="network-class-controller" title="${e(item.spec?.controller || '')}">${e(item.spec?.controller || '—')}</td><td>${isReady(item) ? '<span class="badge">默认</span>' : '—'}</td><td class="network-class-parameters">${e(parameterText(item))}</td><td>${e(formatAge(item.metadata?.creationTimestamp))}</td><td>${classActions(def, item)}</td></tr>`).join('') || emptyClass(def.title);
      return;
    }
    head.innerHTML = '<tr><th>名称</th><th>Controller</th><th>Accepted</th><th>参数引用</th><th>支持能力</th><th>创建时间</th><th>操作</th></tr>';
    body.innerHTML = rows.map(item => { const accepted = (item.status?.conditions || []).find(x => x.type === 'Accepted'); const features = (item.status?.supportedFeatures || []).map(feature => feature.name || feature).filter(Boolean); return `<tr class="network-class-row"><td class="resource-name clickable-name" onclick="networkClassDetail('${e(item.metadata.name)}')"><b>${e(item.metadata.name)}</b><span>GatewayClass · 点击查看 Controller 状态</span></td><td class="network-class-controller" title="${e(item.spec?.controllerName || '')}">${e(item.spec?.controllerName || '—')}</td><td>${accepted ? `<span class="badge ${accepted.status === 'True' ? '' : 'warning'}">${e(accepted.reason || accepted.type)} · ${e(accepted.status)}</span><small class="gateway-class-message">${e(accepted.message || '')}</small>` : '<span class="badge info">等待 Controller</span>'}</td><td class="network-class-parameters">${e(parameterText(item))}</td><td><span class="gateway-class-features" title="${e(features.join(', '))}">${features.length ? `${features.slice(0, 2).map(e).join('、')}${features.length > 2 ? ` +${features.length - 2}` : ''}` : '—'}</span></td><td>${e(formatAge(item.metadata?.creationTimestamp))}</td><td>${classActions(def, item)}</td></tr>`; }).join('') || `<tr><td colspan="7" class="empty-state">${classAvailable ? `没有匹配的 ${e(def.title)}` : `${e(def.title)} API 尚未安装`}</td></tr>`;
  };

  window.networkClassDetail = function(name) {
    const item = classItems.find(value => value.metadata?.name === name);
    if (!item) return toast('GatewayClass 已不存在，请刷新列表');
    const conditions = item.status?.conditions || [];
    const features = (item.status?.supportedFeatures || []).map(feature => feature.name || feature).filter(Boolean);
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card gateway-class-detail"><div class="manage-head"><div><h2>${e(name)}</h2><p>GatewayClass · 集群级</p></div><button class="close" type="button">×</button></div><div class="detail-metrics"><div><span>Controller</span><b>${e(item.spec?.controllerName || '—')}</b></div><div><span>Accepted</span><b>${e(conditions.find(condition => condition.type === 'Accepted')?.status || 'Unknown')}</b></div><div><span>支持能力</span><b>${features.length}</b></div><div><span>创建时间</span><b>${e(item.metadata?.creationTimestamp ? new Date(item.metadata.creationTimestamp).toLocaleString() : '—')}</b></div></div><section class="section-box"><h4>参数引用</h4><div class="detail-lines"><div><span>ParametersRef</span><b>${e(parameterText(item))}</b></div></div></section><section class="section-box"><h4>Controller 状态</h4><div class="gateway-class-conditions">${conditions.map(condition => `<article class="${condition.status === 'True' ? 'ready' : 'warning'}"><div><b>${e(condition.type)}</b><span>${e(condition.reason || condition.status || 'Unknown')}</span></div><p>${e(condition.message || 'Controller 未提供说明')}</p><small>观察代次 ${e(condition.observedGeneration ?? '—')} · ${e(condition.lastTransitionTime ? new Date(condition.lastTransitionTime).toLocaleString() : '—')}</small></article>`).join('') || '<div class="empty-state">Controller 尚未写入状态</div>'}</div></section><section class="section-box"><h4>SupportedFeatures</h4><div class="network-policy-selector">${features.map(feature => `<code>${e(feature)}</code>`).join('') || '<span>Controller 未声明扩展能力</span>'}</div></section><div class="form-footer"><button class="action-btn" id="gatewayClassYaml" type="button">查看 / 更新 YAML</button><button class="action-btn primary-action close" type="button">关闭</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.querySelector('#gatewayClassYaml').onclick = () => {
      overlay.classList.add('operation-context-parent');
      yaml('gatewayclass.gateway.networking.k8s.io', 'default', name);
    };
  };

  const previousServiceWizard = serviceWizard;
  serviceWizard = function() {
    if (!isClassKind()) return previousServiceWizard();
    networkClassWizard();
  };

  function networkClassWizard() {
    const def = definitions[currentKind];
    const modalElement = document.createElement('div');
    modalElement.className = 'manage-modal';
    modalElement.innerHTML = `<div class="manage-card network-create-card"><div class="manage-head"><div><h2>创建 ${e(def.title)}</h2><p>集群级网络资源</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button class="on" data-class-mode="form">表单创建</button><button data-class-mode="yaml">YAML 创建</button></div><div id="networkClassForm"><div class="form-grid"><label>名称<input id="className" value="${currentKind === 'ingressclass' ? 'nginx' : 'example-gateway'}"></label><label>Controller<input id="classController" value="${e(def.controller)}"></label>${currentKind === 'ingressclass' ? '<label class="inline-check"><input id="classDefault" type="checkbox"> 设为默认 IngressClass</label>' : ''}<label class="full">ParametersRef（可选）<input id="classParameters" placeholder="group/kind/name，例如 example.net/Config/example"></label></div></div><div id="networkClassYamlPane" class="hidden"><textarea id="networkClassYaml" class="yaml-editor" spellcheck="false"></textarea></div><div id="networkClassError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="networkClassSave" type="button">校验并创建</button></div></div>`;
    document.body.append(modalElement);
    const value = id => modalElement.querySelector(id)?.value?.trim() || '';
    const build = () => {
      const name = value('#className');
      const controller = value('#classController');
      const parameter = value('#classParameters').split('/').map(x => x.trim()).filter(Boolean);
      if (currentKind === 'ingressclass') {
        let yamlText = `apiVersion: ${def.apiVersion}\nkind: ${def.title}\nmetadata:\n  name: ${name}\n`;
        if (modalElement.querySelector('#classDefault')?.checked) yamlText += '  annotations:\n    ingressclass.kubernetes.io/is-default-class: "true"\n';
        yamlText += `spec:\n  controller: ${controller}\n`;
        if (parameter.length === 3) yamlText += `  parameters:\n    apiGroup: ${parameter[0]}\n    kind: ${parameter[1]}\n    name: ${parameter[2]}\n`;
        return yamlText;
      }
      let yamlText = `apiVersion: ${def.apiVersion}\nkind: ${def.title}\nmetadata:\n  name: ${name}\nspec:\n  controllerName: ${controller}\n`;
      if (parameter.length === 3) yamlText += `  parametersRef:\n    group: ${parameter[0]}\n    kind: ${parameter[1]}\n    name: ${parameter[2]}\n`;
      return yamlText;
    };
    const yamlArea = modalElement.querySelector('#networkClassYaml');
    yamlArea.placeholder = build();
    modalElement.querySelectorAll('.close').forEach(button => button.onclick = () => modalElement.remove());
    modalElement.querySelectorAll('[data-class-mode]').forEach(button => button.onclick = () => {
      const yamlMode = button.dataset.classMode === 'yaml';
      modalElement.querySelectorAll('[data-class-mode]').forEach(item => item.classList.toggle('on', item === button));
      modalElement.querySelector('#networkClassForm').classList.toggle('hidden', yamlMode);
      modalElement.querySelector('#networkClassYamlPane').classList.toggle('hidden', !yamlMode);
      if (yamlMode) yamlArea.placeholder = build();
    });
    modalElement.querySelector('#networkClassSave').onclick = async () => {
      const button = modalElement.querySelector('#networkClassSave');
      const error = modalElement.querySelector('#networkClassError');
      const yamlMode = !modalElement.querySelector('#networkClassYamlPane').classList.contains('hidden');
      const body = yamlMode ? yamlArea.value : build();
      error.classList.add('hidden');
      if (!body.trim()) { error.textContent = '请输入 YAML'; error.classList.remove('hidden'); return; }
      button.disabled = true;
      button.textContent = '校验中…';
      try {
        await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body});
        modalElement.remove();
        await load(false);
        await loadNetworkResources();
        toast(`${def.title} 已创建`);
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '校验并创建';
      }
    };
  }

  const previousModule = module;
  module = function(next) {
    previousModule(next);
    if (next !== 'services') return;
    document.querySelector('.service-nav-group')?.classList.add('open');
    document.querySelectorAll('[data-network]').forEach(button => button.classList.toggle('active', button.dataset.network === currentKind));
    const def = definitions[currentKind];
    if (!def) return;
    const heading = document.querySelector('#moduleView .module-toolbar h1');
    const description = document.querySelector('#moduleView .module-toolbar p');
    const create = document.querySelector('#createBtn');
    if (heading) heading.textContent = def.short;
    if (description) description.textContent = `${def.title} · 集群级 Controller 分类`;
    if (create) {
      create.textContent = `＋ 创建 ${def.title}`;
      create.onclick = networkClassWizard;
    }
  };

  function isReady(item) {
    if (currentKind === 'ingressclass') return item.metadata?.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true';
    return (item.status?.conditions || []).some(x => x.type === 'Accepted' && x.status === 'True');
  }
  function parameterText(item) {
    const value = item.spec?.parameters || item.spec?.parametersRef;
    if (!value) return '—';
    return [value.apiGroup || value.group, value.kind, value.namespace, value.name].filter(Boolean).join(' / ');
  }
  function controllerName(item) {
    return item.spec?.controller || item.spec?.controllerName || '';
  }
  function formatAge(value) {
    if (!value) return '—';
    const elapsed = Date.now() - new Date(value).getTime();
    if (elapsed < 3600000) return `${Math.max(1, Math.floor(elapsed / 60000))} 分钟前`;
    if (elapsed < 86400000) return `${Math.floor(elapsed / 3600000)} 小时前`;
    return `${Math.floor(elapsed / 86400000)} 天前`;
  }
  function classActions(def, item) {
    const name = e(item.metadata.name);
    return `<div class="row-actions"><button onclick="networkClassDetail('${name}')">详情</button><button onclick="yaml('${def.kind}','default','${name}')">YAML</button><button class="danger" onclick="del('${def.kind}','default','${name}')">删除</button></div>`;
  }
  function emptyClass(title) {
    return `<tr><td colspan="6" class="empty-state">${classAvailable ? `没有匹配的 ${e(title)}` : `${e(title)} API 尚未安装`}</td></tr>`;
  }

  if (currentKind !== 'service') {
    setTimeout(() => {
      if (view === 'services') window.setNetworkKind(currentKind);
    }, 0);
  }
})();
