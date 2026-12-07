/* Platform Kubernetes RBAC templates and user bindings. */
(() => {
  // 平台 API 当前仍使用平台 ServiceAccount；此处只维护真实 Kubernetes RBAC 模板与绑定。
  // PolicyRule 兼容 verbs、apiGroups、resources、resourceNames 与 nonResourceURLs。
  const verbs = ['*', 'get', 'list', 'watch', 'create', 'update', 'patch', 'delete', 'deletecollection', 'impersonate', 'bind', 'escalate'];
  const verbLabels = {'*':'全部操作',get:'读取',list:'列表',watch:'监听',create:'创建',update:'更新',patch:'局部更新',delete:'删除',deletecollection:'批量删除',impersonate:'身份模拟',bind:'绑定',escalate:'权限提升'};
  const standardResources = [
    {value:'pods', label:'Pod', group:''},
    {value:'pods/log', label:'Pod 日志', group:''},
    {value:'pods/exec', label:'Pod 终端', group:''},
    {value:'services', label:'Service', group:''},
    {value:'endpoints', label:'Endpoints', group:''},
    {value:'configmaps', label:'ConfigMap', group:''},
    {value:'secrets', label:'Secret', group:''},
    {value:'namespaces', label:'Namespace', group:''},
    {value:'nodes', label:'Node', group:''},
    {value:'persistentvolumeclaims', label:'PVC', group:''},
    {value:'persistentvolumes', label:'PV', group:''},
    {value:'events', label:'Event', group:''},
    {value:'serviceaccounts', label:'ServiceAccount', group:''},
    {value:'deployments', label:'Deployment', group:'apps'},
    {value:'statefulsets', label:'StatefulSet', group:'apps'},
    {value:'daemonsets', label:'DaemonSet', group:'apps'},
    {value:'replicasets', label:'ReplicaSet', group:'apps'},
    {value:'jobs', label:'Job', group:'batch'},
    {value:'cronjobs', label:'CronJob', group:'batch'},
    {value:'ingresses', label:'Ingress', group:'networking.k8s.io'},
    {value:'ingressclasses', label:'IngressClass', group:'networking.k8s.io'},
    {value:'networkpolicies', label:'NetworkPolicy', group:'networking.k8s.io'},
    {value:'horizontalpodautoscalers', label:'HPA', group:'autoscaling'},
    {value:'roles', label:'Role', group:'rbac.authorization.k8s.io'},
    {value:'rolebindings', label:'RoleBinding', group:'rbac.authorization.k8s.io'},
    {value:'clusterroles', label:'ClusterRole', group:'rbac.authorization.k8s.io'},
    {value:'clusterrolebindings', label:'ClusterRoleBinding', group:'rbac.authorization.k8s.io'},
    {value:'storageclasses', label:'StorageClass', group:'storage.k8s.io'},
    {value:'customresourcedefinitions', label:'CRD', group:'apiextensions.k8s.io'},
    {value:'gateways', label:'Gateway', group:'gateway.networking.k8s.io'},
    {value:'gatewayclasses', label:'GatewayClass', group:'gateway.networking.k8s.io'},
    {value:'httproutes', label:'HTTPRoute', group:'gateway.networking.k8s.io'}
  ];
  let templates = [], templatePage = 1, templatePageSize = 10;
  const split = value => String(value || '').split(',').map(item => item.trim()).filter(Boolean);
  const unique = values => [...new Set(values.filter(value => value !== undefined && value !== null))];
  const parseAPIGroups = value => unique(split(value).map(group => group === 'core' ? '' : group));
  const displayAPIGroups = groups => (groups || []).map(group => group || 'core').join(',');
  const templateByID = id => templates.find(item => item.id === id);
  const managedLabels = item => item?.metadata?.labels || {};
  const isManaged = item => managedLabels(item)['app.kubernetes.io/managed-by'] === 'kubemanager' && Boolean(managedLabels(item)['kubemanager.io/template-id']);

  const templatePanel = `<article class="panel rbac-template-panel"><div class="panel-head rbac-template-panel-head"><h2>集群角色模板</h2></div><div id="rbacTemplateList" class="rbac-template-list-wrap"><div class="empty-state">正在读取集群角色模板…</div></div></article>`;

  const previousAdminView = adminView;
  adminView = function() {
    const base = previousAdminView();
    const marker = '</section><section data-admin-pane="groups"';
    return base.includes(marker) ? base.replace(marker, templatePanel + marker) : base;
  };

  async function loadTemplates() {
    const box = document.querySelector('#rbacTemplateList');
    if (!box) return;
    box.innerHTML = '<div class="empty-state">正在读取集群角色模板…</div>';
    try {
      const result = await api('/api/platform-rbac-templates');
      templates = result.items || [];
      window.kubemanagerRBACTemplates = templates;
      renderTemplates();
    } catch (cause) {
      box.innerHTML = `<div class="empty-state">模板读取失败：${e(cause.message)}</div>`;
    }
  }
  window.loadRBACTemplates = loadTemplates;

  function ruleSummary(rule) {
    const targets = [...(rule.resources || []), ...(rule.nonResourceURLs || [])];
    return `<div class="rbac-template-rule-summary"><span>${e((rule.apiGroups || ['']).map(group => group || 'core').join('、'))}</span><b>${e(targets.join('、') || '—')}</b><small>${e((rule.verbs || []).join('、'))}${rule.resourceNames?.length ? ` · 限定 ${e(rule.resourceNames.join('、'))}` : ''}</small></div>`;
  }

  function renderTemplates() {
    const box = document.querySelector('#rbacTemplateList');
    if (!box) return;
    const {scope, query} = window.platformRoleFilterV78?.() || {scope:'all',query:''};
    box.closest('.rbac-template-panel')?.classList.toggle('hidden', scope === 'platform');
    const needle = String(query || '').trim().toLowerCase();
    const filtered = templates.filter(item => !needle || `${item.displayName} ${item.id} ${item.description || ''} ${item.scope} ${(item.rules || []).flatMap(rule => [...(rule.apiGroups || []), ...(rule.resources || []), ...(rule.verbs || [])]).join(' ')}`.toLowerCase().includes(needle));
    const pageCount = Math.max(1, Math.ceil(filtered.length / templatePageSize));
    templatePage = Math.min(templatePage, pageCount);
    const offset = (templatePage - 1) * templatePageSize;
    const pageItems = filtered.slice(offset, offset + templatePageSize);
    const rows = pageItems.map(item => `<details class="rbac-template-card"><summary><div class="rbac-template-card-head"><div><b>${e(item.displayName)}</b><code>${e(item.id)}</code></div><div class="rbac-template-summary-meta"><span class="scope-badge ${item.scope === 'ClusterRole' ? 'cluster' : ''}">${e(item.scope)}</span><span>${item.rules?.length || 0} 条规则</span><span>${item.bindingCount || 0} 个绑定</span><i>⌄</i></div></div></summary><div class="rbac-template-card-body">${item.description ? `<p>${e(item.description)}</p>` : ''}<div class="rbac-template-rules">${(item.rules || []).map(ruleSummary).join('')}</div><div class="rbac-template-card-foot"><span><b>${item.bindingCount || 0}</b> 个用户绑定</span><div class="row-actions"><button type="button" onclick="openRBACTemplateForm('${e(item.id)}')">编辑</button><button class="danger" type="button" onclick="deleteRBACTemplate('${e(item.id)}')" ${item.bindingCount ? 'disabled title="请先在用户管理中解绑"' : ''}>删除</button></div></div></div></details>`).join('');
    box.innerHTML = `<div class="rbac-template-list">${rows || `<div class="empty-state">${needle ? '没有匹配的角色模板' : '尚未创建集群角色模板'}</div>`}</div><div class="pagination rbac-template-pagination"><span>共 ${filtered.length} 条</span><label>每页 <select data-template-page-size><option value="10" ${templatePageSize===10?'selected':''}>10</option><option value="20" ${templatePageSize===20?'selected':''}>20</option><option value="50" ${templatePageSize===50?'selected':''}>50</option></select></label><button type="button" data-template-page="prev" ${templatePage<=1?'disabled':''}>上一页</button><b>${templatePage} / ${pageCount}</b><button type="button" data-template-page="next" ${templatePage>=pageCount?'disabled':''}>下一页</button></div>`;
    box.querySelector('[data-template-page-size]').onchange = event => { templatePageSize = Number(event.currentTarget.value) || 10; templatePage = 1; renderTemplates(); };
    box.querySelectorAll('[data-template-page]').forEach(button => button.onclick = () => { templatePage += button.dataset.templatePage === 'next' ? 1 : -1; renderTemplates(); });
  }
  window.refreshRBACTemplateFilterV78 = () => { templatePage = 1; renderTemplates(); };

  function currentRules(modal) {
    return [...modal.querySelectorAll('.rbac-template-rule')].map(card => {
      const resources = unique([
        ...card.querySelectorAll('[data-rule-resources] input:checked')
      ].map(input => input.value).concat(split(card.querySelector('[data-rule-field="customResources"]').value)));
      const apiGroups = parseAPIGroups(card.querySelector('[data-rule-field="apiGroups"]').value);
      return {
        apiGroups: apiGroups.length ? apiGroups : (resources.length ? [''] : []),
        resources,
        resourceNames: split(card.querySelector('[data-rule-field="resourceNames"]').value),
        nonResourceURLs: split(card.querySelector('[data-rule-field="nonResourceURLs"]').value),
        verbs: [...card.querySelectorAll('[data-rule-verbs] input:checked')].map(input => input.value)
      };
    });
  }

  function ruleEditor(rule, index, scope, count) {
    const selectedVerbs = new Set(rule.verbs || []);
    const selectedResources = new Set(rule.resources || []);
    const knownResources = new Set(standardResources.map(item => item.value));
    const customResources = (rule.resources || []).filter(resource => !knownResources.has(resource));
    const selectedStandardCount = standardResources.filter(resource => selectedResources.has(resource.value)).length;
    return `<article class="rbac-template-rule" data-rule-index="${index}"><div class="container-head"><div><h4>规则 ${index + 1}</h4></div><button class="danger compact" data-remove-rule="${index}" type="button" ${count === 1 ? 'disabled' : ''}>移除</button></div><div class="form-grid rbac-rule-meta"><label>API Groups<input data-rule-field="apiGroups" value="${e(displayAPIGroups(rule.apiGroups || []))}" placeholder="core,apps,batch"><small>选择常用资源时自动补充；core 表示核心 API</small></label><label>Resource Names（可选）<input data-rule-field="resourceNames" value="${e((rule.resourceNames || []).join(','))}" placeholder="限制到具体资源名称"></label><label class="rbac-non-resource ${scope === 'ClusterRole' ? '' : 'hidden'}">Non-resource URLs（可选）<input data-rule-field="nonResourceURLs" value="${e((rule.nonResourceURLs || []).join(','))}" placeholder="/healthz,/apis/*"></label></div><div class="rbac-resource-section"><details class="rbac-resource-picker"><summary><span>标准 Kubernetes 资源</span><b data-resource-count>${selectedStandardCount ? `已选 ${selectedStandardCount} 项` : '请选择'}</b></summary><div class="rbac-template-resources" data-rule-resources>${standardResources.map(resource => `<label title="${e(resource.value)} · ${e(resource.group || 'core')}"><input type="checkbox" value="${e(resource.value)}" data-resource-group="${e(resource.group)}" ${selectedResources.has(resource.value) ? 'checked' : ''}><span><b>${e(resource.label)}</b><small>${e(resource.group || 'core')}</small></span></label>`).join('')}</div></details><label class="rbac-custom-resources">额外资源（可选）<input data-rule-field="customResources" value="${e(customResources.join(','))}" placeholder="例如 widgets,widgets/status"><small>填写未列出的 CRD 或子资源，多个值使用逗号分隔</small></label></div><div class="rbac-rule-field-title"><b>允许操作</b><small>支持多选</small></div><div class="rbac-template-verbs" data-rule-verbs>${verbs.map(verb => `<label title="${e(verb)}"><input type="checkbox" value="${e(verb)}" ${selectedVerbs.has(verb) ? 'checked' : ''}><span><b>${e(verbLabels[verb] || verb)}</b><small>${e(verb)}</small></span></label>`).join('')}</div></article>`;
  }

  window.openRBACTemplateForm = async function(id = '') {
    if (!templates.length) await loadTemplates();
    const source = id ? templateByID(id) : null;
    if (id && !source) return toast('模板已不存在，请刷新列表');
    const modal = document.createElement('div');
    modal.className = 'manage-modal rbac-template-form-overlay';
    let rules = structuredClone(source?.rules || [{apiGroups: [], resources: [], resourceNames: [], nonResourceURLs: [], verbs: []}]);
    modal.innerHTML = `<div class="manage-card rbac-template-form"><div class="manage-head"><div><h2>${source ? '编辑' : '新建'}集群角色模板</h2></div><button class="close" type="button">×</button></div><div class="form-grid"><label>中文名称<input id="rbacTemplateName" value="${e(source?.displayName || '')}" placeholder="例如 研发命名空间只读"></label><label>作用域<select id="rbacTemplateScope" ${source?.bindingCount ? 'disabled title="已有绑定时不能改变作用域"' : ''}><option value="Role" ${source?.scope !== 'ClusterRole' ? 'selected' : ''}>Role · 命名空间级</option><option value="ClusterRole" ${source?.scope === 'ClusterRole' ? 'selected' : ''}>ClusterRole · 集群级</option></select></label><label class="full">说明（可选）<input id="rbacTemplateDescription" value="${e(source?.description || '')}" placeholder="说明适用人员与授权范围"></label></div><section class="section-box"><div class="container-head"><div><h4>权限规则</h4></div><button class="action-btn" id="rbacTemplateAddRule" type="button">＋ 添加规则</button></div><div id="rbacTemplateRules"></div></section><div id="rbacTemplateFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="rbacTemplateSave" type="button">保存模板</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    const drawRules = () => {
      const scope = modal.querySelector('#rbacTemplateScope').value;
      modal.querySelector('#rbacTemplateRules').innerHTML = rules.map((rule, index) => ruleEditor(rule, index, scope, rules.length)).join('');
      modal.querySelectorAll('[data-rule-resources] input').forEach(input => input.onchange = () => {
        const picker = input.closest('.rbac-resource-picker');
        const count = picker.querySelectorAll('input:checked').length;
        picker.querySelector('[data-resource-count]').textContent = count ? `已选 ${count} 项` : '请选择';
        if (!input.checked) return;
        const card = input.closest('.rbac-template-rule');
        const apiGroupsInput = card.querySelector('[data-rule-field="apiGroups"]');
        const group = input.dataset.resourceGroup || '';
        const apiGroups = parseAPIGroups(apiGroupsInput.value);
        if (!apiGroups.includes(group)) apiGroups.push(group);
        apiGroupsInput.value = displayAPIGroups(apiGroups);
      });
      modal.querySelectorAll('[data-remove-rule]').forEach(button => button.onclick = () => {
        rules = currentRules(modal);
        rules.splice(Number(button.dataset.removeRule), 1);
        drawRules();
      });
    };
    drawRules();
    modal.querySelector('#rbacTemplateScope').onchange = () => { rules = currentRules(modal); drawRules(); };
    modal.querySelector('#rbacTemplateAddRule').onclick = () => {
      rules = currentRules(modal);
      rules.push({apiGroups: [], resources: [], resourceNames: [], nonResourceURLs: [], verbs: []});
      drawRules();
    };
    modal.querySelector('#rbacTemplateSave').onclick = async event => {
      const error = modal.querySelector('#rbacTemplateFormError');
      const payload = {displayName: modal.querySelector('#rbacTemplateName').value.trim(), description: modal.querySelector('#rbacTemplateDescription').value.trim(), scope: modal.querySelector('#rbacTemplateScope').value, rules: currentRules(modal)};
      if (!payload.displayName || payload.rules.some(rule => !rule.verbs.length || (!rule.resources.length && !rule.nonResourceURLs.length))) {
        error.textContent = '请填写模板名称，并为每条规则选择操作和资源或 Non-resource URL';
        error.classList.remove('hidden');
        return;
      }
      event.currentTarget.disabled = true;
      try {
        await api(source ? `/api/platform-rbac-templates?id=${encodeURIComponent(source.id)}` : '/api/platform-rbac-templates', {method: source ? 'PUT' : 'POST', body: JSON.stringify(payload)});
        close(); await loadTemplates();
        toast(source ? '集群角色模板已更新并同步现有绑定' : '集群角色模板已创建');
      } catch (cause) {
        error.textContent = cause.message; error.classList.remove('hidden'); event.currentTarget.disabled = false;
      }
    };
  };

  window.deleteRBACTemplate = function(id) {
    const source = templateByID(id);
    if (!source || source.bindingCount) return toast('模板仍绑定用户，请先在用户管理中解绑');
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>删除集群角色模板</h2><p>${e(source.displayName)}</p></div><button class="close" type="button">×</button></div><p>模板仅从平台数据库删除，不会影响其他非托管 RBAC 对象。</p><label>输入模板名称确认<input id="deleteRBACTemplateName" autocomplete="off" placeholder="${e(source.displayName)}"></label><div id="deleteRBACTemplateError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="deleteRBACTemplateSubmit" type="button" disabled>确认删除</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove(), input = modal.querySelector('#deleteRBACTemplateName'), submit = modal.querySelector('#deleteRBACTemplateSubmit');
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    input.oninput = () => { submit.disabled = input.value !== source.displayName; };
    submit.onclick = async () => {
      submit.disabled = true;
      try { await api(`/api/platform-rbac-templates?id=${encodeURIComponent(id)}`, {method: 'DELETE'}); close(); await loadTemplates(); toast('集群角色模板已删除'); }
      catch (cause) { const error = modal.querySelector('#deleteRBACTemplateError'); error.textContent = cause.message; error.classList.remove('hidden'); submit.disabled = false; }
    };
  };

  async function clusterCatalog() {
    let items = window.kubemanagerClusters?.() || [];
    if (!items.length) items = await window.kubemanagerRefreshClusters?.() || [];
    return items;
  }

  function selectedClusterID() {
    return typeof currentClusterId !== 'undefined' && currentClusterId ? currentClusterId : 'in-cluster';
  }

  async function clusterNamespaces(clusterID) {
    try {
      const response = await fetch('/api/custom?resource=namespaces', {headers: {'Content-Type': 'application/json', 'X-Kubemanager-Cluster': clusterID}});
      const result = await response.json();
      if (!response.ok) throw Error(result.error || result.output || '命名空间读取失败');
      return (result.items || []).map(item => item.metadata?.name).filter(name => name && !['kube-system', 'kube-public', 'kube-node-lease', 'kubemanager-system'].includes(name)).sort();
    } catch (_) { return []; }
  }

  window.openUserRBACBindings = async function(userID) {
    const user = (window.kubemanagerPlatformUsers || []).find(item => String(item.id) === String(userID));
    if (!user) return toast('用户已不存在，请刷新列表');
    const modal = document.createElement('div');
    modal.className = 'manage-modal user-rbac-binding-overlay';
    modal.innerHTML = `<div class="manage-card user-rbac-binding-card"><div class="manage-head"><div><h2>Kubernetes 权限 · ${e(user.username)}</h2><p>从集群角色模板创建真实 Kubernetes RBAC 绑定</p></div><button class="close" type="button">×</button></div><div class="rbac-template-boundary"><b>重要边界</b><span>User subject 为 <code>kubemanager:${e(user.username)}</code>。平台 API 仍使用平台 ServiceAccount，平台代理访问继续由平台角色、模块和命名空间授权控制。</span></div><section class="section-box"><div class="container-head"><div><h4>新增绑定</h4><small>只有保存绑定后，目标集群才会创建权限对象</small></div></div><div class="form-grid"><label>集群角色模板<select id="userRBACTemplate"><option value="">正在读取…</option></select></label><label>目标集群<select id="userRBACCluster"><option value="">正在读取…</option></select></label><label id="userRBACNamespaceField">命名空间<input id="userRBACNamespace" list="userRBACNamespaceOptions" placeholder="选择或输入命名空间"><datalist id="userRBACNamespaceOptions"></datalist><small id="userRBACNamespaceHint">Role 模板必须指定命名空间</small></label><label>将创建的主体<input value="kubemanager:${e(user.username)}" disabled></label></div><div id="userRBACBindingError" class="form-error hidden"></div><div class="rbac-binding-create-action"><button class="action-btn primary-action" id="userRBACBindingCreate" type="button">创建绑定</button></div></section><section class="section-box"><div class="container-head"><div><h4>当前绑定</h4><small>解绑会删除对应 Binding；没有其他引用时清理平台生成的 Role</small></div><button class="action-btn" id="userRBACBindingRefresh" type="button">刷新</button></div><div id="userRBACBindingList"><div class="empty-state">正在读取绑定…</div></div></section></div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    const templateSelect = modal.querySelector('#userRBACTemplate'), clusterSelect = modal.querySelector('#userRBACCluster'), namespaceField = modal.querySelector('#userRBACNamespaceField'), namespaceInput = modal.querySelector('#userRBACNamespace'), namespaceOptions = modal.querySelector('#userRBACNamespaceOptions');
    const refreshNamespaceMode = async () => {
      const source = templateByID(templateSelect.value), namespaced = source?.scope === 'Role';
      namespaceField.classList.toggle('hidden', !namespaced);
      if (!namespaced) { namespaceInput.value = ''; return; }
      const names = await clusterNamespaces(clusterSelect.value);
      namespaceOptions.innerHTML = names.map(name => `<option value="${e(name)}"></option>`).join('');
      if (!namespaceInput.value && names.length) namespaceInput.value = names.includes('default') ? 'default' : names[0];
      modal.querySelector('#userRBACNamespaceHint').textContent = names.length ? '可从目标集群已有命名空间中选择，也可直接输入' : '目标集群命名空间读取失败，可直接输入有效名称';
    };
    const loadBindings = async () => {
      const box = modal.querySelector('#userRBACBindingList');
      box.innerHTML = '<div class="empty-state">正在读取绑定…</div>';
      try {
        const result = await api(`/api/platform-rbac-bindings?userId=${encodeURIComponent(user.id)}`), items = result.items || [];
        box.innerHTML = items.map(item => `<article class="user-rbac-binding-item"><div><b>${e(item.templateName)}</b><span>${e(item.scope)} · ${e(item.clusterId)}${item.namespace ? ` / ${e(item.namespace)}` : ''}</span><small>${e(item.principal)} · ${e(item.roleName)}</small></div><button class="danger" type="button" data-unbind-rbac="${e(item.id)}">解绑</button></article>`).join('') || '<div class="empty-state">该用户尚未绑定 Kubernetes 权限模板</div>';
        box.querySelectorAll('[data-unbind-rbac]').forEach(button => button.onclick = async () => {
          button.disabled = true;
          try {
            const result = await api(`/api/platform-rbac-bindings?id=${encodeURIComponent(button.dataset.unbindRbac)}`, {method: 'DELETE'});
            await Promise.all([loadBindings(), loadTemplates()]);
            if (window.kubemanagerRbacState) window.kubemanagerRbacState.loaded = false;
            toast(result.warning || 'Kubernetes 权限已解绑');
          } catch (cause) { button.disabled = false; toast(cause.message); }
        });
      } catch (cause) { box.innerHTML = `<div class="empty-state">绑定读取失败：${e(cause.message)}</div>`; }
    };
    try {
      const [templateResult, clusters] = await Promise.all([api('/api/platform-rbac-templates'), clusterCatalog()]);
      templates = templateResult.items || []; window.kubemanagerRBACTemplates = templates;
      templateSelect.innerHTML = templates.map(item => `<option value="${e(item.id)}">${e(item.displayName)} · ${e(item.scope)}</option>`).join('') || '<option value="">请先在角色管理中创建模板</option>';
      clusterSelect.innerHTML = clusters.map(item => `<option value="${e(item.id)}">${e(item.name || item.id)} · ${item.readyNodes || 0}/${item.nodes || 0} Ready</option>`).join('') || `<option value="${e(selectedClusterID())}">${e(selectedClusterID())}</option>`;
      if (clusters.some(item => item.id === selectedClusterID())) clusterSelect.value = selectedClusterID();
      templateSelect.onchange = refreshNamespaceMode;
      clusterSelect.onchange = () => { namespaceInput.value = ''; refreshNamespaceMode(); };
      await Promise.all([refreshNamespaceMode(), loadBindings()]);
    } catch (cause) {
      modal.querySelector('#userRBACBindingError').textContent = cause.message;
      modal.querySelector('#userRBACBindingError').classList.remove('hidden');
    }
    modal.querySelector('#userRBACBindingRefresh').onclick = loadBindings;
    modal.querySelector('#userRBACBindingCreate').onclick = async event => {
      const source = templateByID(templateSelect.value), error = modal.querySelector('#userRBACBindingError');
      if (!source) { error.textContent = '请先在角色管理中创建集群角色模板'; error.classList.remove('hidden'); return; }
      const payload = {templateId: source.id, userId: user.id, clusterId: clusterSelect.value, namespace: source.scope === 'Role' ? namespaceInput.value.trim() : ''};
      if (source.scope === 'Role' && !payload.namespace) { error.textContent = 'Role 模板必须选择命名空间'; error.classList.remove('hidden'); return; }
      event.currentTarget.disabled = true; error.classList.add('hidden');
      try {
        await api('/api/platform-rbac-bindings', {method: 'POST', body: JSON.stringify(payload)});
        await Promise.all([loadBindings(), loadTemplates()]);
        if (window.kubemanagerRbacState) window.kubemanagerRbacState.loaded = false;
        toast('已在目标集群创建托管 RBAC 绑定');
      } catch (cause) { error.textContent = cause.message; error.classList.remove('hidden'); }
      finally { event.currentTarget.disabled = false; }
    };
  };

  function decorateUserRows() {
    document.querySelectorAll('#platformUserRows tr').forEach(row => {
      row.querySelectorAll('.user-rbac-action').forEach(button => button.remove());
      if (row.dataset.rbacTemplateReady === 'true') return;
      row.dataset.rbacTemplateReady = 'true';
    });
  }

  function managedRBACItem(kind, namespace, name) {
    const state = window.kubemanagerRbacState;
    return state?.items?.[kind]?.find(item => item.metadata?.name === name && (!['roles', 'rolebindings'].includes(kind) || (item.metadata?.namespace || 'default') === namespace));
  }
  function managedRBACFromArguments(kind, namespace, name) {
    const aliases = {role: 'roles', clusterrole: 'clusterroles', rolebinding: 'rolebindings', clusterrolebinding: 'clusterrolebindings'};
    return managedRBACItem(aliases[String(kind).toLowerCase()] || kind, namespace || 'default', name);
  }
  function goToUserBindings() {
    localStorage.setItem('kubemanager.adminTab', 'users'); module('admin');
    requestAnimationFrame(() => window.activateAdminPane?.('users'));
  }
  function decorateManagedRBAC() {
    const state = window.kubemanagerRbacState;
    if (!state) return;
    document.querySelectorAll('#rbacTablePane tbody tr:not([data-managed-checked])').forEach(row => {
      row.dataset.managedChecked = 'true';
      const name = row.querySelector('.resource-name b')?.textContent?.trim();
      const namespace = ['roles', 'rolebindings'].includes(state.kind) ? row.children[1]?.textContent?.trim() || 'default' : 'default';
      const item = managedRBACItem(state.kind, namespace, name);
      if (!isManaged(item)) return;
      row.classList.add('kubemanager-managed-rbac');
      const chip = document.createElement('i'); chip.className = 'rbac-managed-chip'; chip.textContent = 'kubemanager 托管';
      row.querySelector('.resource-name')?.append(chip);
      const actions = row.querySelector('.row-actions');
      if (actions) actions.innerHTML = '<span class="managed-lock">由模板绑定管理</span><button type="button" data-managed-user-link>到用户管理解绑</button>';
      actions?.querySelector('[data-managed-user-link]')?.addEventListener('click', goToUserBindings);
    });
    document.querySelectorAll('.rbac-detail-overlay:not([data-managed-checked])').forEach(overlay => {
      overlay.dataset.managedChecked = 'true';
      const name = (overlay.querySelector('.manage-head h2')?.textContent || '').split('·').pop()?.trim();
      const namespace = ['roles', 'rolebindings'].includes(state.kind) ? (overlay.querySelector('.manage-head p')?.textContent.split('·')[0].trim() || 'default') : 'default';
      const item = managedRBACItem(state.kind, namespace, name);
      if (!isManaged(item)) return;
      const menu = overlay.querySelector('.rbac-detail-menu > div');
      menu?.querySelector('[data-rbac-detail-action="edit"]')?.remove();
      menu?.querySelector('[data-rbac-detail-action="yaml"]')?.remove();
      menu?.querySelector('[data-rbac-detail-action="delete"]')?.remove();
      const note = document.createElement('div'); note.className = 'rbac-managed-detail-note';
      note.innerHTML = '<b>kubemanager 托管资源</b><span>此对象由集群角色模板绑定生成，不能在访问控制中直接修改或删除。</span><button class="action-btn" type="button">到用户管理解绑</button>';
      note.querySelector('button').onclick = () => { overlay.remove(); goToUserBindings(); };
      overlay.querySelector('.detail-metrics')?.before(note);
    });
  }

  let decorateQueued = false;
  new MutationObserver(() => {
    if (decorateQueued) return;
    decorateQueued = true;
    queueMicrotask(() => { decorateQueued = false; decorateUserRows(); decorateManagedRBAC(); });
  }).observe(document.body, {childList: true, subtree: true});

  const previousRbacOpenForm = window.rbacOpenForm;
  window.rbacOpenForm = function(kind, namespace, name) {
    if (name && isManaged(managedRBACItem(kind, namespace || 'default', name))) return toast('该资源由 kubemanager 模板托管，请到用户管理解绑');
    return previousRbacOpenForm?.apply(this, arguments);
  };
  const previousRbacDelete = window.rbacDelete;
  window.rbacDelete = function(kind, namespace, name) {
    if (isManaged(managedRBACItem(kind, namespace || 'default', name))) return toast('该资源由 kubemanager 模板托管，请到用户管理解绑');
    return previousRbacDelete?.apply(this, arguments);
  };
  const previousYAML = window.yaml;
  window.yaml = function(kind, namespace, name) {
    if (isManaged(managedRBACFromArguments(kind, namespace, name))) return toast('该 RBAC 资源由 kubemanager 模板托管，请到用户管理解绑');
    return previousYAML?.apply(this, arguments);
  };

  const previousActivateAdminPane = window.activateAdminPane;
  window.activateAdminPane = function(tab) {
    const result = previousActivateAdminPane?.apply(this, arguments);
    if (tab === 'roles' || (!tab && localStorage.getItem('kubemanager.adminTab') === 'roles')) loadTemplates();
    requestAnimationFrame(decorateUserRows);
    return result;
  };
  document.addEventListener('click', event => {
    if (event.target.id === 'rbacTemplateCreate') openRBACTemplateForm();
    if (event.target.id === 'rbacTemplateRefresh') loadTemplates();
  });
})();
