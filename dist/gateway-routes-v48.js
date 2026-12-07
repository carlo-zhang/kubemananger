/* Gateway API management: rich lists, details and Kubernetes-native form editors. */
(() => {
  const definitions = {
    gateway: {
      title: 'Gateway',
      resource: 'gateways.gateway.networking.k8s.io',
      apiKind: 'gateway.gateway.networking.k8s.io'
    },
    httproute: {
      title: 'HTTPRoute',
      resource: 'httproutes.gateway.networking.k8s.io',
      apiKind: 'httproute.gateway.networking.k8s.io'
    }
  };
  const state = {
    gateway: {items: [], available: null},
    httproute: {items: [], available: null},
    search: '',
    namespace: localStorage.getItem('kubemanager.gatewayApiNamespace') || 'all'
  };
  const httpMethods = ['GET','HEAD','POST','PUT','DELETE','CONNECT','OPTIONS','TRACE','PATCH'];
  const matchWithoutMethod = match => {
    const value = copy(match || {});
    delete value.method;
    return value;
  };
  const sameMatchShape = (left, right) => JSON.stringify(matchWithoutMethod(left)) === JSON.stringify(matchWithoutMethod(right));
  const currentKind = () => localStorage.getItem('kubemanager.networkKind') || 'service';
  const isTarget = () => Boolean(definitions[currentKind()]);
  const copy = value => typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
  const isDNSSubdomain = value => String(value || '').length <= 253 && String(value || '').split('.').every(part => part.length <= 63 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(part));
  const isSectionName = value => String(value || '').length <= 253 && /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(String(value || ''));
  const namespaced = (items, namespace) => items.filter(item => ns(item) === namespace);
  const mapLines = value => Object.entries(value || {}).map(([key, item]) => `${key}=${item}`).join('\n');
  const linesMap = text => String(text || '').split('\n').map(line => line.trim()).filter(Boolean).reduce((out, line) => {
    const index = line.indexOf('=');
    if (index > 0) out[line.slice(0, index).trim()] = line.slice(index + 1).trim();
    return out;
  }, {});
  const conditionList = item => item.status?.conditions || item.status?.parents?.flatMap(parent => parent.conditions || []) || [];
  const condition = (item, type) => conditionList(item).find(value => value.type === type);
  const isTrue = (item, types) => types.some(type => condition(item, type)?.status === 'True');
  const conditionBadge = item => {
    const accepted = condition(item, 'Accepted');
    const programmed = condition(item, 'Programmed');
    const resolved = condition(item, 'ResolvedRefs');
    const selected = accepted || programmed || resolved;
    if (!selected) return '<span class="gateway-api-state pending"><i></i>等待 Controller</span>';
    const ok = selected.status === 'True' && (!resolved || resolved.status === 'True');
    const label = ok ? (programmed?.status === 'True' ? 'Programmed' : 'Accepted') : (selected.reason || selected.type);
    return `<span class="gateway-api-state ${ok ? 'ready' : 'error'}"><i></i>${e(label)}</span>`;
  };
  const parentText = parent => `${parent.namespace ? `${parent.namespace}/` : ''}${parent.name}${parent.sectionName ? `#${parent.sectionName}` : ''}${parent.port ? `:${parent.port}` : ''}`;
  const backendText = backend => `${backend.namespace ? `${backend.namespace}/` : ''}${backend.name}:${backend.port || '—'}${backend.weight !== undefined ? ` (${backend.weight})` : ''}`;
  const gatewayAddresses = item => (item.status?.addresses || item.spec?.addresses || []).map(address => address.value).filter(Boolean);
  const attachedRoutes = item => (item.status?.listeners || []).reduce((total, listener) => total + Number(listener.attachedRoutes || 0), 0);
  const certificateLines = refs => (refs || []).map(ref => `${ref.namespace ? `${ref.namespace}/` : ''}${ref.name || ''}`).filter(Boolean).join('\n');
  const parseCertificateRefs = text => String(text || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const parts = line.split('/').map(part => part.trim()).filter(Boolean);
    return {
      group: '',
      kind: 'Secret',
      name: parts.at(-1),
      ...(parts.length > 1 ? {namespace: parts.slice(0, -1).join('/')} : {})
    };
  }).filter(ref => ref.name);
  const resourceByName = (kind, namespace, name) => state[kind].items.find(item => ns(item) === namespace && item.metadata?.name === name);
  const cleanResource = item => {
    const cleaned = copy(item || {});
    delete cleaned.status;
    cleaned.metadata = cleaned.metadata || {};
    ['managedFields', 'resourceVersion', 'uid', 'generation', 'creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'selfLink'].forEach(key => delete cleaned.metadata[key]);
    return cleaned;
  };

  window.setGatewayRouteSearch = value => {
    state.search = String(value || '');
    window.renderNetworkRows();
  };
  window.setGatewayRouteNamespace = value => {
    state.namespace = value || 'all';
    localStorage.setItem('kubemanager.gatewayApiNamespace', state.namespace);
    window.renderNetworkRows();
  };

  const previousServices = services;
  services = function() {
    if (!isTarget()) return previousServices();
    const kind = currentKind();
    const items = state[kind].items;
    const ready = items.filter(item => kind === 'gateway'
      ? isTrue(item, ['Programmed', 'Accepted'])
      : isTrue(item, ['Accepted'])).length;
    const third = kind === 'gateway'
      ? items.reduce((total, item) => total + (item.spec?.listeners || []).length, 0)
      : items.reduce((total, item) => total + (item.spec?.rules || []).length, 0);
    const fourth = kind === 'gateway'
      ? items.reduce((total, item) => total + attachedRoutes(item), 0)
      : items.reduce((total, item) => total + (item.spec?.rules || []).reduce((sum, rule) => sum + (rule.backendRefs || []).length, 0), 0);
    setTimeout(window.loadNetworkResources, 0);
    return cards([
      [definitions[kind].title, state[kind].available === false ? '未安装' : items.length],
      ['Accepted', ready],
      [kind === 'gateway' ? 'Listeners' : '路由规则', third],
      [kind === 'gateway' ? '已挂载 Routes' : 'BackendRefs', fourth]
    ]) + filterBar([
      searchInput(state.search, 'setGatewayRouteSearch(this.value)', '按名称、地址、父级或后端匹配'),
      `<label class="resource-filter"><span>命名空间</span><select onchange="setGatewayRouteNamespace(this.value)">${namespaceOptions(state.namespace)}</select></label>`
    ]) + '<article class="panel gateway-api-panel"><div id="networkNotice"></div><div class="table-wrap"><table class="resource-table human-table"><thead id="networkHead"></thead><tbody id="networkRows"><tr><td colspan="8" class="empty-state">正在读取 Gateway API…</td></tr></tbody></table></div></article>';
  };

  const previousLoad = window.loadNetworkResources;
  window.loadNetworkResources = async function() {
    if (!isTarget()) return previousLoad();
    const kind = currentKind();
    const cluster = currentClusterId;
    try {
      const result = await api(`/api/custom?resource=${encodeURIComponent(definitions[kind].resource)}&namespace=all`);
      if (cluster !== currentClusterId || kind !== currentKind()) return;
      state[kind].items = result.items || [];
      state[kind].available = true;
    } catch (cause) {
      if (cluster !== currentClusterId || kind !== currentKind()) return;
      state[kind].items = [];
      state[kind].available = false;
      state[kind].error = cause.message;
    }
    window.renderNetworkRows();
  };

  function matches(item) {
    if (state.namespace !== 'all' && ns(item) !== state.namespace) return false;
    const query = state.search.trim().toLowerCase();
    if (!query) return true;
    const extra = currentKind() === 'gateway'
      ? `${item.spec?.gatewayClassName || ''} ${gatewayAddresses(item).join(' ')} ${(item.spec?.listeners || []).map(listener => `${listener.name} ${listener.protocol} ${listener.port} ${listener.hostname || ''}`).join(' ')}`
      : `${(item.spec?.hostnames || []).join(' ')} ${(item.spec?.parentRefs || []).map(parentText).join(' ')} ${(item.spec?.rules || []).flatMap(rule => rule.backendRefs || []).map(backendText).join(' ')}`;
    return `${item.metadata?.name || ''} ${ns(item)} ${extra}`.toLowerCase().includes(query);
  }

  const previousRender = window.renderNetworkRows;
  window.renderNetworkRows = function() {
    if (!isTarget()) return previousRender();
    const kind = currentKind();
    const def = definitions[kind];
    const head = document.querySelector('#networkHead');
    const body = document.querySelector('#networkRows');
    const notice = document.querySelector('#networkNotice');
    if (!head || !body) return;
    const summary = document.querySelector('#moduleView .resource-summary');
    if (summary) {
      const items = state[kind].items;
      const accepted = items.filter(item => kind === 'gateway'
        ? isTrue(item, ['Programmed', 'Accepted']) : isTrue(item, ['Accepted'])).length;
      const rules = kind === 'gateway'
        ? items.reduce((count, item) => count + (item.spec?.listeners || []).length, 0)
        : items.reduce((count, item) => count + (item.spec?.rules || []).length, 0);
      const backends = kind === 'gateway'
        ? items.reduce((count, item) => count + attachedRoutes(item), 0)
        : items.reduce((count, item) => count + (item.spec?.rules || []).reduce((sum, rule) => sum + (rule.backendRefs || []).length, 0), 0);
      summary.outerHTML = cards([
        [def.title, state[kind].available === false ? '未安装' : items.length],
        ['Accepted', accepted],
        [kind === 'gateway' ? 'Listeners' : '路由规则', rules],
        [kind === 'gateway' ? '已挂载 Routes' : 'BackendRefs', backends]
      ]);
    }
    const create = document.querySelector('#createBtn');
    if (create) {
      create.disabled = state[kind].available === false;
      create.title = state[kind].available === false ? `${def.title} API 不可用` : '';
    }
    if (notice) notice.innerHTML = state[kind].available === false
      ? `<div class="network-unavailable"><b>${def.title} API 当前不可用</b><span>当前集群未安装 Gateway API CRD，或管理端无法访问该 API。</span></div>`
      : '';
    const rows = state[kind].items.filter(matches);
    if (kind === 'gateway') {
      head.innerHTML = '<tr><th>名称</th><th>命名空间</th><th>GatewayClass</th><th>Listeners</th><th>地址</th><th>Routes</th><th>状态</th><th>操作</th></tr>';
      body.innerHTML = rows.map(item => {
        const listeners = item.spec?.listeners || [];
        return `<tr><td class="resource-name clickable-name" onclick="gatewayRouteDetail('gateway','${e(ns(item))}','${e(item.metadata.name)}')"><b>${e(item.metadata.name)}</b><span>Gateway · 点击查看详情</span></td><td><span class="badge info">${e(ns(item))}</span></td><td>${e(item.spec?.gatewayClassName || '—')}</td><td><div class="gateway-listener-summary">${listeners.slice(0, 3).map(listener => `<span><b>${e(listener.name)}</b>${e(listener.protocol)}:${e(listener.port)}${listener.hostname ? ` · ${e(listener.hostname)}` : ''}</span>`).join('') || '—'}${listeners.length > 3 ? `<small>另有 ${listeners.length - 3} 个</small>` : ''}</div></td><td>${e(gatewayAddresses(item).join(', ') || 'Pending')}</td><td><b>${attachedRoutes(item)}</b></td><td>${conditionBadge(item)}</td><td>${actions(kind, item)}</td></tr>`;
      }).join('') || emptyRow(def.title, 8);
      return;
    }
    head.innerHTML = '<tr><th>名称</th><th>命名空间</th><th>ParentRefs</th><th>Hostnames</th><th>规则 / 后端</th><th>状态</th><th>操作</th></tr>';
    body.innerHTML = rows.map(item => {
      const rules = item.spec?.rules || [];
      const backends = rules.flatMap(rule => rule.backendRefs || []);
      return `<tr><td class="resource-name clickable-name" onclick="gatewayRouteDetail('httproute','${e(ns(item))}','${e(item.metadata.name)}')"><b>${e(item.metadata.name)}</b><span>HTTPRoute · 点击查看详情</span></td><td><span class="badge info">${e(ns(item))}</span></td><td>${(item.spec?.parentRefs || []).map(parent => `<span class="gateway-parent-ref">${e(parentText(parent))}</span>`).join('') || '—'}</td><td>${e((item.spec?.hostnames || []).join(', ') || '*')}</td><td><b>${rules.length}</b> 条规则<br><small>${backends.length} 个 BackendRef</small></td><td>${conditionBadge(item)}</td><td>${actions(kind, item)}</td></tr>`;
    }).join('') || emptyRow(def.title, 7);
  };

  function actions(kind, item) {
    const namespace = e(ns(item));
    const name = e(item.metadata.name);
    const apiKind = definitions[kind].apiKind;
    return `<div class="row-actions"><button onclick="gatewayRouteDetail('${kind}','${namespace}','${name}')">详情</button><button onclick="gatewayRouteForm('${kind}','${namespace}','${name}')">表单更新</button><button onclick="yaml('${apiKind}','${namespace}','${name}')">YAML</button><button class="danger" onclick="del('${apiKind}','${namespace}','${name}')">删除</button></div>`;
  }

  function emptyRow(title, columns) {
    const message = state[currentKind()].available === false ? `${title} API 尚未安装` : `没有匹配的 ${title}`;
    return `<tr><td colspan="${columns}" class="empty-state">${e(message)}</td></tr>`;
  }

  function detailConditions(conditions) {
    return (conditions || []).map(item => `<div class="gateway-condition ${item.status === 'True' ? 'ready' : item.status === 'False' ? 'error' : ''}"><div><b>${e(item.type)}</b><span>${e(item.status)} · ${e(item.reason || '—')}</span></div><p>${e(item.message || '—')}</p><time>${e(item.lastTransitionTime ? new Date(item.lastTransitionTime).toLocaleString() : '—')}</time></div>`).join('') || '<div class="empty-state">Controller 尚未回写状态</div>';
  }

  function routeParentStatuses(item) {
    return (item.status?.parents || []).map(parent => `<article class="gateway-parent-status"><div class="gateway-parent-status-head"><div><b>${e(parentText(parent.parentRef || {}))}</b><span>${e(parent.controllerName || '未报告 Controller')}</span></div>${conditionBadge({status: {conditions: parent.conditions || []}})}</div><div class="gateway-condition-list">${detailConditions(parent.conditions)}</div></article>`).join('') || '<div class="empty-state">Controller 尚未回写 Parent 状态</div>';
  }

  function filterText(filter) {
    if (filter.type === 'RequestRedirect') {
      const value = filter.requestRedirect || {};
      const path = value.path?.replaceFullPath || value.path?.replacePrefixMatch || '';
      return `${value.statusCode || 302} · ${value.scheme || '原协议'}://${value.hostname || '原主机'}${path || ''}`;
    }
    if (filter.type === 'URLRewrite') {
      const value = filter.urlRewrite || {};
      const path = value.path?.replaceFullPath || value.path?.replacePrefixMatch || '';
      return `${value.hostname || '保留主机'}${path || ''}`;
    }
    return filter.type || '未知过滤器';
  }

  function gatewayListenerCards(item) {
    const statuses = item.status?.listeners || [];
    return (item.spec?.listeners || []).map(listener => {
      const status = statuses.find(value => value.name === listener.name) || {};
      const certificateRefs = listener.tls?.certificateRefs || [];
      const allowed = listener.allowedRoutes?.namespaces;
      return `<article class="gateway-listener-card"><div class="gateway-listener-head"><div><b>${e(listener.name)}</b><span>${e(listener.protocol)} · ${e(listener.port)}${listener.hostname ? ` · ${e(listener.hostname)}` : ''}</span></div><span class="badge info">${Number(status.attachedRoutes || 0)} Routes</span></div><div class="detail-lines"><div><span>TLS 模式</span><b>${e(listener.tls?.mode || '未启用')}</b></div><div><span>证书引用</span><b>${e(certificateRefs.map(ref => `${ref.namespace ? `${ref.namespace}/` : ''}${ref.name}`).join(', ') || '—')}</b></div><div><span>允许路由命名空间</span><b>${e(allowed?.from || 'Same')}</b></div><div><span>允许路由类型</span><b>${e((listener.allowedRoutes?.kinds || []).map(kind => kind.kind).join(', ') || '默认')}</b></div></div><div class="gateway-inline-conditions">${detailConditions(status.conditions)}</div></article>`;
    }).join('') || '<div class="empty-state">没有 Listener</div>';
  }

  function routeRuleCards(item) {
    return (item.spec?.rules || []).map((rule, index) => {
      const matches = rule.matches || [];
      const filters = rule.filters || [];
      return `<article class="gateway-route-rule"><div class="gateway-listener-head"><div><b>${e(rule.name || `规则 ${index + 1}`)}</b><span>${matches.length} Matches · ${(rule.backendRefs || []).length} Backends</span></div></div><div class="gateway-rule-grid"><div><span>匹配条件</span>${matches.map(match => `<code>${e([match.method, match.path ? `${match.path.type || 'PathPrefix'} ${match.path.value || '/'}` : '', ...(match.headers || []).map(header => `Header ${header.name}=${header.value}`), ...(match.queryParams || []).map(query => `Query ${query.name}=${query.value}`)].filter(Boolean).join(' · ') || '全部请求')}</code>`).join('') || '<code>全部请求</code>'}</div><div><span>BackendRefs</span>${(rule.backendRefs || []).map(ref => `<code>${e(backendText(ref))}</code>`).join('') || '<code>无</code>'}</div><div><span>Filters</span>${filters.map(filter => `<code><b>${e(filter.type)}</b>${e(filterText(filter))}</code>`).join('') || '<code>无</code>'}</div></div></article>`;
    }).join('') || '<div class="empty-state">没有路由规则</div>';
  }

  window.gatewayRouteDetail = function(kind, namespace, name) {
    const item = resourceByName(kind, namespace, name);
    if (!item) return toast('资源已不存在，请刷新列表');
    const isGateway = kind === 'gateway';
    const modalElement = document.createElement('div');
    modalElement.className = 'manage-modal';
    const conditions = conditionList(item);
    const metrics = isGateway
      ? [['Listeners', (item.spec?.listeners || []).length], ['Attached Routes', attachedRoutes(item)], ['地址', gatewayAddresses(item).length], ['状态条件', conditions.length]]
      : [['ParentRefs', (item.spec?.parentRefs || []).length], ['Hostnames', (item.spec?.hostnames || []).length], ['规则', (item.spec?.rules || []).length], ['BackendRefs', (item.spec?.rules || []).flatMap(rule => rule.backendRefs || []).length]];
    const overview = isGateway
      ? `<section class="section-box"><h4>Gateway 配置</h4><div class="detail-lines"><div><span>GatewayClass</span><b>${e(item.spec?.gatewayClassName || '—')}</b></div><div><span>地址</span><b>${e(gatewayAddresses(item).join(', ') || 'Pending')}</b></div><div><span>创建时间</span><b>${e(item.metadata?.creationTimestamp ? new Date(item.metadata.creationTimestamp).toLocaleString() : '—')}</b></div></div></section><section class="section-box"><h4>Listeners</h4><div class="gateway-listener-cards">${gatewayListenerCards(item)}</div></section>`
      : `<section class="section-box"><h4>路由入口</h4><div class="detail-lines"><div><span>ParentRefs</span><b>${e((item.spec?.parentRefs || []).map(parentText).join(', ') || '—')}</b></div><div><span>Hostnames</span><b>${e((item.spec?.hostnames || []).join(', ') || '*')}</b></div><div><span>创建时间</span><b>${e(item.metadata?.creationTimestamp ? new Date(item.metadata.creationTimestamp).toLocaleString() : '—')}</b></div></div></section><section class="section-box"><h4>路由规则</h4><div class="gateway-route-rules">${routeRuleCards(item)}</div></section>`;
    modalElement.innerHTML = `<div class="manage-card gateway-api-detail"><div class="manage-head"><div><h2>${e(name)}</h2><p>${e(namespace)} · ${definitions[kind].title}</p></div><button class="close" type="button">×</button></div><div class="detail-metrics">${metrics.map(([label, value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div><div class="detail-tabs"><button class="on" data-gateway-tab="overview">概览</button><button data-gateway-tab="status">状态</button><button data-gateway-tab="events">事件</button></div><div class="detail-pane" data-gateway-pane="overview">${overview}<section class="section-box"><h4>标签与注解</h4><div class="detail-chips">${detailPairs(item.metadata?.labels)}${detailPairs(item.metadata?.annotations)}</div></section></div><div class="detail-pane hidden" data-gateway-pane="status">${isGateway ? `<div class="gateway-condition-list">${detailConditions(conditions)}</div>` : routeParentStatuses(item)}</div><div class="detail-pane hidden" data-gateway-pane="events"><div class="gateway-events">正在读取事件…</div></div><div class="form-footer"><button class="action-btn" id="gatewayDetailEdit">表单更新</button><button class="action-btn" id="gatewayDetailYaml">高级 YAML</button><button class="action-btn primary-action close">关闭</button></div></div>`;
    document.body.append(modalElement);
    modalElement.querySelectorAll('.close').forEach(button => button.onclick = () => modalElement.remove());
    modalElement.querySelectorAll('[data-gateway-tab]').forEach(button => button.onclick = () => {
      modalElement.querySelectorAll('[data-gateway-tab]').forEach(value => value.classList.toggle('on', value === button));
      modalElement.querySelectorAll('[data-gateway-pane]').forEach(value => value.classList.toggle('hidden', value.dataset.gatewayPane !== button.dataset.gatewayTab));
      if (button.dataset.gatewayTab === 'events' && typeof loadResourceEvents === 'function') loadResourceEvents(modalElement.querySelector('.gateway-events'), namespace, name);
    });
    modalElement.querySelector('#gatewayDetailEdit').onclick = () => { modalElement.classList.add('operation-context-parent'); window.gatewayRouteForm(kind, namespace, name); };
    modalElement.querySelector('#gatewayDetailYaml').onclick = () => yaml(definitions[kind].apiKind, namespace, name);
  };

  function parseAddresses(text) {
    return String(text || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [type, ...value] = line.split(',').map(part => part.trim());
      return {type: type || 'IPAddress', value: value.join(',')};
    }).filter(address => address.value);
  }
  function addressLines(addresses) {
    return (addresses || []).map(address => `${address.type || 'IPAddress'},${address.value || ''}`).join('\n');
  }
  function parseBackends(text) {
    return String(text || '').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
      const [target, port, weight] = line.split(',').map(part => part.trim());
      const parts = target.split('/');
      const ref = {name: parts.at(-1), weight: weight === '' || weight === undefined ? 1 : Number(weight)};
      if (port !== '' && port !== undefined) ref.port = Number(port);
      if (parts.length > 1) ref.namespace = parts.slice(0, -1).join('/');
      return ref;
    }).filter(ref => ref.name && (ref.port === undefined || (Number.isInteger(ref.port) && ref.port > 0)) && Number.isInteger(ref.weight) && ref.weight >= 0);
  }
  function backendLines(backends) {
    return (backends || []).map(ref => `${ref.namespace ? `${ref.namespace}/` : ''}${ref.name},${ref.port || ''},${ref.weight ?? 1}`).join('\n');
  }

  function gatewayDraft(existing) {
    return {
      name: existing?.metadata?.name || 'public-gateway',
      namespace: existing ? ns(existing) : 'default',
      gatewayClassName: existing?.spec?.gatewayClassName || '',
      addresses: addressLines(existing?.spec?.addresses),
      labels: mapLines(existing?.metadata?.labels),
      annotations: mapLines(existing?.metadata?.annotations),
      listeners: (existing?.spec?.listeners || [{name: 'http', protocol: 'HTTP', port: 80, hostname: '', allowedRoutes: {namespaces: {from: 'Same'}}}]).map(listener => ({
        _source: copy(listener),
        name: listener.name || '',
        protocol: listener.protocol || 'HTTP',
        port: listener.port || 80,
        hostname: listener.hostname || '',
        tlsMode: listener.tls?.mode || 'Terminate',
        certificateRefs: certificateLines(listener.tls?.certificateRefs),
        allowedFrom: listener.allowedRoutes?.namespaces?.from || 'Same',
        allowedSelector: mapLines(listener.allowedRoutes?.namespaces?.selector?.matchLabels)
      }))
    };
  }

  function routeDraft(existing) {
    return {
      name: existing?.metadata?.name || 'app-route',
      namespace: existing ? ns(existing) : 'default',
      hostnames: (existing?.spec?.hostnames || ['app.example.com']).join('\n'),
      labels: mapLines(existing?.metadata?.labels),
      annotations: mapLines(existing?.metadata?.annotations),
      parents: (existing?.spec?.parentRefs || [{name: 'public-gateway'}]).map(parent => ({
        _source: copy(parent),
        name: parent.name || '', namespace: parent.namespace || '', sectionName: parent.sectionName || '', port: parent.port || ''
      })),
      rules: (existing?.spec?.rules || [{matches: [{path: {type: 'PathPrefix', value: '/'}}], backendRefs: []}]).map((rule, index) => {
        const match = rule.matches?.[0] || {};
        const methods = (rule.matches || []).filter(candidate => sameMatchShape(candidate, match)).map(candidate => candidate.method).filter(Boolean);
        const filter = rule.filters?.[0] || {};
        const redirect = filter.requestRedirect || {};
        const rewrite = filter.urlRewrite || {};
        const path = redirect.path || rewrite.path || {};
        return {
          _source: copy(rule),
          name: rule.name || '',
          pathType: match.path?.type || 'PathPrefix',
          path: match.path?.value || (existing ? '' : '/'),
          methods: [...new Set(methods)],
          headerName: match.headers?.[0]?.name || '',
          headerValue: match.headers?.[0]?.value || '',
          queryName: match.queryParams?.[0]?.name || '',
          queryValue: match.queryParams?.[0]?.value || '',
          backends: backendLines(rule.backendRefs),
          filterType: ['RequestRedirect', 'URLRewrite'].includes(filter.type) ? filter.type : filter.type ? 'Preserve' : 'None',
          preservedFilterType: filter.type || '',
          filterScheme: redirect.scheme || '',
          filterHostname: redirect.hostname || rewrite.hostname || '',
          filterStatus: redirect.statusCode || 302,
          filterPathType: path.type || 'ReplacePrefixMatch',
          filterPathValue: path.replaceFullPath || path.replacePrefixMatch || ''
        };
      })
    };
  }

  function saveGatewayForm(card, draft) {
    const assign = (selector, key) => {
      const input = card.querySelector(selector);
      if (input) draft[key] = input.value.trim();
    };
    assign('#gatewayName', 'name');
    assign('#gatewayNamespace', 'namespace');
    assign('#gatewayClassName', 'gatewayClassName');
    assign('#gatewayAddresses', 'addresses');
    assign('#gatewayLabels', 'labels');
    assign('#gatewayAnnotations', 'annotations');
    card.querySelectorAll('[data-listener]').forEach(input => {
      const [index, field] = input.dataset.listener.split(':');
      if (draft.listeners[index]) draft.listeners[index][field] = input.type === 'number' ? Number(input.value) : input.value;
    });
  }

  function saveRouteForm(card, draft) {
    const assign = (selector, key) => {
      const input = card.querySelector(selector);
      if (input) draft[key] = input.value.trim();
    };
    assign('#routeName', 'name');
    assign('#routeNamespace', 'namespace');
    assign('#routeHostnames', 'hostnames');
    assign('#routeLabels', 'labels');
    assign('#routeAnnotations', 'annotations');
    card.querySelectorAll('[data-parent]').forEach(input => {
      const [index, field] = input.dataset.parent.split(':');
      if (draft.parents[index]) draft.parents[index][field] = input.value;
    });
    card.querySelectorAll('[data-route-rule]').forEach(input => {
      const [index, field] = input.dataset.routeRule.split(':');
      if (draft.rules[index]) draft.rules[index][field] = input.value;
    });
    draft.rules.forEach((rule, index) => {
      rule.methods = [...card.querySelectorAll(`[data-route-method="${index}"]:checked`)].map(input => input.value);
    });
  }

  function listenerRows(draft, secrets) {
    const secretOptions = secrets.map(secret => `<option value="${e(secret.metadata.name)}">${e(secret.metadata.name)}</option>`).join('');
    return draft.listeners.map((listener, index) => `<article class="gateway-form-card"><div class="gateway-form-card-head"><div><b>Listener ${index + 1}</b><span>${e(listener.protocol)}:${e(listener.port)}</span></div><button type="button" data-remove-listener="${index}" ${draft.listeners.length === 1 ? 'disabled' : ''}>−</button></div><div class="form-grid"><label>名称<input data-listener="${index}:name" value="${e(listener.name)}"></label><label>协议<select data-listener="${index}:protocol"><option ${listener.protocol === 'HTTP' ? 'selected' : ''}>HTTP</option><option ${listener.protocol === 'HTTPS' ? 'selected' : ''}>HTTPS</option><option ${listener.protocol === 'TCP' ? 'selected' : ''}>TCP</option><option ${listener.protocol === 'TLS' ? 'selected' : ''}>TLS</option><option ${listener.protocol === 'UDP' ? 'selected' : ''}>UDP</option></select></label><label>端口<input data-listener="${index}:port" type="number" min="1" max="65535" value="${e(listener.port)}"></label><label>Hostname（可选）<input data-listener="${index}:hostname" value="${e(listener.hostname)}" placeholder="*.example.com"></label><label>TLS 模式<select data-listener="${index}:tlsMode"><option ${listener.tlsMode === 'Terminate' ? 'selected' : ''}>Terminate</option><option ${listener.tlsMode === 'Passthrough' ? 'selected' : ''}>Passthrough</option></select></label><label>允许 Routes<select data-listener="${index}:allowedFrom"><option ${listener.allowedFrom === 'Same' ? 'selected' : ''}>Same</option><option ${listener.allowedFrom === 'All' ? 'selected' : ''}>All</option><option ${listener.allowedFrom === 'Selector' ? 'selected' : ''}>Selector</option></select></label><label class="full">证书引用（每行 [NAMESPACE/]SECRET）<textarea class="mini-area" data-listener="${index}:certificateRefs" placeholder="tls-secret\nshared/corporate-tls">${e(listener.certificateRefs)}</textarea></label><div class="gateway-service-reference full"><select data-secret-picker="${index}"><option value="">从当前命名空间选择 Secret</option>${secretOptions}</select><button class="action-btn" type="button" data-add-certificate="${index}">＋ 添加证书</button></div><label class="full">命名空间标签选择器（每行 KEY=VALUE）<textarea class="mini-area" data-listener="${index}:allowedSelector">${e(listener.allowedSelector)}</textarea></label></div><p class="gateway-field-caption">跨命名空间证书引用需要对应的 ReferenceGrant。</p></article>`).join('');
  }

  function parentRows(draft) {
    return draft.parents.map((parent, index) => `<div class="gateway-inline-row gateway-parent-row"><input data-parent="${index}:name" value="${e(parent.name)}" placeholder="Gateway 名称"><input data-parent="${index}:namespace" value="${e(parent.namespace)}" placeholder="Gateway 命名空间（同空间可留空）"><input data-parent="${index}:sectionName" value="${e(parent.sectionName)}" placeholder="Listener sectionName"><input data-parent="${index}:port" type="number" value="${e(parent.port)}" placeholder="端口（可选）"><button type="button" data-remove-parent="${index}" ${draft.parents.length === 1 ? 'disabled' : ''}>−</button></div>`).join('');
  }

  function ruleRows(draft, services) {
    const serviceOptions = namespaced(services, draft.namespace).map(service => `<option value="${e(service.metadata.name)}" data-port="${e(service.spec?.ports?.[0]?.port || 80)}">${e(service.metadata.name)} · ${(service.spec?.ports || []).map(port => e(port.port)).join(', ')}</option>`).join('');
    return draft.rules.map((rule, index) => `<article class="gateway-form-card"><div class="gateway-form-card-head"><div><b>路由规则 ${index + 1}</b><span>${e(rule.pathType)} ${e(rule.path)}</span></div><button type="button" data-remove-rule="${index}" ${draft.rules.length === 1 ? 'disabled' : ''}>−</button></div><div class="form-grid"><label>规则名称（可选）<input data-route-rule="${index}:name" value="${e(rule.name)}"></label><label>Path 类型<select data-route-rule="${index}:pathType"><option ${rule.pathType === 'PathPrefix' ? 'selected' : ''}>PathPrefix</option><option ${rule.pathType === 'Exact' ? 'selected' : ''}>Exact</option><option ${rule.pathType === 'RegularExpression' ? 'selected' : ''}>RegularExpression</option></select></label><label>Path<input data-route-rule="${index}:path" value="${e(rule.path)}"></label><div class="full gateway-method-field"><span>HTTP Methods</span><small>不选择表示全部方法；可同时选择多个，保存为多个 Gateway API Match。</small><div class="gateway-method-grid">${httpMethods.map(method => `<label><input type="checkbox" data-route-method="${index}" value="${method}" ${(rule.methods || []).includes(method) ? 'checked' : ''}> ${method}</label>`).join('')}</div></div><label>Header 名称（可选）<input data-route-rule="${index}:headerName" value="${e(rule.headerName)}"></label><label>Header 精确值<input data-route-rule="${index}:headerValue" value="${e(rule.headerValue)}"></label><label>Query 参数名（可选）<input data-route-rule="${index}:queryName" value="${e(rule.queryName)}"></label><label>Query 精确值<input data-route-rule="${index}:queryValue" value="${e(rule.queryValue)}"></label><label class="full">BackendRefs（每行 NAMESPACE/SERVICE,PORT,WEIGHT）<textarea class="mini-area" data-route-rule="${index}:backends" placeholder="api,80,1\nother-ns/canary,80,10">${e(rule.backends)}</textarea></label><div class="gateway-service-reference full"><select data-service-picker="${index}"><option value="">从当前命名空间引用 Service</option>${serviceOptions}</select><button class="action-btn" type="button" data-add-service="${index}">＋ 添加 Backend</button></div><label>请求过滤器<select data-route-rule="${index}:filterType"><option value="None" ${rule.filterType === 'None' ? 'selected' : ''}>不配置</option>${rule.filterType === 'Preserve' ? `<option value="Preserve" selected>保留现有 ${e(rule.preservedFilterType || '过滤器')}</option>` : ''}<option value="RequestRedirect" ${rule.filterType === 'RequestRedirect' ? 'selected' : ''}>RequestRedirect</option><option value="URLRewrite" ${rule.filterType === 'URLRewrite' ? 'selected' : ''}>URLRewrite</option></select></label>${!['None', 'Preserve'].includes(rule.filterType) ? `<label>Scheme（Redirect）<input data-route-rule="${index}:filterScheme" value="${e(rule.filterScheme)}" placeholder="https"></label><label>目标 Hostname<input data-route-rule="${index}:filterHostname" value="${e(rule.filterHostname)}"></label><label>状态码（Redirect）<select data-route-rule="${index}:filterStatus">${[301,302,303,307,308].map(code => `<option ${Number(rule.filterStatus) === code ? 'selected' : ''}>${code}</option>`).join('')}</select></label><label>Path 修改方式<select data-route-rule="${index}:filterPathType"><option ${rule.filterPathType === 'ReplacePrefixMatch' ? 'selected' : ''}>ReplacePrefixMatch</option><option ${rule.filterPathType === 'ReplaceFullPath' ? 'selected' : ''}>ReplaceFullPath</option></select></label><label>目标 Path<input data-route-rule="${index}:filterPathValue" value="${e(rule.filterPathValue)}"></label>` : ''}</div>${rule.filterType === 'RequestRedirect' ? '<p class="gateway-form-note">RequestRedirect 会直接返回重定向响应，此规则不会生成 BackendRefs。</p>' : ''}${rule.filterType === 'Preserve' ? '<p class="gateway-form-note">该过滤器暂未表单化，保存时会原样保留；可切换到 YAML 精确编辑。</p>' : ''}</article>`).join('');
  }

  function gatewayManifest(draft, existing) {
    const manifest = cleanResource(existing || {apiVersion: 'gateway.networking.k8s.io/v1', kind: 'Gateway', metadata: {}, spec: {}});
    manifest.apiVersion = 'gateway.networking.k8s.io/v1';
    manifest.kind = 'Gateway';
    manifest.metadata.name = draft.name;
    manifest.metadata.namespace = draft.namespace;
    manifest.metadata.labels = linesMap(draft.labels);
    manifest.metadata.annotations = linesMap(draft.annotations);
    if (!Object.keys(manifest.metadata.labels).length) delete manifest.metadata.labels;
    if (!Object.keys(manifest.metadata.annotations).length) delete manifest.metadata.annotations;
    manifest.spec = {...(manifest.spec || {}), gatewayClassName: draft.gatewayClassName};
    const addresses = parseAddresses(draft.addresses);
    if (addresses.length) manifest.spec.addresses = addresses; else delete manifest.spec.addresses;
    manifest.spec.listeners = draft.listeners.map(listener => {
      const value = {...copy(listener._source || {}), name: listener.name, protocol: listener.protocol, port: Number(listener.port)};
      if (listener.hostname) value.hostname = listener.hostname; else delete value.hostname;
      const certificateRefs = parseCertificateRefs(listener.certificateRefs);
      if (['HTTPS', 'TLS'].includes(listener.protocol) && (certificateRefs.length || listener.tlsMode === 'Passthrough')) {
        value.tls = {mode: listener.tlsMode || 'Terminate'};
        if (certificateRefs.length && value.tls.mode === 'Terminate') value.tls.certificateRefs = certificateRefs;
      } else delete value.tls;
      value.allowedRoutes = {...(listener._source?.allowedRoutes || {}), namespaces: {from: listener.allowedFrom || 'Same'}};
      if (listener.allowedFrom === 'Selector') value.allowedRoutes.namespaces.selector = {matchLabels: linesMap(listener.allowedSelector)};
      return value;
    });
    return manifest;
  }

  function routeManifest(draft, existing) {
    const manifest = cleanResource(existing || {apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {}, spec: {}});
    manifest.apiVersion = 'gateway.networking.k8s.io/v1';
    manifest.kind = 'HTTPRoute';
    manifest.metadata.name = draft.name;
    manifest.metadata.namespace = draft.namespace;
    manifest.metadata.labels = linesMap(draft.labels);
    manifest.metadata.annotations = linesMap(draft.annotations);
    if (!Object.keys(manifest.metadata.labels).length) delete manifest.metadata.labels;
    if (!Object.keys(manifest.metadata.annotations).length) delete manifest.metadata.annotations;
    manifest.spec = {...(manifest.spec || {})};
    const hostnames = String(draft.hostnames || '').split('\n').map(value => value.trim()).filter(Boolean);
    if (hostnames.length) manifest.spec.hostnames = hostnames; else delete manifest.spec.hostnames;
    manifest.spec.parentRefs = draft.parents.filter(parent => parent.name).map(parent => {
      const value = {...copy(parent._source || {}), name: parent.name};
      if (parent.namespace) value.namespace = parent.namespace; else delete value.namespace;
      if (parent.sectionName) value.sectionName = parent.sectionName; else delete value.sectionName;
      if (parent.port) value.port = Number(parent.port); else delete value.port;
      return value;
    });
    manifest.spec.rules = draft.rules.map(rule => {
      const source = copy(rule._source || {});
      const sourceMatches = source.matches || [];
      const sourceFilters = source.filters || [];
      const sourceBackends = source.backendRefs || [];
      const extraMatches = sourceMatches.slice(1).filter(candidate => !sameMatchShape(candidate, sourceMatches[0] || {}));
      const extraFilters = sourceFilters.slice(1);
      const value = source;
      delete value.matches;
      delete value.filters;
      delete value.backendRefs;
      delete value.name;
      if (rule.name) value.name = rule.name;
      const match = copy(sourceMatches[0] || {});
      if (rule.path) match.path = {...(match.path || {}), type: rule.pathType || 'PathPrefix', value: rule.path}; else delete match.path;
      delete match.method;
      const extraHeaders = (match.headers || []).slice(1);
      if (rule.headerName && rule.headerValue) match.headers = [{...(match.headers?.[0] || {}), type: match.headers?.[0]?.type || 'Exact', name: rule.headerName, value: rule.headerValue}, ...extraHeaders];
      else if (extraHeaders.length) match.headers = extraHeaders; else delete match.headers;
      const extraQueries = (match.queryParams || []).slice(1);
      if (rule.queryName && rule.queryValue) match.queryParams = [{...(match.queryParams?.[0] || {}), type: match.queryParams?.[0]?.type || 'Exact', name: rule.queryName, value: rule.queryValue}, ...extraQueries];
      else if (extraQueries.length) match.queryParams = extraQueries; else delete match.queryParams;
      const selectedMethods = [...new Set(rule.methods || [])].filter(method => httpMethods.includes(method));
      const effectiveMethods = selectedMethods.length === httpMethods.length ? [] : selectedMethods;
      const managedMatches = effectiveMethods.length ? effectiveMethods.map(method => ({...copy(match), method})) : (Object.keys(match).length ? [match] : []);
      if (managedMatches.length || extraMatches.length) value.matches = [...managedMatches, ...extraMatches];
      if (rule.filterType === 'RequestRedirect') {
        const current = sourceFilters[0]?.type === 'RequestRedirect' ? sourceFilters[0] : {};
        const redirect = copy(current.requestRedirect || {});
        if (rule.filterScheme) redirect.scheme = rule.filterScheme; else delete redirect.scheme;
        if (rule.filterHostname) redirect.hostname = rule.filterHostname; else delete redirect.hostname;
        if (rule.filterStatus) redirect.statusCode = Number(rule.filterStatus);
        if (rule.filterPathValue) redirect.path = rule.filterPathType === 'ReplaceFullPath'
          ? {type: 'ReplaceFullPath', replaceFullPath: rule.filterPathValue}
          : {type: 'ReplacePrefixMatch', replacePrefixMatch: rule.filterPathValue};
        else delete redirect.path;
        value.filters = [{...copy(current), type: 'RequestRedirect', requestRedirect: redirect}, ...extraFilters];
      } else {
        const used = new Set();
        value.backendRefs = parseBackends(rule.backends).map((backend, index) => {
          let sourceIndex = sourceBackends.findIndex((candidate, candidateIndex) => !used.has(candidateIndex) && candidate.name === backend.name && (candidate.namespace || '') === (backend.namespace || ''));
          if (sourceIndex < 0 && sourceBackends[index] && !used.has(index)) sourceIndex = index;
          if (sourceIndex >= 0) used.add(sourceIndex);
          const merged = {...copy(sourceIndex >= 0 ? sourceBackends[sourceIndex] : {}), name: backend.name, weight: backend.weight};
          if (backend.port !== undefined) merged.port = backend.port; else delete merged.port;
          if (backend.namespace) merged.namespace = backend.namespace; else delete merged.namespace;
          return merged;
        });
        if (rule.filterType === 'URLRewrite') {
          const current = sourceFilters[0]?.type === 'URLRewrite' ? sourceFilters[0] : {};
          const rewrite = copy(current.urlRewrite || {});
          if (rule.filterHostname) rewrite.hostname = rule.filterHostname; else delete rewrite.hostname;
          if (rule.filterPathValue) rewrite.path = rule.filterPathType === 'ReplaceFullPath'
            ? {type: 'ReplaceFullPath', replaceFullPath: rule.filterPathValue}
            : {type: 'ReplacePrefixMatch', replacePrefixMatch: rule.filterPathValue};
          else delete rewrite.path;
          value.filters = [{...copy(current), type: 'URLRewrite', urlRewrite: rewrite}, ...extraFilters];
        } else if (rule.filterType === 'Preserve' && sourceFilters[0]) {
          value.filters = [copy(sourceFilters[0]), ...extraFilters];
        } else if (extraFilters.length) value.filters = extraFilters;
      }
      return value;
    });
    return manifest;
  }

  async function gatewayClasses() {
    try { return (await api('/api/custom?resource=gatewayclasses.gateway.networking.k8s.io')).items || []; }
    catch { return []; }
  }

  window.gatewayRouteForm = async function(kind, namespace = '', name = '') {
    if (!definitions[kind]) return;
    if (state[kind].available === false) return toast(`${definitions[kind].title} API 当前不可用`);
    const existing = namespace && name ? resourceByName(kind, namespace, name) : null;
    if (namespace && name && !existing) return toast('资源已不存在，请刷新列表');
    const editing = Boolean(existing);
    const [classes] = await Promise.all([kind === 'gateway' ? gatewayClasses() : Promise.resolve([])]);
    const draft = kind === 'gateway' ? gatewayDraft(existing) : routeDraft(existing);
    const modalElement = document.createElement('div');
    modalElement.className = 'manage-modal';
    modalElement.innerHTML = `<div class="manage-card gateway-api-form"><div class="manage-head"><div><h2>${editing ? '更新' : '创建'} ${definitions[kind].title}</h2><p>${kind === 'gateway' ? 'Listeners、TLS、证书引用与 AllowedRoutes' : 'ParentRefs、Matches、Filters 与 BackendRefs'}</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button class="on" data-gateway-mode="form" type="button">表单${editing ? '更新' : '创建'}</button><button data-gateway-mode="yaml" type="button">YAML ${editing ? '编辑' : '创建'}</button></div><div class="gateway-api-form-scroll"><div id="gatewayApiForm"></div><div id="gatewayApiYamlPane" class="hidden"><textarea id="gatewayApiYaml" class="yaml-editor" spellcheck="false"></textarea></div></div><div id="gatewayApiError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="gatewayApiSave" type="button">校验并${editing ? '更新' : '创建'}</button></div></div>`;
    document.body.append(modalElement);
    const form = modalElement.querySelector('#gatewayApiForm');
    const yamlPane = modalElement.querySelector('#gatewayApiYamlPane');
    const yamlArea = modalElement.querySelector('#gatewayApiYaml');
    const namespaces = [...new Set([draft.namespace || 'default', ...it('namespaces').map(item => item.metadata.name).filter(Boolean)])];
    const services = it('services');
    const render = () => {
      if (kind === 'gateway') {
        const secrets = namespaced(it('secrets'), draft.namespace);
        const identity = editing
          ? `<div class="gateway-resource-identity"><div><span>资源</span><b>${e(draft.namespace)} / ${e(draft.name)}</b></div><div><span>GatewayClass</span><b>${e(draft.gatewayClassName)}</b></div></div>`
          : `<div class="form-grid"><label>名称<input id="gatewayName" value="${e(draft.name)}"></label><label>命名空间<select id="gatewayNamespace">${namespaces.map(value => `<option value="${e(value)}" ${value === draft.namespace ? 'selected' : ''}>${e(value)}</option>`).join('')}</select></label><label class="full">GatewayClass<input id="gatewayClassName" list="gatewayClassNames" value="${e(draft.gatewayClassName)}" placeholder="选择或输入 GatewayClass"></label><datalist id="gatewayClassNames">${classes.map(item => `<option value="${e(item.metadata.name)}"></option>`).join('')}</datalist></div>`;
        form.innerHTML = `<section class="section-box"><h4>${editing ? '资源信息' : '基本信息'}</h4>${identity}<div class="form-grid gateway-mutable-fields"><label class="full">请求地址（每行 TYPE,VALUE；可选）<textarea id="gatewayAddresses" class="mini-area" placeholder="IPAddress,10.0.0.10\nHostname,gateway.example.com">${e(draft.addresses)}</textarea></label><label class="full">标签（每行 KEY=VALUE）<textarea id="gatewayLabels" class="mini-area">${e(draft.labels)}</textarea></label><label class="full">注解（每行 KEY=VALUE）<textarea id="gatewayAnnotations" class="mini-area">${e(draft.annotations)}</textarea></label></div></section><section class="section-box"><div class="container-head"><div><h4>Listeners</h4><p class="field-help">可配置多个协议、端口、Hostname、TLS 证书与路由命名空间策略。</p></div><button class="action-btn" type="button" id="addGatewayListener">＋ 添加 Listener</button></div><div class="gateway-form-list">${listenerRows(draft, secrets)}</div></section>`;
        form.querySelector('#addGatewayListener').onclick = () => { saveGatewayForm(form, draft); draft.listeners.push({_source: {}, name: `listener-${draft.listeners.length + 1}`, protocol: 'HTTP', port: 80, hostname: '', tlsMode: 'Terminate', certificateRefs: '', allowedFrom: 'Same', allowedSelector: ''}); render(); };
        form.querySelectorAll('[data-remove-listener]').forEach(button => button.onclick = () => { saveGatewayForm(form, draft); draft.listeners.splice(Number(button.dataset.removeListener), 1); render(); });
        form.querySelectorAll('[data-listener$=":protocol"],[data-listener$=":tlsMode"],[data-listener$=":allowedFrom"]').forEach(select => select.onchange = () => { saveGatewayForm(form, draft); render(); });
        draft.listeners.forEach((listener, index) => {
          const tls = ['HTTPS', 'TLS'].includes(listener.protocol);
          const mode = form.querySelector(`[data-listener="${index}:tlsMode"]`);
          const certificates = form.querySelector(`[data-listener="${index}:certificateRefs"]`);
          const certificatePicker = form.querySelector(`[data-secret-picker="${index}"]`)?.closest('.gateway-service-reference');
          const selector = form.querySelector(`[data-listener="${index}:allowedSelector"]`);
          mode?.closest('label')?.classList.toggle('hidden', !tls);
          certificates?.closest('label')?.classList.toggle('hidden', !tls || listener.tlsMode === 'Passthrough');
          certificatePicker?.classList.toggle('hidden', !tls || listener.tlsMode === 'Passthrough');
          certificates?.closest('.gateway-form-card')?.querySelector('.gateway-field-caption')?.classList.toggle('hidden', !tls || listener.tlsMode === 'Passthrough');
          selector?.closest('label')?.classList.toggle('hidden', listener.allowedFrom !== 'Selector');
        });
        form.querySelectorAll('[data-add-certificate]').forEach(button => button.onclick = () => {
          saveGatewayForm(form, draft);
          const index = Number(button.dataset.addCertificate);
          const select = form.querySelector(`[data-secret-picker="${index}"]`);
          if (!select?.value) return toast('请选择 Secret');
          const current = parseCertificateRefs(draft.listeners[index].certificateRefs).map(ref => `${ref.namespace ? `${ref.namespace}/` : ''}${ref.name}`);
          if (!current.includes(select.value)) current.push(select.value);
          draft.listeners[index].certificateRefs = current.join('\n');
          render();
        });
        form.querySelector('#gatewayNamespace')?.addEventListener('change', () => { saveGatewayForm(form, draft); render(); });
      } else {
        const identity = editing
          ? `<div class="gateway-resource-identity"><div><span>资源</span><b>${e(draft.namespace)} / ${e(draft.name)}</b></div></div>`
          : `<div class="form-grid"><label>名称<input id="routeName" value="${e(draft.name)}"></label><label>命名空间<select id="routeNamespace">${namespaces.map(value => `<option value="${e(value)}" ${value === draft.namespace ? 'selected' : ''}>${e(value)}</option>`).join('')}</select></label></div>`;
        form.innerHTML = `<section class="section-box"><h4>${editing ? '资源信息' : '基本信息'}</h4>${identity}<div class="form-grid gateway-mutable-fields"><label class="full">Hostnames（每行一个；留空匹配全部）<textarea id="routeHostnames" class="mini-area">${e(draft.hostnames)}</textarea></label><label class="full">标签（每行 KEY=VALUE）<textarea id="routeLabels" class="mini-area">${e(draft.labels)}</textarea></label><label class="full">注解（每行 KEY=VALUE）<textarea id="routeAnnotations" class="mini-area">${e(draft.annotations)}</textarea></label></div></section><section class="section-box"><div class="container-head"><div><h4>ParentRefs</h4><p class="field-help">可绑定多个 Gateway、Listener sectionName 或端口。</p></div><button class="action-btn" type="button" id="addRouteParent">＋ 添加 ParentRef</button></div><div class="gateway-parent-list">${parentRows(draft)}</div></section><section class="section-box"><div class="container-head"><div><h4>路由规则</h4><p class="field-help">支持 Path、Method、Header、Query、权重后端、重定向与 URL 重写。</p></div><button class="action-btn" type="button" id="addRouteRule">＋ 添加规则</button></div><div class="gateway-form-list">${ruleRows(draft, services)}</div></section>`;
        form.querySelector('#addRouteParent').onclick = () => { saveRouteForm(form, draft); draft.parents.push({_source: {}, name: '', namespace: '', sectionName: '', port: ''}); render(); };
        form.querySelectorAll('[data-remove-parent]').forEach(button => button.onclick = () => { saveRouteForm(form, draft); draft.parents.splice(Number(button.dataset.removeParent), 1); render(); });
        form.querySelector('#addRouteRule').onclick = () => { saveRouteForm(form, draft); draft.rules.push({_source: {}, name: '', pathType: 'PathPrefix', path: '/', methods: [], headerName: '', headerValue: '', queryName: '', queryValue: '', backends: '', filterType: 'None', preservedFilterType: '', filterScheme: '', filterHostname: '', filterStatus: 302, filterPathType: 'ReplacePrefixMatch', filterPathValue: ''}); render(); };
        form.querySelectorAll('[data-remove-rule]').forEach(button => button.onclick = () => { saveRouteForm(form, draft); draft.rules.splice(Number(button.dataset.removeRule), 1); render(); });
        form.querySelectorAll('[data-route-rule$=":filterType"]').forEach(select => select.onchange = () => { saveRouteForm(form, draft); render(); });
        form.querySelectorAll('[data-add-service]').forEach(button => button.onclick = () => {
          saveRouteForm(form, draft);
          const index = Number(button.dataset.addService);
          const select = form.querySelector(`[data-service-picker="${index}"]`);
          const option = select?.selectedOptions?.[0];
          if (!select?.value) return toast('请选择 Service');
          const line = `${select.value},${option?.dataset.port || 80},1`;
          draft.rules[index].backends += `${draft.rules[index].backends ? '\n' : ''}${line}`;
          render();
        });
        form.querySelector('#routeNamespace')?.addEventListener('change', () => { saveRouteForm(form, draft); render(); });
      }
    };
    const saveDraft = () => kind === 'gateway' ? saveGatewayForm(form, draft) : saveRouteForm(form, draft);
    const build = () => kind === 'gateway' ? gatewayManifest(draft, existing) : routeManifest(draft, existing);
    const validateDraft = () => {
      const problems = [];
      if (!isDNSSubdomain(draft.name)) problems.push('名称必须符合 Kubernetes DNS 子域名格式');
      if (!draft.namespace) problems.push('请选择命名空间');
      if (kind === 'gateway') {
        if (!draft.gatewayClassName) problems.push('GatewayClass 不能为空');
        if (!draft.listeners.length) problems.push('至少需要一个 Listener');
        const listenerNames = draft.listeners.map(listener => listener.name).filter(Boolean);
        if (new Set(listenerNames).size !== listenerNames.length) problems.push('Listener 名称不能重复');
        draft.listeners.forEach((listener, index) => {
          if (!isSectionName(listener.name) || !listener.protocol || !Number.isInteger(Number(listener.port)) || Number(listener.port) < 1 || Number(listener.port) > 65535) problems.push(`Listener ${index + 1} 的名称、协议或端口无效`);
          const certificates = parseCertificateRefs(listener.certificateRefs);
          if (certificates.some(ref => !isDNSSubdomain(ref.name) || (ref.namespace && !isDNSSubdomain(ref.namespace)))) problems.push(`Listener ${index + 1} 存在无效证书引用`);
          if (['HTTPS', 'TLS'].includes(listener.protocol) && listener.tlsMode === 'Terminate' && !certificates.length) problems.push(`Listener ${index + 1} 使用 TLS Terminate 时至少需要一个证书 Secret`);
          if (!['HTTPS', 'TLS'].includes(listener.protocol) && certificates.length) problems.push(`Listener ${index + 1} 只有 HTTPS/TLS 协议可以引用证书`);
          if (listener.protocol === 'HTTPS' && listener.tlsMode !== 'Terminate') problems.push(`Listener ${index + 1} 的 HTTPS 协议必须使用 Terminate`);
          if (listener.allowedFrom === 'Selector' && !Object.keys(linesMap(listener.allowedSelector)).length) problems.push(`Listener ${index + 1} 的命名空间 Selector 不能为空`);
        });
      } else {
        if (!draft.parents.some(parent => parent.name)) problems.push('至少需要一个 ParentRef');
        draft.parents.filter(parent => parent.name).forEach((parent, index) => {
          if (parent.port && (!Number.isInteger(Number(parent.port)) || Number(parent.port) < 1 || Number(parent.port) > 65535)) problems.push(`ParentRef ${index + 1} 的端口无效`);
        });
        if (!draft.rules.length) problems.push('至少需要一条路由规则');
        const ruleNames = draft.rules.map(rule => rule.name).filter(Boolean);
        if (new Set(ruleNames).size !== ruleNames.length) problems.push('路由规则名称不能重复');
        draft.rules.forEach((rule, index) => {
          if (rule.name && !isSectionName(rule.name)) problems.push(`路由规则 ${index + 1} 的名称无效`);
          const rawBackends = String(rule.backends || '').split('\n').map(value => value.trim()).filter(Boolean);
          const validBackends = parseBackends(rule.backends);
          if (!['RequestRedirect', 'Preserve'].includes(rule.filterType) && !validBackends.length) problems.push(`路由规则 ${index + 1} 至少需要一个有效 BackendRef`);
          if (!['RequestRedirect', 'Preserve'].includes(rule.filterType) && rawBackends.length !== validBackends.length) problems.push(`路由规则 ${index + 1} 存在无效 BackendRef，格式应为 [NAMESPACE/]SERVICE,PORT,WEIGHT`);
          if (rule.filterPathValue && rule.filterPathType === 'ReplacePrefixMatch' && rule.pathType !== 'PathPrefix') problems.push(`路由规则 ${index + 1} 使用 ReplacePrefixMatch 时，匹配类型必须为 PathPrefix`);
        });
      }
      return problems;
    };
    render();
    let yamlReady = Promise.resolve();
    const refreshYaml = () => {
      const source = JSON.stringify(build());
      yamlArea.disabled = true;
      yamlReady = window.kubemanagerManifestTools.formatDocument(source, 'yaml').then(value => {
        if (!yamlArea.isConnected) return;
        if (editing) {
          yamlArea.value = value;
          yamlArea.dispatchEvent(new Event('input', {bubbles: true}));
        } else yamlArea.placeholder = value;
      }).catch(cause => {
        const error = modalElement.querySelector('#gatewayApiError');
        error.textContent = `YAML 生成失败：${cause.message}`;
        error.classList.remove('hidden');
      }).finally(() => { if (yamlArea.isConnected) yamlArea.disabled = false; });
      return yamlReady;
    };
    refreshYaml();
    modalElement.querySelectorAll('.close').forEach(button => button.onclick = () => modalElement.remove());
    modalElement.querySelectorAll('[data-gateway-mode]').forEach(button => button.onclick = () => {
      const yamlMode = button.dataset.gatewayMode === 'yaml';
      if (yamlMode) { saveDraft(); refreshYaml(); }
      modalElement.querySelectorAll('[data-gateway-mode]').forEach(value => value.classList.toggle('on', value === button));
      form.classList.toggle('hidden', yamlMode);
      yamlPane.classList.toggle('hidden', !yamlMode);
    });
    modalElement.querySelector('#gatewayApiSave').onclick = async () => {
      const button = modalElement.querySelector('#gatewayApiSave');
      const error = modalElement.querySelector('#gatewayApiError');
      const yamlMode = !yamlPane.classList.contains('hidden');
      saveDraft();
      if (yamlMode) await yamlReady;
      const problems = yamlMode ? [] : validateDraft();
      if (problems.length) { error.textContent = problems.join('\n'); error.classList.remove('hidden'); return; }
      const body = yamlMode ? yamlArea.value : JSON.stringify(build());
      if (!body.trim()) { error.textContent = '请输入 YAML'; error.classList.remove('hidden'); return; }
      button.disabled = true;
      button.textContent = '校验中…';
      error.classList.add('hidden');
      try {
        await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body});
        modalElement.remove();
        await window.loadNetworkResources();
        toast(`${definitions[kind].title} 已${editing ? '更新' : '创建'}`);
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = `校验并${editing ? '更新' : '创建'}`;
      }
    };
  };

  const previousWizard = serviceWizard;
  serviceWizard = function() {
    if (!isTarget()) return previousWizard();
    if (state[currentKind()].available === false) return toast(`${definitions[currentKind()].title} API 当前不可用`);
    return window.gatewayRouteForm(currentKind());
  };

  const previousModule = module;
  module = function(next) {
    previousModule(next);
    if (next !== 'services' || !isTarget()) return;
    const kind = currentKind();
    const heading = document.querySelector('#moduleView .module-toolbar h1');
    const description = document.querySelector('#moduleView .module-toolbar p');
    const create = document.querySelector('#createBtn');
    if (heading) heading.textContent = kind === 'gateway' ? 'Gateway 网关' : 'HTTPRoute 路由';
    if (description) description.textContent = kind === 'gateway'
      ? 'GatewayClass、Listeners、TLS 与 Route 挂载状态'
      : 'ParentRefs、请求匹配、流量过滤与加权 BackendRefs';
    if (create) {
      create.textContent = `＋ 创建 ${definitions[kind].title}`;
      create.onclick = () => window.gatewayRouteForm(kind);
      create.disabled = state[kind].available === false;
      create.title = state[kind].available === false ? `${definitions[kind].title} API 不可用` : '';
    }
  };
})();
