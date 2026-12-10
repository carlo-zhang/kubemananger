(() => {
  const projectURL = 'https://github.com/carlo-zhang/kubemananger';
  const githubIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 .7a11.5 11.5 0 0 0-3.64 22.4c.58.1.79-.25.79-.56v-2.23c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.72 1.27 3.38.97.1-.75.4-1.27.74-1.56-2.58-.3-5.29-1.29-5.29-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.47.11-3.05 0 0 .97-.31 3.16 1.18a10.9 10.9 0 0 1 5.76 0c2.19-1.49 3.15-1.18 3.15-1.18.64 1.58.24 2.76.12 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.72 5.39-5.31 5.68.42.36.79 1.07.79 2.16v3.2c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .7Z"/></svg>';

  function ensureProjectLink() {
    const sidebar = document.querySelector('.sidebar');
    const link = sidebar?.querySelector(':scope > .brand');
    if (!sidebar || !link) return;
    sidebar.querySelectorAll('.sidebar-project').forEach(project => project.remove());
    link.classList.add('sidebar-platform-brand-v71');
    if (link.tagName === 'A' && !link.getAttribute('href') && link.dataset.projectEnabled !== 'false') link.href = projectURL;
    link.onclick = event => { if (link.classList.contains('disabled') || link.dataset.projectEnabled === 'false') event.preventDefault(); };
  }

  function syncProjectLink() {
    const link = document.querySelector('.sidebar-platform-brand-v71');
    if (!link) return;
    const disabled = link.dataset.projectEnabled === 'false' || (view === 'admin' && (localStorage.getItem('kubemanager.adminTab') || 'status') === 'status');
    link.classList.toggle('disabled', disabled);
    link.setAttribute('aria-disabled', String(disabled));
    link.title = disabled ? '当前已在关于平台' : '在 GitHub 打开 kubemanager';
  }

  function ensureAboutProject() {
    const grid = document.querySelector('[data-admin-pane="status"] .admin-grid');
    if (!grid || grid.querySelector('.about-project-card')) return;
    const card = document.createElement('article');
    card.className = 'panel about-project-card';
    card.innerHTML = `<div class="panel-head"><div><h2>项目信息</h2><p>kubemanager</p></div><span class="badge info" data-project-version>…</span></div><div class="project-identity">${githubIcon}<div><b>kubemanager</b><span>开源 Kubernetes 多集群管理平台</span></div></div><div class="detail-lines"><div><span>项目地址</span><b>${e(projectURL)}</b></div><div><span>当前版本</span><b data-project-version>…</b></div><div><span>开源许可</span><b>Apache License 2.0</b></div></div><div class="management-actions"><a class="action-btn" href="${projectURL}" target="_blank" rel="noopener noreferrer">GitHub 项目</a></div>`;
    grid.append(card);
    // The version comes from /api/system, which is injected at image build
    // time, so the card always matches the running image instead of a
    // hard-coded release string.
    if (typeof api === 'function') {
      api('/api/system').then(info => {
        const version = info && info.version ? String(info.version) : '';
        if (!version) return;
        card.querySelectorAll('[data-project-version]').forEach(node => { node.textContent = version; });
      }).catch(() => {});
    }
  }

  // The regular navigation now owns node operations only. Cluster connection
  // CRUD remains in Platform Management > Cluster Management.
  if (typeof clusters === 'function') {
    const previousClusters = clusters;
    clusters = function() {
      const template = document.createElement('template');
      template.innerHTML = previousClusters();
      template.content.querySelector('[data-cluster-panel="inventory"]')?.remove();
      const tabs = template.content.querySelector('.cluster-page-tabs');
      tabs?.querySelector('[data-cluster-pane="inventory"]')?.remove();
      const nodesButton = tabs?.querySelector('[data-cluster-pane="nodes"]');
      if (nodesButton) { nodesButton.classList.add('on'); nodesButton.textContent = '节点管理'; }
      const nodesPanel = template.content.querySelector('[data-cluster-panel="nodes"]');
      nodesPanel?.classList.remove('hidden');
      return template.innerHTML;
    };
  }

  const namespaceCache = new Map();
  const protectedNamespaces = new Set(['kube-system','kube-public','kube-node-lease','kubemanager-system']);
  async function namespaceNames(clusterID) {
    if (namespaceCache.has(clusterID)) return namespaceCache.get(clusterID);
    const task = (async () => {
      if (clusterID === (window.currentClusterId || currentClusterId)) {
        const local = it('namespaces').map(item => item.metadata?.name).filter(Boolean);
        if (local.length) return local.filter(name => !protectedNamespaces.has(name)).sort();
      }
      const response = await fetch('/api/summary', {headers:{Accept:'application/json','X-Kubemanager-Cluster':clusterID}});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '命名空间读取失败');
      return (result.namespaces?.items || []).map(item => item.metadata?.name).filter(name => name && !protectedNamespaces.has(name)).sort();
    })();
    namespaceCache.set(clusterID, task);
    try { return await task; } catch (cause) { namespaceCache.delete(clusterID); throw cause; }
  }

  function selectedSummary(values, options, allLabel) {
    if (values.includes('*')) return allLabel;
    const labels = values.map(value => options.find(option => option.value === value)?.label || value);
    if (!labels.length) return '请选择';
    return labels.length > 2 ? `${labels.slice(0,2).join('、')} 等 ${labels.length} 项` : labels.join('、');
  }

  function multiSelect(type, index, options, values, allLabel) {
    const normalized = [...new Set(values)];
    return `<details class="permission-multi" data-multi="${type}:${index}"><summary>${e(selectedSummary(normalized,options,allLabel))}</summary><div class="permission-multi-options">${options.map(option => `<label><input type="checkbox" data-permission-choice="${type}:${index}" value="${e(option.value)}" ${normalized.includes(option.value)?'checked':''}><span>${e(option.label)}</span></label>`).join('')}</div></details>`;
  }

  window.openUserPermissionForm = async function(userID, username, role) {
    if (window.kubemanagerCurrentUser?.role !== 'admin') return toast('仅平台管理员可以配置授权范围');
    if (role === 'admin') return toast('平台管理员始终拥有全部集群与命名空间权限');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal permission-scope-overlay';
    overlay.innerHTML = '<div class="manage-card permission-scope-v65"><div class="permission-loading">正在读取授权范围…</div></div>';
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.onclick = event => { if (event.target === overlay) close(); };
    let groups = [], rbacTemplates = [], existingBindings = [];
    let catalog = window.kubemanagerClusters?.() || [];
    if (!catalog.length) catalog = await window.kubemanagerRefreshClusters?.() || [];
    try {
      const [permissionResult, templateResult, bindingResult] = await Promise.all([
        api(`/api/platform-user-permissions?userId=${encodeURIComponent(userID)}`),
        api('/api/platform-rbac-templates'),
        api(`/api/platform-rbac-bindings?userId=${encodeURIComponent(userID)}`)
      ]);
      rbacTemplates = templateResult.items || [];
      existingBindings = bindingResult.items || [];
      window.kubemanagerRBACTemplates = rbacTemplates;
      const availableClusters = catalog.map(item => item.id);
      const permissionItems = (permissionResult.items || []).flatMap(item => {
        const clusterIDs = item.clusterId === '*' && availableClusters.length ? availableClusters : [item.clusterId || window.currentClusterId || currentClusterId || 'in-cluster'];
        return clusterIDs.map(clusterId => ({...item, clusterId}));
      });
      const usedBindings = new Set();
      groups = permissionItems.map(item => {
        const binding = existingBindings.find(candidate => !usedBindings.has(candidate.id) && candidate.clusterId === item.clusterId && (candidate.scope === 'ClusterRole' ? item.namespace === '*' : candidate.namespace === item.namespace));
        if (binding) usedBindings.add(binding.id);
        return {clusterId:item.clusterId, namespaces:[item.namespace || '*'], access:item.access || (role === 'viewer' ? 'viewer' : 'editor'), templateId:binding?.templateId || '', bindingId:binding?.id || '', namespaceOptions:null};
      });
      existingBindings.filter(binding => !usedBindings.has(binding.id)).forEach(binding => groups.push({clusterId:binding.clusterId, namespaces:[binding.scope === 'Role' ? binding.namespace : '*'], access:role === 'viewer' ? 'viewer' : templateAccess(binding.templateId), templateId:binding.templateId, bindingId:binding.id, namespaceOptions:null}));
    } catch (cause) {
      overlay.firstElementChild.innerHTML = `<div class="manage-head"><h2>授权范围</h2><button class="close" type="button">×</button></div><div class="form-error">${e(cause.message)}</div>`;
      overlay.querySelector('.close').onclick = close;
      return;
    }
    const clusterOptions = catalog.map(item => ({value:item.id,label:item.name || item.id}));
    if (!clusterOptions.length) clusterOptions.push({value:window.currentClusterId || currentClusterId || 'in-cluster',label:window.currentClusterId || currentClusterId || 'in-cluster'});
    const card = overlay.firstElementChild;

    function selectedTemplate(templateID) { return rbacTemplates.find(item => item.id === templateID); }
    function templateAccess(templateID) {
      if (role === 'viewer') return 'viewer';
      const template = selectedTemplate(templateID);
      const readOnly = template?.rules?.every(rule => (rule.verbs || []).every(verb => ['get','list','watch'].includes(verb)));
      return readOnly ? 'viewer' : 'editor';
    }
    function permissionOptions(group) {
      const base = `<option value="builtin:viewer" ${!group.templateId && group.access === 'viewer' ? 'selected' : ''}>平台只读</option>${role === 'viewer' ? '' : `<option value="builtin:editor" ${!group.templateId && group.access === 'editor' ? 'selected' : ''}>平台可写</option>`}`;
      const templates = rbacTemplates.map(item => `<option value="template:${e(item.id)}" ${group.templateId === item.id ? 'selected' : ''}>${e(item.displayName)} · ${e(item.scope)}</option>`).join('');
      return `${base}${templates ? `<optgroup label="集群角色模板">${templates}</optgroup>` : ''}`;
    }
    function clusterSelectOptions(clusterID) {
      const options = clusterOptions.some(item => item.value === clusterID) ? clusterOptions : [{value:clusterID,label:clusterID},...clusterOptions];
      return options.map(option => `<option value="${e(option.value)}" ${option.value === clusterID ? 'selected' : ''}>${e(option.label)}</option>`).join('');
    }

    async function loadNamespaceChoices(index) {
      const group = groups[index];
      if (!group || group.namespaceOptions !== null) return;
      group.namespaceOptions = [];
      try {
        group.namespaceOptions = await namespaceNames(group.clusterId);
      } catch (cause) {
        group.namespaceError = cause.message;
      }
      if (overlay.isConnected) draw();
    }

    function draw() {
      card.innerHTML = `<div class="manage-head"><div><h2>授权范围 · ${e(username)}</h2><p>每行对应一个集群，可继续添加范围</p></div><button class="close" type="button" aria-label="关闭">×</button></div><section class="section-box"><div class="container-head"><div><h4>范围授权</h4></div><button class="action-btn" id="addPermissionGroup" type="button">＋ 添加范围</button></div><div class="permission-v65-head"><span>集群</span><span>命名空间</span><span>权限模板</span><i></i></div><div>${groups.map((group,index) => {
        const nsOptions = [{value:'*',label:'全部命名空间'},...[...new Set([...(group.namespaceOptions || []),...group.namespaces.filter(value=>value!=='*')])].map(value=>({value,label:value}))];
        const template = selectedTemplate(group.templateId);
        const namespaceControl = template?.scope === 'ClusterRole' ? '<div class="permission-cluster-scope">集群级</div>' : multiSelect('namespace',index,nsOptions,group.namespaces,'全部命名空间');
        return `<div class="permission-v65-row"><select data-permission-cluster="${index}">${clusterSelectOptions(group.clusterId)}</select>${namespaceControl}<select data-permission-template="${index}">${permissionOptions(group)}</select><button class="permission-row-remove" data-remove-permission="${index}" type="button" aria-label="删除范围">−</button>${group.namespaceError?`<small class="form-error">${e(group.namespaceError)}</small>`:''}</div>`;
      }).join('') || '<div class="empty-state">尚未限制范围；该用户继承平台角色的全局范围。</div>'}</div></section><div id="permissionScopeError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="savePermissionScope" type="button">保存授权范围</button></div>`;
      card.querySelectorAll('.close').forEach(button => button.onclick = close);
      card.querySelector('#addPermissionGroup').onclick = () => { groups.push({clusterId:window.currentClusterId || currentClusterId || clusterOptions[0].value,namespaces:['*'],access:role==='viewer'?'viewer':'editor',templateId:'',namespaceOptions:null});draw();loadNamespaceChoices(groups.length-1); };
      card.querySelectorAll('[data-remove-permission]').forEach(button => button.onclick = () => { groups.splice(Number(button.dataset.removePermission),1);draw(); });
      card.querySelectorAll('[data-permission-cluster]').forEach(select => select.onchange = () => {
        const index = Number(select.dataset.permissionCluster), group = groups[index];
        group.clusterId = select.value; group.namespaceOptions = null; group.namespaceError = '';
        draw(); loadNamespaceChoices(index);
      });
      card.querySelectorAll('[data-permission-template]').forEach(select => select.onchange = () => {
        const index = Number(select.dataset.permissionTemplate), group = groups[index];
        if (select.value.startsWith('template:')) {
          group.templateId = select.value.slice(9); group.access = templateAccess(group.templateId);
          if (selectedTemplate(group.templateId)?.scope === 'ClusterRole') group.namespaces = ['*'];
        } else {
          group.templateId = ''; group.access = select.value.slice(8) || 'viewer';
        }
        draw();
        if (selectedTemplate(group.templateId)?.scope !== 'ClusterRole') loadNamespaceChoices(index);
      });
      card.querySelectorAll('[data-permission-choice]').forEach(input => input.onchange = () => {
        const [,indexText] = input.dataset.permissionChoice.split(':'), index=Number(indexText), group=groups[index];
        let values = [...group.namespaces];
        if (input.checked) values = input.value==='*' ? ['*'] : [...values.filter(value=>value!=='*'),input.value];
        else values = values.filter(value=>value!==input.value);
        group.namespaces = [...new Set(values)];
        draw();
      });
      card.querySelector('#savePermissionScope').onclick = save;
      groups.forEach((group,index)=>{ if(group.namespaceOptions===null) loadNamespaceChoices(index); });
    }

    async function save() {
      const error=card.querySelector('#permissionScopeError'),button=card.querySelector('#savePermissionScope');
      if (groups.some(group=>!group.clusterId||!group.namespaces.length)) { error.textContent='每条范围至少选择一个集群和一个命名空间。';error.classList.remove('hidden');return; }
      if (groups.some(group=>selectedTemplate(group.templateId)?.scope==='Role'&&group.namespaces.includes('*'))) { error.textContent='Role 模板必须选择具体命名空间，不能使用全部命名空间。';error.classList.remove('hidden');return; }
      const expanded=groups.flatMap(group=>group.namespaces.map(namespace=>({clusterId:group.clusterId,namespace,access:group.templateId?templateAccess(group.templateId):group.access})));
      const unique=new Map();
      expanded.forEach(item => {
        const key = `${item.clusterId}\u0000${item.namespace}`, previous = unique.get(key);
        if (!previous || item.access === 'editor') unique.set(key,item);
      });
      const items=[...unique.values()];
      if(items.length>100){error.textContent='展开后的授权范围不能超过 100 条。';error.classList.remove('hidden');return;}
      const desiredBindings = new Map();
      groups.forEach(group => {
        const template = selectedTemplate(group.templateId);
        if (!template) return;
        const namespaces = template.scope === 'Role' ? group.namespaces : [''];
        namespaces.forEach(namespace => desiredBindings.set(`${template.id}\u0000${group.clusterId}\u0000${namespace}`,{templateId:template.id,userId:userID,clusterId:group.clusterId,namespace}));
      });
      const currentBindings = new Map(existingBindings.map(binding => [`${binding.templateId}\u0000${binding.clusterId}\u0000${binding.namespace || ''}`,binding]));
      button.disabled=true;button.textContent='保存中…';error.classList.add('hidden');
      try{
        await api(`/api/platform-user-permissions?userId=${encodeURIComponent(userID)}`,{method:'PUT',body:JSON.stringify({items})});
        for (const [key,payload] of desiredBindings) if (!currentBindings.has(key)) {
          const result = await api('/api/platform-rbac-bindings',{method:'POST',body:JSON.stringify(payload)}), binding = result.binding;
          if (binding) { currentBindings.set(key,binding); existingBindings.push(binding); }
        }
        for (const [key,binding] of [...currentBindings]) if (!desiredBindings.has(key)) {
          await api(`/api/platform-rbac-bindings?id=${encodeURIComponent(binding.id)}`,{method:'DELETE'});
          currentBindings.delete(key); existingBindings = existingBindings.filter(item => item.id !== binding.id);
        }
        close();await window.loadPlatformUsers?.();await window.loadRBACTemplates?.();toast(items.length?`已保存 ${items.length} 条授权范围`:'已恢复平台角色的全局范围');
      }catch(cause){error.textContent=`授权保存未完全完成：${cause.message}`;error.classList.remove('hidden');button.disabled=false;button.textContent='重试保存'}
    }
    draw();
  };

  const previousLoadAdmin = loadAdmin;
  loadAdmin = async function() { await previousLoadAdmin(); ensureAboutProject(); syncProjectLink(); };
  const previousActivateAdminPane = window.activateAdminPane;
  window.activateAdminPane = function(tab) { previousActivateAdminPane?.(tab); if ((tab || localStorage.getItem('kubemanager.adminTab')) === 'status') ensureAboutProject(); syncProjectLink(); };
  document.addEventListener('click',event=>{if(event.target.closest('[data-admin],[data-view]'))setTimeout(syncProjectLink,0)});
  window.addEventListener('kubemanager:clusterchange',()=>namespaceCache.clear());
  ensureProjectLink();
  syncProjectLink();
})();
