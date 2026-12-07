(() => {
  const pageSizes = [10, 20, 50, 100];
  const savedPageSize = Number(localStorage.getItem('kubemanager.networkPolicyPageSize'));
  let pageSize = pageSizes.includes(savedPageSize) ? savedPageSize : 10;
  let networkPolicyMode = localStorage.getItem('kubemanager.rbacKind') === 'networkpolicies';
  let policies = [], policySearch = '', policyNamespace = 'all', policyPage = 1;
  let forwardSessionRequest = 0;

  const canWrite = () => window.kubemanagerCurrentUser?.role !== 'viewer';
  const namespaceList = () => it('namespaces').map(item => item.metadata?.name).filter(Boolean);
  const labelEntries = value => Object.entries(value || {});
  const labelsInline = value => labelEntries(value).map(([key, item]) => `${key}=${item}`).join(', ');
  const parseLabels = value => Object.fromEntries(String(value || '').split(/[\n,]+/).map(line => line.trim()).filter(Boolean).map(line => {
    const index = line.indexOf('=');
    if (index < 1) throw Error(`标签 ${line} 缺少 =`);
    return [line.slice(0, index).trim(), line.slice(index + 1).trim()];
  }));
  const yamlScalar = value => JSON.stringify(String(value));
  const labelYAML = (labels, indent) => Object.entries(labels).map(([key, value]) => `${' '.repeat(indent)}${yamlScalar(key)}: ${yamlScalar(value)}`).join('\n');

  function policyTypes(item) {
    const explicit = item.spec?.policyTypes || [];
    if (explicit.length) return explicit;
    const result = [];
    if (item.spec?.ingress) result.push('Ingress');
    if (item.spec?.egress) result.push('Egress');
    return result.length ? result : ['Ingress'];
  }

  function policyPageHTML() {
    return `<div class="network-policy-summary">${cards([['NetworkPolicy', policies.length], ['命名空间', new Set(policies.map(item => ns(item))).size], ['Ingress', policies.filter(item => policyTypes(item).includes('Ingress')).length], ['Egress', policies.filter(item => policyTypes(item).includes('Egress')).length]])}</div><div class="module-filterbar network-policy-filter"><label class="resource-filter"><span>命名空间</span><select id="networkPolicyNamespace"><option value="all">全部命名空间</option>${namespaceList().map(name => `<option value="${e(name)}" ${name === policyNamespace ? 'selected' : ''}>${e(name)}</option>`).join('')}</select></label><label class="resource-search"><span>检索</span><div>⌕<input id="networkPolicySearch" value="${e(policySearch)}" placeholder="按名称或标签模糊匹配"></div></label><button class="clear-filters network-policy-tool" id="networkPolicyClear" type="button" title="清空条件" aria-label="清空条件">×</button><button class="clear-filters network-policy-tool" id="networkPolicyRefresh" type="button" title="刷新资源" aria-label="刷新资源">↻</button></div><article class="panel network-policy-panel"><div id="networkPolicyNotice"></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>命名空间</th><th>Pod 选择器</th><th>策略类型</th><th>入站 / 出站规则</th><th>操作</th></tr></thead><tbody id="networkPolicyRows"><tr><td colspan="6" class="empty-state">正在读取 NetworkPolicy…</td></tr></tbody></table></div><div id="networkPolicyPager" class="pagination"></div></article>`;
  }

  function markNetworkPolicyNavigation() {
    document.querySelectorAll('#nav button').forEach(button => button.classList.remove('active'));
    document.querySelector('.rbac-nav-group')?.classList.add('open');
    document.querySelector('#rbacNav')?.classList.add('active');
    document.querySelector('[data-access="networkpolicies"]')?.classList.add('active');
  }

  window.openNetworkPolicyPage = function() {
    networkPolicyMode = true;
    view = 'rbac';
    localStorage.setItem('kubemanager.view', 'rbac');
    localStorage.setItem('kubemanager.rbacKind', 'networkpolicies');
    document.querySelector('#overviewView')?.classList.add('hidden');
    document.querySelector('#moduleView')?.classList.remove('hidden');
    document.querySelector('#moduleView').innerHTML = moduleShell('rbac', policyPageHTML());
    const heading = document.querySelector('#moduleView .module-toolbar h1');
    const description = document.querySelector('#moduleView .module-toolbar p');
    const create = document.querySelector('#createBtn');
    if (heading) heading.textContent = '网络策略';
    if (description) description.textContent = '按命名空间控制 Pod 的入站与出站流量；表单覆盖常用规则，高级场景使用 YAML。';
    if (create) {
      create.textContent = '＋ 创建 NetworkPolicy';
      create.style.display = canWrite() ? '' : 'none';
      create.onclick = () => openNetworkPolicyForm();
    }
    markNetworkPolicyNavigation();
    const search = document.querySelector('#networkPolicySearch');
    if (search) search.oninput = event => { policySearch = event.target.value; policyPage = 1; renderNetworkPolicies(); };
    const namespace = document.querySelector('#networkPolicyNamespace');
    if (namespace) namespace.onchange = event => { policyNamespace = event.target.value; policyPage = 1; renderNetworkPolicies(); };
    document.querySelector('#networkPolicyClear')?.addEventListener('click', () => {
      policySearch = ''; policyNamespace = 'all'; policyPage = 1;
      if (search) search.value = '';
      if (namespace) namespace.value = 'all';
      renderNetworkPolicies();
    });
    document.querySelector('#networkPolicyRefresh')?.addEventListener('click', () => loadNetworkPolicies());
    loadNetworkPolicies();
  };

  async function loadNetworkPolicies() {
    const notice = document.querySelector('#networkPolicyNotice');
    try {
      const result = await api('/api/custom?resource=networkpolicies.networking.k8s.io&namespace=all');
      policies = result.items || [];
      if (notice) notice.innerHTML = '';
      renderNetworkPolicies();
    } catch (cause) {
      policies = [];
      if (notice) notice.innerHTML = `<div class="network-unavailable"><b>NetworkPolicy API 读取失败</b><span>${e(cause.message)}</span></div>`;
      renderNetworkPolicies();
    }
  }

  window.renderNetworkPolicies = function() {
    const body = document.querySelector('#networkPolicyRows');
    const pager = document.querySelector('#networkPolicyPager');
    if (!body || !pager) return;
    const query = policySearch.trim().toLowerCase();
    const filtered = policies.filter(item => (policyNamespace === 'all' || ns(item) === policyNamespace) && (!query || `${item.metadata?.name || ''} ${labelsInline(item.metadata?.labels)} ${labelsInline(item.spec?.podSelector?.matchLabels)}`.toLowerCase().includes(query)));
    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
    policyPage = Math.min(Math.max(1, policyPage), pages);
    const rows = filtered.slice((policyPage - 1) * pageSize, policyPage * pageSize);
    body.innerHTML = rows.map(item => {
      const types = policyTypes(item);
      const actions = canWrite() ? `<button type="button" onclick="openNetworkPolicyForm('${e(ns(item))}','${e(item.metadata.name)}')">表单更新</button><button type="button" onclick="yaml('networkpolicy','${e(ns(item))}','${e(item.metadata.name)}')">高级 YAML</button><button class="danger" type="button" onclick="del('networkpolicy','${e(ns(item))}','${e(item.metadata.name)}')">删除</button>` : `<button type="button" onclick="yaml('networkpolicy','${e(ns(item))}','${e(item.metadata.name)}')">查看 YAML</button>`;
      return `<tr><td class="resource-name" onclick="networkPolicyDetail('${e(ns(item))}','${e(item.metadata.name)}')"><b>${e(item.metadata.name)}</b><span>${e((item.metadata?.creationTimestamp || '').replace('T', ' ').replace('Z', ''))}</span></td><td><span class="badge info">${e(ns(item))}</span></td><td><div class="network-policy-selector">${labelEntries(item.spec?.podSelector?.matchLabels).map(([key, value]) => `<code>${e(key)}=${e(value)}</code>`).join('') || '<span>全部 Pod</span>'}</div></td><td><div class="network-policy-types">${types.map(type => `<span class="badge">${e(type)}</span>`).join('')}</div></td><td>${(item.spec?.ingress || []).length} / ${(item.spec?.egress || []).length}</td><td><div class="row-actions">${actions}</div></td></tr>`;
    }).join('') || '<tr><td colspan="6" class="empty-state">没有匹配当前条件的 NetworkPolicy</td></tr>';
    pager.innerHTML = `<span>共 ${filtered.length} 条</span><label>每页<select onchange="networkPolicyPageSizeChange(this.value)">${pageSizes.map(size => `<option value="${size}" ${size === pageSize ? 'selected' : ''}>${size}</option>`).join('')}</select></label><button ${policyPage <= 1 ? 'disabled' : ''} onclick="networkPolicyPageChange(-1)">上一页</button><b>${policyPage} / ${pages}</b><button ${policyPage >= pages ? 'disabled' : ''} onclick="networkPolicyPageChange(1)">下一页</button>`;
  };

  window.networkPolicyPageChange = offset => { policyPage += offset; renderNetworkPolicies(); };
  window.networkPolicyPageSizeChange = value => {
    const next = Number(value);
    pageSize = pageSizes.includes(next) ? next : 10;
    policyPage = 1;
    localStorage.setItem('kubemanager.networkPolicyPageSize', String(pageSize));
    renderNetworkPolicies();
  };

  function peerYAML(prefix, type, value, indent) {
    if (type === 'any') return '';
    const space = ' '.repeat(indent);
    if (type === 'deny') return null;
    if (type === 'ip') return `${space}${prefix}:\n${space}- ipBlock:\n${space}    cidr: ${yamlScalar(value || '0.0.0.0/0')}\n`;
    const labels = parseLabels(value);
    if (!Object.keys(labels).length) throw Error(`${type === 'namespace' ? '命名空间' : 'Pod'} 标签选择器不能为空`);
    const selector = type === 'namespace' ? 'namespaceSelector' : 'podSelector';
    return `${space}${prefix}:\n${space}- ${selector}:\n${space}    matchLabels:\n${labelYAML(labels, indent + 6)}\n`;
  }

  function portsYAML(value, protocol, indent) {
    const ports = String(value || '').split(',').map(item => item.trim()).filter(Boolean);
    if (!ports.length) return '';
    const space = ' '.repeat(indent);
    return `${space}ports:\n${ports.map(port => `${space}- protocol: ${protocol}\n${space}  port: ${/^\d+$/.test(port) ? port : yamlScalar(port)}`).join('\n')}\n`;
  }

  function rulePeerDraft(rule, direction) {
    const peer = (rule?.[direction === 'ingress' ? 'from' : 'to'] || [])[0] || {};
    let peerType = 'any', peerValue = '';
    if (peer.ipBlock) { peerType = 'ip'; peerValue = peer.ipBlock.cidr || ''; }
    else if (peer.namespaceSelector) { peerType = 'namespace'; peerValue = labelsInline(peer.namespaceSelector.matchLabels); }
    else if (peer.podSelector) { peerType = 'pod'; peerValue = labelsInline(peer.podSelector.matchLabels); }
    return {peerType, peerValue, ports:(rule?.ports || []).map(port => port.port).filter(value => value != null).join(','), protocol:rule?.ports?.[0]?.protocol || 'TCP'};
  }

  function labelCandidates(namespace, namespaceLabels = false) {
    const source = namespaceLabels ? it('namespaces') : it('pods').filter(item => !namespace || ns(item) === namespace);
    const values = new Set();
    source.forEach(item => Object.entries(item.metadata?.labels || {}).forEach(([key, value]) => values.add(`${key}=${value}`)));
    return [...values].sort();
  }

  function networkPolicyRuleYAML(row, prefix, indent) {
    const type = row.querySelector('[data-np-peer]').value;
    const value = row.querySelector('[data-np-value]').value.trim();
    const protocol = row.querySelector('[data-np-protocol]').value;
    const ports = row.querySelector('[data-np-ports]').value;
    const peer = peerYAML(prefix, type, value, indent + 2);
    const portText = portsYAML(ports, protocol, indent + 2);
    if (!peer && !portText) return `${' '.repeat(indent)}- {}\n`;
    return `${' '.repeat(indent)}-\n${peer || ''}${portText || ''}`;
  }

  function buildPolicyYAML(card) {
    const q = selector => card.querySelector(selector)?.value?.trim() || '';
    const ingressEnabled = card.querySelector('#npIngress')?.checked;
    const egressEnabled = card.querySelector('#npEgress')?.checked;
    if (!ingressEnabled && !egressEnabled) throw Error('至少选择 Ingress 或 Egress 一种策略类型');
    const podLabels = parseLabels(q('#npPodSelector'));
    const name = q('#npName'), namespace = q('#npNamespace');
    if (!name || !namespace) throw Error('请填写名称并选择命名空间');
    let yamlText = `apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: ${yamlScalar(name)}\n  namespace: ${yamlScalar(namespace)}\nspec:\n  podSelector:`;
    yamlText += Object.keys(podLabels).length ? `\n    matchLabels:\n${labelYAML(podLabels, 6)}\n` : ` {}\n`;
    yamlText += `  policyTypes:\n${ingressEnabled ? '  - Ingress\n' : ''}${egressEnabled ? '  - Egress\n' : ''}`;
    if (ingressEnabled) {
      const rows = [...card.querySelectorAll('[data-np-direction="ingress"]')];
      yamlText += rows.length ? `  ingress:\n${rows.map(row => networkPolicyRuleYAML(row, 'from', 2)).join('')}` : '  ingress: []\n';
    }
    if (egressEnabled) {
      const rows = [...card.querySelectorAll('[data-np-direction="egress"]')];
      yamlText += rows.length ? `  egress:\n${rows.map(row => networkPolicyRuleYAML(row, 'to', 2)).join('')}` : '  egress: []\n';
    }
    return yamlText;
  }

  function policyTemplate(namespace = 'default') {
    return `apiVersion: networking.k8s.io/v1\nkind: NetworkPolicy\nmetadata:\n  name: allow-web\n  namespace: ${namespace}\nspec:\n  podSelector:\n    matchLabels:\n      app: web\n  policyTypes: [Ingress]\n  ingress:\n  - from:\n    - podSelector:\n        matchLabels:\n          access: allowed\n    ports:\n    - {protocol: TCP, port: 80}\n`;
  }

  window.openNetworkPolicyForm = function(namespace = '', name = '') {
    const source = policies.find(item => ns(item) === namespace && item.metadata?.name === name);
    const editing = Boolean(source);
    const selectedNamespace = namespace || (policyNamespace !== 'all' ? policyNamespace : namespaceList()[0] || 'default');
    const types = source ? policyTypes(source) : ['Ingress'];
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card network-policy-form-card"><div class="manage-head"><div><h2>${editing ? '更新' : '创建'} NetworkPolicy</h2><p>${editing ? `${e(namespace)} / ${e(name)}` : '多条入站/出站规则；标签既可选择也可填写'}</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button class="on" type="button" data-np-mode="form">表单${editing ? '更新' : '创建'}</button><button type="button" data-np-mode="yaml">${editing ? '保留原规则的高级 YAML' : 'YAML 创建'}</button></div><div id="networkPolicyForm"><section class="section-box"><h4>基本信息与目标 Pod</h4><div class="form-grid"><label>名称<input id="npName" value="${e(name || 'allow-web')}" ${editing ? 'disabled' : ''}></label><label>命名空间<select id="npNamespace" ${editing ? 'disabled' : ''}>${namespaceList().map(item => `<option ${item === selectedNamespace ? 'selected' : ''}>${e(item)}</option>`).join('')}</select></label><label class="full">Pod 标签选择器（KEY=VALUE，可选择或填写多个并用逗号分隔）<input id="npPodSelector" list="npPodLabelCandidates" value="${e(source ? labelsInline(source.spec?.podSelector?.matchLabels) : 'app=web')}" placeholder="app=web,tier=frontend"></label><label class="switch-label"><input id="npIngress" type="checkbox" ${types.includes('Ingress') ? 'checked' : ''}> 管理入站 Ingress</label><label class="switch-label"><input id="npEgress" type="checkbox" ${types.includes('Egress') ? 'checked' : ''}> 管理出站 Egress</label></div>${editing ? '<div class="immutable-note">表单会展示每条规则的首个 Peer；复杂的同规则多 Peer 请使用高级 YAML。</div>' : ''}</section><div class="network-policy-rule-grid"><section class="network-policy-rule"><div class="container-head"><div><h4>入站规则</h4><small>没有规则表示拒绝全部入站</small></div><button class="action-btn" id="npAddIngress" type="button">＋ 添加</button></div><div id="npIngressRules"></div></section><section class="network-policy-rule"><div class="container-head"><div><h4>出站规则</h4><small>没有规则表示拒绝全部出站</small></div><button class="action-btn" id="npAddEgress" type="button">＋ 添加</button></div><div id="npEgressRules"></div></section></div><datalist id="npPodLabelCandidates"></datalist><datalist id="npNamespaceLabelCandidates"></datalist></div><div id="networkPolicyYamlPane" class="hidden"><textarea id="networkPolicyYaml" class="yaml-editor" placeholder="${e(policyTemplate(selectedNamespace))}">${editing ? e(JSON.stringify(source, null, 2)) : ''}</textarea></div><div id="networkPolicyError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="networkPolicySave" type="button">校验并${editing ? '更新' : '创建'}</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    const ruleDrafts = {
      ingress: (source?.spec?.ingress || (editing ? [] : [{}])).map(rule => rulePeerDraft(rule, 'ingress')),
      egress: (source?.spec?.egress || []).map(rule => rulePeerDraft(rule, 'egress'))
    };
    const drawRuleDirection = direction => {
      const box = overlay.querySelector(direction === 'ingress' ? '#npIngressRules' : '#npEgressRules');
      const prefix = direction === 'ingress' ? '来源' : '目标';
      box.innerHTML = ruleDrafts[direction].map((rule, index) => `<article class="np-rule-row" data-np-direction="${direction}"><div class="np-rule-head"><b>${prefix}规则 ${index + 1}</b><button type="button" data-remove-np-rule="${direction}:${index}">−</button></div><div class="form-grid"><label>Peer 类型<select data-np-peer><option value="any" ${rule.peerType === 'any' ? 'selected' : ''}>任意${prefix}</option><option value="pod" ${rule.peerType === 'pod' ? 'selected' : ''}>Pod 标签</option><option value="namespace" ${rule.peerType === 'namespace' ? 'selected' : ''}>命名空间标签</option><option value="ip" ${rule.peerType === 'ip' ? 'selected' : ''}>IP CIDR</option></select></label><label>${prefix}值<input data-np-value value="${e(rule.peerValue)}" placeholder="可选择或输入 KEY=VALUE / CIDR"></label><label>端口（逗号分隔）<input data-np-ports value="${e(rule.ports)}" placeholder="80,443"></label><label>协议<select data-np-protocol><option ${rule.protocol === 'TCP' ? 'selected' : ''}>TCP</option><option ${rule.protocol === 'UDP' ? 'selected' : ''}>UDP</option><option ${rule.protocol === 'SCTP' ? 'selected' : ''}>SCTP</option></select></label></div></article>`).join('') || `<div class="empty-state">拒绝全部${prefix}</div>`;
      box.querySelectorAll('[data-remove-np-rule]').forEach(button => button.onclick = () => { const [, index] = button.dataset.removeNpRule.split(':'); ruleDrafts[direction].splice(Number(index), 1); drawRuleDirection(direction); });
      box.querySelectorAll('.np-rule-row').forEach((row, index) => {
        const update = () => { ruleDrafts[direction][index] = {peerType:row.querySelector('[data-np-peer]').value, peerValue:row.querySelector('[data-np-value]').value, ports:row.querySelector('[data-np-ports]').value, protocol:row.querySelector('[data-np-protocol]').value}; };
        row.querySelectorAll('input,select').forEach(input => input.oninput = input.onchange = update);
        const type = row.querySelector('[data-np-peer]'), value = row.querySelector('[data-np-value]');
        const setList = () => { value.setAttribute('list', type.value === 'namespace' ? 'npNamespaceLabelCandidates' : type.value === 'pod' ? 'npPodLabelCandidates' : ''); update(); };
        type.onchange = setList; setList();
      });
    };
    const refreshLabelCandidates = () => {
      const targetNamespace = overlay.querySelector('#npNamespace').value;
      overlay.querySelector('#npPodLabelCandidates').innerHTML = labelCandidates(targetNamespace).map(value => `<option value="${e(value)}"></option>`).join('');
      overlay.querySelector('#npNamespaceLabelCandidates').innerHTML = labelCandidates('', true).map(value => `<option value="${e(value)}"></option>`).join('');
    };
    overlay.querySelector('#npAddIngress').onclick = () => { ruleDrafts.ingress.push({peerType:'pod', peerValue:'', ports:'', protocol:'TCP'}); drawRuleDirection('ingress'); };
    overlay.querySelector('#npAddEgress').onclick = () => { ruleDrafts.egress.push({peerType:'pod', peerValue:'', ports:'', protocol:'TCP'}); drawRuleDirection('egress'); };
    overlay.querySelector('#npNamespace').onchange = refreshLabelCandidates;
    refreshLabelCandidates(); drawRuleDirection('ingress'); drawRuleDirection('egress');
    overlay.querySelectorAll('[data-np-mode]').forEach(button => button.onclick = () => {
      const yamlMode = button.dataset.npMode === 'yaml';
      overlay.querySelectorAll('[data-np-mode]').forEach(item => item.classList.toggle('on', item === button));
      overlay.querySelector('#networkPolicyForm').classList.toggle('hidden', yamlMode);
      overlay.querySelector('#networkPolicyYamlPane').classList.toggle('hidden', !yamlMode);
      if (yamlMode && !editing) {
        try { overlay.querySelector('#networkPolicyYaml').placeholder = buildPolicyYAML(overlay); } catch (_) {}
      }
    });
    overlay.querySelector('#networkPolicySave').onclick = async () => {
      const button = overlay.querySelector('#networkPolicySave'), error = overlay.querySelector('#networkPolicyError');
      const yamlMode = !overlay.querySelector('#networkPolicyYamlPane').classList.contains('hidden');
      button.disabled = true; button.textContent = '校验中…'; error.classList.add('hidden');
      try {
        const body = yamlMode ? overlay.querySelector('#networkPolicyYaml').value : buildPolicyYAML(overlay);
        if (!body.trim()) throw Error('请输入 YAML');
        await api('/api/apply', {method:'POST', headers:{'Content-Type':'text/yaml'}, body});
        close(); await loadNetworkPolicies(); toast(`NetworkPolicy 已${editing ? '更新' : '创建'}`);
      } catch (cause) {
        error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; button.textContent = `校验并${editing ? '更新' : '创建'}`;
      }
    };
  };

  window.networkPolicyDetail = function(namespace, name) {
    const item = policies.find(policy => ns(policy) === namespace && policy.metadata?.name === name);
    if (!item) return toast('NetworkPolicy 已不存在');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card network-policy-detail-card"><div class="manage-head"><div><h2>${e(name)}</h2><p>${e(namespace)} · NetworkPolicy</p></div><button class="close" type="button">×</button></div><div class="detail-metrics"><div><span>策略类型</span><b>${e(policyTypes(item).join(' / '))}</b></div><div><span>入站规则</span><b>${(item.spec?.ingress || []).length}</b></div><div><span>出站规则</span><b>${(item.spec?.egress || []).length}</b></div><div><span>创建时间</span><b>${e(new Date(item.metadata?.creationTimestamp || 0).toLocaleString())}</b></div></div><section class="section-box"><h4>目标 Pod 选择器</h4><div class="network-policy-selector">${labelEntries(item.spec?.podSelector?.matchLabels).map(([key, value]) => `<code>${e(key)}=${e(value)}</code>`).join('') || '<span>命名空间内全部 Pod</span>'}</div></section><section class="section-box"><h4>规则摘要</h4><div class="detail-lines"><div><span>Ingress</span><b>${(item.spec?.ingress || []).length ? `${item.spec.ingress.length} 条允许规则` : policyTypes(item).includes('Ingress') ? '拒绝全部' : '未管理'}</b></div><div><span>Egress</span><b>${(item.spec?.egress || []).length ? `${item.spec.egress.length} 条允许规则` : policyTypes(item).includes('Egress') ? '拒绝全部' : '未管理'}</b></div></div></section><div class="form-footer">${canWrite() ? `<button class="action-btn" id="networkPolicyFormEdit">表单更新</button>` : ''}<button class="action-btn" id="networkPolicyYamlEdit">${canWrite() ? '高级 YAML' : '查看 YAML'}</button><button class="action-btn primary-action close" type="button">关闭</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.querySelector('#networkPolicyFormEdit')?.addEventListener('click', () => {
      overlay.classList.add('operation-context-parent');
      openNetworkPolicyForm(namespace, name);
    });
    overlay.querySelector('#networkPolicyYamlEdit').onclick = () => {
      overlay.classList.add('operation-context-parent');
      yaml('networkpolicy', namespace, name);
    };
  };

  /* Keep the CRD search input mounted while rows are filtered. Rebuilding the
     whole module on every keypress caused focus and caret loss after one key. */
  crdView = function() {
    const all = it('customresourcedefinitions.apiextensions.k8s.io');
    setTimeout(renderStableCRDRows, 0);
    return cards([['CRD', all.length], ['Namespaced', all.filter(item => item.spec?.scope === 'Namespaced').length], ['Cluster', all.filter(item => item.spec?.scope === 'Cluster').length], ['API Groups', new Set(all.map(item => item.spec?.group)).size]]) + `<div class="resource-filterbar"><label class="resource-search"><span>名称</span><div>⌕<input id="stableCRDSearch" value="${e(crdSearch)}" placeholder="按名称模糊匹配"></div></label><label class="resource-filter"><span>作用域</span><select id="stableCRDScope"><option value="all">全部作用域</option><option value="Namespaced" ${crdScope === 'Namespaced' ? 'selected' : ''}>命名空间</option><option value="Cluster" ${crdScope === 'Cluster' ? 'selected' : ''}>集群</option></select></label><button class="clear-filters" id="stableCRDClear" type="button">清空条件</button></div><article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>Kind</th><th>作用域</th><th>版本</th><th>操作</th></tr></thead><tbody id="stableCRDRows"></tbody></table></div></article>`;
  };

  function renderStableCRDRows() {
    const body = document.querySelector('#stableCRDRows');
    if (!body) return;
    const rows = it('customresourcedefinitions.apiextensions.k8s.io').filter(item => containsName(item, crdSearch) && (crdScope === 'all' || item.spec?.scope === crdScope));
    body.innerHTML = rows.map(item => `<tr><td class="resource-name crd-name" onclick="openCRD('${e(item.metadata.name)}')"><b>${e(item.metadata.name)}</b><span>${e(item.spec?.group)}</span></td><td>${e(item.spec?.names?.kind)}</td><td><span class="scope-badge ${item.spec?.scope === 'Cluster' ? 'cluster' : ''}">${item.spec?.scope === 'Cluster' ? '集群' : '命名空间'}</span></td><td>${(item.spec?.versions || []).filter(version => version.served).map(version => e(version.name)).join(', ')}</td><td>${acts('crd', item)}</td></tr>`).join('') || '<tr><td colspan="5" class="empty-state">没有匹配当前筛选条件的 CRD</td></tr>';
  }

  function bindStableCRDFilters() {
    const search = document.querySelector('#stableCRDSearch'), scope = document.querySelector('#stableCRDScope');
    if (!search || search.dataset.bound) return;
    search.dataset.bound = 'true';
    search.oninput = event => { crdSearch = event.target.value; renderStableCRDRows(); };
    scope.onchange = event => { crdScope = event.target.value; renderStableCRDRows(); };
    document.querySelector('#stableCRDClear').onclick = () => { crdSearch = ''; crdScope = 'all'; search.value = ''; scope.value = 'all'; renderStableCRDRows(); search.focus(); };
  }

  const previousRenderNetworkRows = window.renderNetworkRows;
  if (typeof previousRenderNetworkRows === 'function') window.renderNetworkRows = function(...args) {
    const result = previousRenderNetworkRows(...args);
    queueMicrotask(enhanceServiceForwardRows);
    return result;
  };

  function enhanceServiceForwardRows() {
    if (!document.querySelector('#networkHead')?.textContent?.includes('Cluster IP')) return;
    document.querySelectorAll('#networkRows tr').forEach(row => {
      const actionBox = row.querySelector('.row-actions');
      const name = row.querySelector('td:first-child b')?.textContent?.trim();
      const namespace = row.children[1]?.textContent?.trim();
      if (!actionBox || !name || !namespace || actionBox.querySelector('.service-forward-row')) return;
      const service = it('services').find(item => item.metadata?.name === name && ns(item) === namespace);
      if (!service) return;
      const button = document.createElement('button');
      button.className = 'service-forward-row'; button.type = 'button'; button.textContent = '端口转发';
      button.onclick = event => { event.stopPropagation(); servicePortForward(namespace, name); };
      actionBox.prepend(button);
    });
  }

  window.servicePortForward = function(namespace, name) {
    const clusterId = currentClusterId;
    const service = it('services').find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!service) return toast('Service 已不存在');
    const ports = service.spec?.ports || [];
    if (!ports.length) return toast('此 Service 没有可转发端口');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card port-forward-card"><div class="manage-head"><div><h2>端口转发 · ${e(name)}</h2><p>${e(currentClusterId)} · ${e(namespace)} / ${e(name)}</p></div><button class="close" type="button">×</button></div><div id="portForwardSetup"><div class="form-grid"><label>Service 端口<select id="forwardPort">${ports.map(port => `<option value="${e(port.port)}">${e(port.name || port.protocol)} · ${e(port.port)} → ${e(port.targetPort)} / ${e(port.protocol || 'TCP')}</option>`).join('')}</select></label><label>平台本地端口（可选）<input id="forwardLocalPort" type="number" min="1024" max="65535" placeholder="留空自动分配"></label></div><div class="immutable-note"><b>访问链路：</b>浏览器访问平台生成的 /forward/ 地址 → kubemanager 实例内临时端口 → Kubernetes Service。会话在平台重启或主动停止后失效，适合 HTTP 页面和临时调试。</div></div><div id="portForwardResult" class="hidden"></div><div id="portForwardError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="startPortForward" type="button">建立转发会话</button></div></div>`;
    document.body.append(overlay);
    let session = null;
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.querySelector('#startPortForward').onclick = async () => {
      if (currentClusterId !== clusterId || !overlay.isConnected) return;
      const button = overlay.querySelector('#startPortForward'), error = overlay.querySelector('#portForwardError');
      const localPort = Number(overlay.querySelector('#forwardLocalPort').value || 0);
      if (localPort && (localPort < 1024 || localPort > 65535)) { error.textContent = '本地端口需为 1024 到 65535；留空由平台自动分配'; error.classList.remove('hidden'); return; }
      button.disabled = true; button.textContent = '正在建立…'; error.classList.add('hidden');
      try {
        session = await api('/api/port-forward', {method:'POST', headers:{'X-Kubemanager-Cluster':clusterId}, body:JSON.stringify({namespace, service:name, port:+overlay.querySelector('#forwardPort').value, localPort})});
        if (currentClusterId !== clusterId || !overlay.isConnected) {
          await api(`/api/port-forward?id=${encodeURIComponent(session.id)}`, {method:'DELETE', headers:{'X-Kubemanager-Cluster':clusterId}}).catch(() => {});
          return;
        }
        const absolute = new URL(session.url, location.origin).href;
        overlay.querySelector('#portForwardSetup').classList.add('hidden');
        overlay.querySelector('#portForwardResult').classList.remove('hidden');
        overlay.querySelector('#portForwardResult').innerHTML = `<div class="port-forward-success"><i>✓</i><div><b>端口转发已建立</b><span>${e(clusterId)} · ${e(namespace)} / ${e(name)}:${e(session.port)}</span></div></div><div class="detail-lines"><div><span>平台内部端口</span><b>${e(session.localPort || (localPort || '自动分配'))}</b></div><div><span>生命周期</span><b>临时会话</b></div></div><label>浏览器访问地址<input id="forwardUrl" value="${e(absolute)}" readonly></label><div class="port-forward-actions"><button class="action-btn primary-action" id="openForward" type="button">打开服务</button><button class="action-btn" id="copyForward" type="button">复制地址</button><button class="action-btn danger" id="stopForward" type="button">停止转发</button></div>`;
        button.classList.add('hidden');
        overlay.querySelector('#openForward').onclick = () => window.open(session.url, '_blank', 'noopener');
        overlay.querySelector('#copyForward').onclick = async () => { try { await navigator.clipboard.writeText(absolute); toast('访问地址已复制'); } catch (_) { toast('浏览器未允许写入剪贴板'); } };
        overlay.querySelector('#stopForward').onclick = async () => { await api(`/api/port-forward?id=${encodeURIComponent(session.id)}`, {method:'DELETE', headers:{'X-Kubemanager-Cluster':clusterId}}); close(); toast('端口转发已停止'); };
      } catch (cause) {
        error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; button.textContent = '建立转发会话';
      }
    };
  };

  window.loadForwardSessions = async function() {
    const body = document.querySelector('#forwardSessionRows');
    if (!body) return;
    const clusterId = currentClusterId;
    const request = ++forwardSessionRequest;
    try {
      const result = await api('/api/port-forward', {headers:{'X-Kubemanager-Cluster':clusterId}});
      if (request !== forwardSessionRequest || currentClusterId !== clusterId || !body.isConnected || body !== document.querySelector('#forwardSessionRows')) return;
      const items = (result.items || []).sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
      const count = document.querySelector('#forwardSessionCount'); if (count) count.textContent = items.length;
      body.innerHTML = items.map(item => {
        const absolute = new URL(item.url, location.origin).href;
        return `<tr><td><b>${e(item.service)}</b><div class="forward-session-meta"><small>${e(item.cluster || currentClusterId)}</small></div></td><td>${e(item.namespace)}</td><td>${e(item.port)} → ${e(item.localPort || '自动')}</td><td>${e(new Date(item.startedAt).toLocaleString())}</td><td><code class="forward-session-url" title="${e(absolute)}">${e(absolute)}</code></td><td><div class="row-actions"><button type="button" onclick="window.open('${e(item.url)}','_blank','noopener')">打开</button><button type="button" onclick="copyForwardSession('${e(absolute)}')">复制</button>${item.log ? `<button type="button" onclick="showForwardSessionLog('${e(item.id)}')">日志</button>` : ''}<button class="danger" type="button" onclick="stopForwardSession('${e(item.id)}')">停止</button></div></td></tr>`;
      }).join('') || '<tr><td colspan="6" class="empty-state">暂无活动会话。请从“网络与服务 → Service”的行操作或详情页点击“端口转发”。</td></tr>';
      window.kubemanagerForwardSessions = items;
    } catch (cause) {
      if (request !== forwardSessionRequest || currentClusterId !== clusterId || !body.isConnected || body !== document.querySelector('#forwardSessionRows')) return;
      body.innerHTML = `<tr><td colspan="6" class="empty-state">读取失败：${e(cause.message)}</td></tr>`;
    }
  };

  window.stopForwardSession = async function(id) {
    const session = (window.kubemanagerForwardSessions || []).find(item => item.id === id);
    if (!session) return toast('端口转发会话已过期，请刷新列表');
    const clusterId = session.cluster || currentClusterId;
    const accepted = window.platformConfirmAction ? await platformConfirmAction({title:'停止端口转发', heading:'临时访问地址将立即失效', description:'已打开的转发页面也会断开连接。', warning:true, submitLabel:'确认停止'}) : true;
    if (!accepted) return;
    try { await api(`/api/port-forward?id=${encodeURIComponent(id)}`, {method:'DELETE', headers:{'X-Kubemanager-Cluster':clusterId}}); await loadForwardSessions(); toast('端口转发已停止'); } catch (cause) { toast(cause.message); }
  };

  window.addEventListener('kubemanager:clusterchange', () => {
    ++forwardSessionRequest;
    window.kubemanagerForwardSessions = [];
    const body = document.querySelector('#forwardSessionRows');
    const count = document.querySelector('#forwardSessionCount');
    if (count) count.textContent = '0';
    if (body) {
      body.innerHTML = '<tr><td colspan="6" class="empty-state">正在读取端口转发会话…</td></tr>';
      loadForwardSessions();
    }
  });

  window.showForwardSessionLog = function(id) {
    const item = (window.kubemanagerForwardSessions || []).find(session => session.id === id);
    if (!item) return;
    const overlay = document.createElement('div'); overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card"><div class="manage-head"><div><h2>端口转发日志</h2><p>${e(item.namespace)} / ${e(item.service)}</p></div><button class="close" type="button">×</button></div><pre class="forward-log-pre">${e(item.log || '当前没有输出')}</pre><div class="form-footer"><button class="action-btn primary-action close" type="button">关闭</button></div></div>`;
    document.body.append(overlay); overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
  };

  function enhanceAdminPage() {
    const statusTab = document.querySelector('[data-admin-tab="status"]');
    if (statusTab) { statusTab.textContent = '关于平台'; statusTab.parentElement?.append(statusTab); }
    const pane = document.querySelector('[data-admin-pane="forwards"]');
    if (pane && !pane.querySelector('.forward-usage-guide')) {
      const guide = document.createElement('div'); guide.className = 'forward-usage-guide';
      guide.innerHTML = `<div><i>1</i><p><b>选择 Service</b><span>前往“网络与服务 → Service”，在行操作或详情中点击端口转发。</span></p></div><div><i>2</i><p><b>建立临时通道</b><span>选择 Service 端口；本地端口可留空由平台分配。</span></p></div><div><i>3</i><p><b>使用平台地址</b><span>打开 /forward/ 地址访问 HTTP 服务，完成后主动停止会话。</span></p></div>`;
      pane.prepend(guide);
    }
  }

  const previousModule = module;
  module = function(next) {
    if (next === 'rbac' && networkPolicyMode) return openNetworkPolicyPage();
    const result = previousModule(next);
    if (next === 'resources') requestAnimationFrame(bindStableCRDFilters);
    if (next === 'services') requestAnimationFrame(enhanceServiceForwardRows);
    if (next === 'admin') requestAnimationFrame(enhanceAdminPage);
    return result;
  };

  document.addEventListener('click', event => {
    if (event.target.closest('[data-rbac]')) networkPolicyMode = false;
    const networkPolicy = event.target.closest('[data-access="networkpolicies"]');
    if (networkPolicy) { event.preventDefault(); event.stopPropagation(); openNetworkPolicyPage(); }
    const rbacPrimary = event.target.closest('#rbacNav');
    if (rbacPrimary && view !== 'rbac') networkPolicyMode = false;
  }, true);

  if (networkPolicyMode && localStorage.getItem('kubemanager.view') === 'rbac') queueMicrotask(openNetworkPolicyPage);
})();
