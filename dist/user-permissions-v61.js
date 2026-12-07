(() => {
  const protectedNamespaces = new Set(['kube-system', 'kube-public', 'kube-node-lease', 'kubemanager-system']);
  const namespaceCache = new Map();
  const rbacCapabilities = new Map();
  const rbacCapabilityRequests = new Map();
  const clusterRbacKinds = new Set(['clusterroles', 'clusterrolebindings']);
  let capabilityUser = window.kubemanagerCurrentUser || null;
  let capabilityEpoch = 0;
  const writeWords = /创建|新增|安装|更新|编辑|修改|管理|删除|卸载|升级|重启|启动|停止|暂停|恢复|伸缩|镜像|终端|控制台|文件|上传|Drain|污点|注解|标签|转发|应用|保存|发布|执行/;

  function syncCapabilitySession() {
    const user = window.kubemanagerCurrentUser || null;
    if (user === capabilityUser) return;
    capabilityUser = user;
    capabilityEpoch += 1;
    rbacCapabilities.clear();
    rbacCapabilityRequests.clear();
  }

  const rbacCapabilityKey = () => {
    const user = window.kubemanagerCurrentUser;
    if (!user) return '';
    return `${String(user.id || user.username || '')}\u0000${currentClusterId || 'in-cluster'}`;
  };

  window.kubemanagerRbacCan = function(kind, verb = 'list') {
    syncCapabilitySession();
    if (!clusterRbacKinds.has(kind)) return true;
    const user = window.kubemanagerCurrentUser;
    if (!user) return false;
    if (user.role === 'admin') return true;
    return rbacCapabilities.get(rbacCapabilityKey())?.resources?.[kind]?.[verb] === true;
  };

  window.kubemanagerLoadRbacCapabilities = async function(force = false) {
    syncCapabilitySession();
    const user = window.kubemanagerCurrentUser;
    if (!user || user.role === 'admin') return null;
    const key = rbacCapabilityKey();
    const cluster = currentClusterId || 'in-cluster';
    if (!force && rbacCapabilities.has(key)) return rbacCapabilities.get(key);
    if (rbacCapabilityRequests.has(key)) return rbacCapabilityRequests.get(key);
    if (force) rbacCapabilities.delete(key);
    const epoch = capabilityEpoch;
    const request = (async () => {
      let capabilities = null;
      try {
        const result = await api('/api/rbac/capabilities');
        if (result.clusterId && result.clusterId !== cluster) throw Error('集群授权结果已过期');
        capabilities = result;
      } catch (_) {
        // A failed permission probe must never make cluster-scoped controls visible.
        capabilities = {clusterId: cluster, resources: {}};
      }
      if (epoch === capabilityEpoch && key === rbacCapabilityKey()) {
        rbacCapabilities.set(key, capabilities);
        scheduleVisibility();
      }
      return capabilities;
    })();
    rbacCapabilityRequests.set(key, request);
    try { return await request; }
    finally { rbacCapabilityRequests.delete(key); }
  };

  function permissions() {
    return Array.isArray(window.kubemanagerCurrentUser?.namespacePermissions)
      ? window.kubemanagerCurrentUser.namespacePermissions
      : [];
  }

  window.kubemanagerHasNamespaceScope = function() {
    const user = window.kubemanagerCurrentUser;
    return Boolean(user && user.role !== 'admin' && permissions().length);
  };

  window.kubemanagerCanNamespace = function(namespace = '*', write = false, clusterID = window.currentClusterId || currentClusterId) {
    const user = window.kubemanagerCurrentUser;
    if (!user) return false;
    if (user.role === 'admin') return true;
    if (write && user.role === 'viewer') return false;
    const grants = permissions();
    if (!grants.length) return !write || user.role === 'editor';
    const targetCluster = clusterID || 'in-cluster';
    return grants.some(grant => {
      const clusterMatch = grant.clusterId === '*' || grant.clusterId === targetCluster;
      const namespaceMatch = grant.namespace === '*' || grant.namespace === namespace;
      return clusterMatch && namespaceMatch && (!write || grant.access === 'editor');
    });
  };

  function canWriteAnyCurrentCluster() {
    const user = window.kubemanagerCurrentUser;
    if (!user || user.role === 'viewer') return false;
    if (user.role === 'admin' || !permissions().length) return true;
    return permissions().some(grant => (grant.clusterId === '*' || grant.clusterId === currentClusterId) && grant.access === 'editor');
  }

  async function fetchNamespaces(clusterID) {
    if (!clusterID || clusterID === '*') return [];
    if (namespaceCache.has(clusterID)) return namespaceCache.get(clusterID);
    const promise = (async () => {
      if (clusterID === currentClusterId) {
        const names = it('namespaces').map(item => item.metadata?.name).filter(Boolean);
        if (names.length) return names.filter(name => !protectedNamespaces.has(name)).sort();
      }
      const response = await fetch('/api/summary', {headers:{'Accept':'application/json','X-Kubemanager-Cluster':clusterID}});
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || '命名空间读取失败');
      return (result.namespaces?.items || []).map(item => item.metadata?.name).filter(name => name && !protectedNamespaces.has(name)).sort();
    })();
    namespaceCache.set(clusterID, promise);
    try { return await promise; } catch (cause) { namespaceCache.delete(clusterID); throw cause; }
  }

  function clusterOptions(value) {
    const catalog = window.kubemanagerClusters?.() || [];
    const items = [{id:'*', name:'全部已授权集群'}, ...catalog];
    if (value && !items.some(item => item.id === value)) items.push({id:value, name:`已保存集群 ${value}`});
    return items.map(item => `<option value="${e(item.id)}" ${item.id === value ? 'selected' : ''}>${e(item.name || item.id)} · ${e(item.id)}</option>`).join('');
  }

  window.openUserPermissionForm = async function(userID, username, role) {
    if (window.kubemanagerCurrentUser?.role !== 'admin') return toast('仅平台管理员可以配置授权范围');
    if (role === 'admin') return toast('平台管理员始终拥有全部集群与命名空间权限');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal permission-scope-overlay';
    overlay.innerHTML = `<div class="manage-card permission-scope-card"><div class="manage-head"><div><h2>授权范围 · ${e(username)}</h2><p>选择允许访问的集群、命名空间和操作级别</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="permission-loading">正在读取授权范围…</div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.onclick = event => { if (event.target === overlay) close(); };
    overlay.querySelector('.close').onclick = close;
    let grants = [], templates = [];
    try {
      const [scopeResult, templateResult] = await Promise.all([
        api(`/api/platform-user-permissions?userId=${encodeURIComponent(userID)}`),
        api('/api/platform-role-templates')
      ]);
      grants = (scopeResult.items || []).map(item => ({clusterId:item.clusterId || '*', namespace:item.namespace || '*', access:item.access || role}));
      templates = templateResult.items || [];
    } catch (cause) {
      overlay.querySelector('.permission-loading').innerHTML = `<div class="form-error">${e(cause.message)}</div>`;
      return;
    }

    const card = overlay.querySelector('.permission-scope-card');
    const draw = () => {
      const template = templates.find(item => item.id === role);
      card.innerHTML = `<div class="manage-head"><div><h2>授权范围 · ${e(username)}</h2><p>${e(template?.name || role)} · ${e(template?.description || '按命名空间授权')}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="permission-scope-note ${grants.length ? '' : 'warning'}"><b>${grants.length ? `已配置 ${grants.length} 条范围授权` : '当前继承平台角色的全局范围'}</b><span>${grants.length ? '同一资源命中任意一条授权即可访问；编辑权限包含查看。' : '添加第一条授权后，账号将只看到获授权的集群与命名空间。'}</span></div><div class="permission-role-templates">${templates.map(item => `<div class="${item.id === role ? 'active' : ''}"><b>${e(item.name)}</b><span>${e(item.description)}</span></div>`).join('')}</div><section class="section-box permission-list-section"><div class="container-head"><div><h4>集群与命名空间范围</h4><p class="field-help">命名空间支持从列表选择，也可以直接填写名称；使用 * 表示全部。</p></div><button class="action-btn" id="addPermissionScope" type="button">＋ 添加范围</button></div><div class="permission-scope-head"><span>集群</span><span>命名空间</span><span>权限</span><i></i></div><div id="permissionScopeRows">${grants.map((grant, index) => `<div class="permission-scope-row" data-permission-row="${index}"><select data-permission-cluster="${index}">${clusterOptions(grant.clusterId)}</select><div><input data-permission-namespace="${index}" list="permissionNamespaces${index}" value="${e(grant.namespace)}" placeholder="default 或 *" autocomplete="off"><datalist id="permissionNamespaces${index}"><option value="*">全部命名空间</option></datalist></div><select data-permission-access="${index}"><option value="viewer" ${grant.access === 'viewer' ? 'selected' : ''}>只读</option><option value="editor" ${grant.access === 'editor' ? 'selected' : ''}>可写</option></select><button class="permission-remove" data-remove-permission="${index}" type="button" aria-label="删除授权">−</button></div>`).join('') || '<div class="empty-state permission-empty">尚未限制范围；该用户当前继承全局权限。</div>'}</div></section><div id="permissionScopeError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="savePermissionScope" type="button">保存授权范围</button></div>`;
      card.querySelectorAll('.close').forEach(button => button.onclick = close);
      card.querySelector('#addPermissionScope').onclick = () => {
        const suggested = it('namespaces').map(item => item.metadata?.name).find(name => !protectedNamespaces.has(name)) || 'default';
        grants.push({clusterId:currentClusterId || 'in-cluster', namespace:suggested, access:role === 'viewer' ? 'viewer' : 'editor'});
        draw();
      };
      card.querySelectorAll('[data-remove-permission]').forEach(button => button.onclick = () => {
        grants.splice(Number(button.dataset.removePermission), 1);
        draw();
      });
      card.querySelectorAll('[data-permission-cluster]').forEach(select => {
        const index = Number(select.dataset.permissionCluster);
        select.onchange = () => { grants[index].clusterId = select.value; populateNamespaces(index); };
      });
      card.querySelectorAll('[data-permission-namespace]').forEach(input => {
        const index = Number(input.dataset.permissionNamespace);
        input.oninput = () => { grants[index].namespace = input.value; };
      });
      card.querySelectorAll('[data-permission-access]').forEach(select => {
        const index = Number(select.dataset.permissionAccess);
        select.onchange = () => { grants[index].access = select.value; };
      });
      card.querySelector('#savePermissionScope').onclick = save;
      grants.forEach((_, index) => populateNamespaces(index));
    };

    const populateNamespaces = async index => {
      const list = card.querySelector(`#permissionNamespaces${index}`);
      if (!list || !grants[index]) return;
      list.innerHTML = '<option value="*">全部命名空间</option>';
      try {
        const names = await fetchNamespaces(grants[index].clusterId);
        if (!list.isConnected) return;
        list.innerHTML = '<option value="*">全部命名空间</option>' + names.map(name => `<option value="${e(name)}"></option>`).join('');
      } catch (cause) {
        const error = card.querySelector('#permissionScopeError');
        if (error) { error.textContent = `命名空间候选项读取失败：${cause.message}；仍可手动填写。`; error.classList.remove('hidden'); }
      }
    };

    const save = async () => {
      const error = card.querySelector('#permissionScopeError');
      const button = card.querySelector('#savePermissionScope');
      const items = grants.map(item => ({clusterId:(item.clusterId || '*').trim(), namespace:(item.namespace || '').trim(), access:item.access}));
      if (items.some(item => !item.namespace)) {
        error.textContent = '请填写命名空间；需要全部命名空间时填写 *。'; error.classList.remove('hidden'); return;
      }
      const duplicate = new Set(items.map(item => `${item.clusterId}\u0000${item.namespace}`)).size !== items.length;
      if (duplicate) { error.textContent = '同一集群和命名空间不能重复授权。'; error.classList.remove('hidden'); return; }
      button.disabled = true; button.textContent = '保存中…'; error.classList.add('hidden');
      try {
        await api(`/api/platform-user-permissions?userId=${encodeURIComponent(userID)}`, {method:'PUT', body:JSON.stringify({items})});
        close();
        await window.loadPlatformUsers?.();
        toast(items.length ? '授权范围已保存' : '已恢复平台角色的全局范围');
      } catch (cause) {
        error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; button.textContent = '保存授权范围';
      }
    };
    draw();
  };

  function navigationVisibility() {
    syncCapabilitySession();
    const scoped = window.kubemanagerHasNamespaceScope();
    const hideSelectors = [
      '#nav > button[data-view="clusters"]', '#nav > button[data-view="helm"]', '.resource-nav-group',
      '.service-nav-group [data-network="ingressclass"]', '.service-nav-group [data-network="gatewayclass"]',
      '.config-nav-group [data-config="validatingwebhooks"]', '.config-nav-group [data-config="mutatingwebhooks"]',
      '.storage-nav-group [data-storage="pv"]', '.storage-nav-group [data-storage="sc"]'
    ];
    document.querySelectorAll(hideSelectors.join(',')).forEach(node => node.classList.toggle('permission-hidden', scoped));
    clusterRbacKinds.forEach(kind => {
      document.querySelectorAll(`.rbac-nav-group [data-rbac="${kind}"]`).forEach(node =>
        node.classList.toggle('permission-hidden',
          !window.kubemanagerRbacCan(kind, 'list') && !window.kubemanagerRbacCan(kind, 'create')));
    });
    if (scoped) {
      if (['ingressclass', 'gatewayclass'].includes(localStorage.getItem('kubemanager.networkKind'))) localStorage.setItem('kubemanager.networkKind', 'service');
      if (['validatingwebhooks', 'mutatingwebhooks'].includes(localStorage.getItem('kubemanager.configKind'))) localStorage.setItem('kubemanager.configKind', 'configmaps');
      if (['pv', 'sc'].includes(localStorage.getItem('kubemanager.storageKind'))) localStorage.setItem('kubemanager.storageKind', 'pvc');
      if (['clusters', 'helm', 'resources'].includes(view)) {
        localStorage.setItem('kubemanager.view', 'overview');
        module('overview');
      }
    }
  }

  function rowNamespace(row) {
    const grants = permissions().filter(grant => grant.namespace !== '*');
    const candidates = [...row.querySelectorAll('.badge.info,[data-namespace],td')].map(node => (node.dataset?.namespace || node.textContent || '').trim());
    return grants.map(grant => grant.namespace).find(namespace => candidates.some(value => value === namespace || value.startsWith(`${namespace} ·`) || value.includes(`\n${namespace}\n`))) || '*';
  }

  function applyWriteVisibility(root = document) {
    const scoped = window.kubemanagerHasNamespaceScope();
    const clusterRbacView = view === 'rbac' && clusterRbacKinds.has(window.kubemanagerRbacState?.kind);
    navigationVisibility();
    if (window.kubemanagerCurrentUser && window.kubemanagerCurrentUser.role !== 'admin') {
      void window.kubemanagerLoadRbacCapabilities();
    }
    if (!scoped) {
      root.querySelectorAll?.('.permission-write-hidden').forEach(node => node.classList.remove('permission-write-hidden'));
      return;
    }
    if (!canWriteAnyCurrentCluster()) {
      root.querySelectorAll?.('#createBtn,.primary-action[id*="create" i],.primary-action[id*="add" i]').forEach(node => {
        if (node.id === 'createBtn' && clusterRbacView && window.kubemanagerRbacCan(window.kubemanagerRbacState.kind, 'create')) {
          node.classList.remove('permission-write-hidden');
        } else {
          node.classList.add('permission-write-hidden');
        }
      });
    }
    root.querySelectorAll?.('tr').forEach(row => {
      if (clusterRbacView && row.closest('.rbac-table')) return;
      const namespace = rowNamespace(row);
      if (window.kubemanagerCanNamespace(namespace, true)) return;
      row.querySelectorAll('.row-actions button,.row-actions details').forEach(control => {
        if (writeWords.test(control.textContent || control.getAttribute('aria-label') || '')) control.classList.add('permission-write-hidden');
      });
    });
    root.querySelectorAll?.('.manage-modal').forEach(modal => {
      const text = modal.querySelector('.manage-head p')?.textContent || '';
      const grantNames = permissions().filter(item => item.namespace !== '*').map(item => item.namespace);
      const namespace = grantNames.find(name => text.split(/[\s·/]+/).includes(name));
      if (namespace && !window.kubemanagerCanNamespace(namespace, true)) {
        modal.querySelectorAll('button').forEach(button => {
          if (writeWords.test(button.textContent || '')) button.classList.add('permission-write-hidden');
        });
      }
    });
  }

  let scheduled = false;
  const scheduleVisibility = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; applyWriteVisibility(document); });
  };
  new MutationObserver(scheduleVisibility).observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['data-platform-role']});
  window.addEventListener('kubemanager:clusterchange', () => {
    namespaceCache.clear();
    rbacCapabilities.clear();
    rbacCapabilityRequests.clear();
    capabilityEpoch += 1;
    scheduleVisibility();
  });
  scheduleVisibility();
})();
