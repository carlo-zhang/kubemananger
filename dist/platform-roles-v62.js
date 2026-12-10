(() => {
  let roles = [], groups = [], modules = [], query = '', roleScope = 'all', rolePage = 1, rolePageSize = 10;
  const baseNames = {admin:'管理员', editor:'可写', viewer:'只读'};

  const previousAdminView = adminView;
  adminView = function() {
    const base = previousAdminView();
    const marker = '</div><section data-admin-pane="status"';
    const tabs = '<button data-admin-tab="roles">角色管理</button><button data-admin-tab="groups">用户组</button>';
    const panes = `<section data-admin-pane="roles" class="hidden"><div class="module-filterbar role-toolbar"><label class="role-search-field"><span>检索</span><div class="role-search-control"><select id="platformRoleScope" aria-label="检索范围"><option value="all" ${roleScope==='all'?'selected':''}>全部</option><option value="platform" ${roleScope==='platform'?'selected':''}>平台角色</option><option value="template" ${roleScope==='template'?'selected':''}>角色模板</option></select><input id="platformRoleSearch" value="${e(query)}" placeholder="名称、标识或说明" autocomplete="off"></div></label><button class="action-btn icon-action role-refresh" id="platformRoleRefresh" aria-label="刷新角色" title="刷新">↻</button><button class="action-btn primary-action" id="platformRoleCreate" type="button">＋ 新建角色</button><button class="action-btn primary-action" id="rbacTemplateCreate" type="button">＋ 创建角色模板</button></div><article class="panel platform-role-panel"><div class="panel-head"><div><h2>平台角色</h2></div></div><div id="platformRoleList" class="platform-role-list-wrap"><div class="empty-state">正在读取角色…</div></div></article></section><section data-admin-pane="groups" class="hidden"><div class="module-filterbar"><div><b id="platformGroupCount">0</b><span> 个用户组</span></div><button class="action-btn" id="platformGroupRefresh">刷新</button><button class="action-btn primary-action" id="platformGroupCreate">＋ 新建用户组</button></div><article class="panel"><div class="panel-head"><div><h2>用户组</h2><p>用户可加入多个组，并继承各组绑定角色的权限与模块</p></div></div><div class="table-wrap"><table class="resource-table platform-group-table-v86"><thead><tr><th>用户组 / 说明</th><th>绑定角色</th><th>成员</th><th>授权范围</th><th>操作</th></tr></thead><tbody id="platformGroupList"><tr><td colspan="5" class="empty-state">正在读取用户组…</td></tr></tbody></table></div></article></section>`;
    return base.replace(marker, tabs + marker) + panes;
  };

  function roleByID(id) { return roles.find(role => role.id === id); }
  function userByID(id) { return (window.kubemanagerPlatformUsers || []).find(user => String(user.id) === String(id)); }
  function moduleName(id) { return modules.find(item => item.id === id)?.name || id; }

  window.loadPlatformRoles = async function() {
    const box = document.querySelector('#platformRoleList');
    if (!box) return;
    box.innerHTML = '<div class="empty-state">正在读取角色…</div>';
    try {
      const [roleResult, moduleResult] = await Promise.all([api('/api/platform-roles'), api('/api/platform-role-modules')]);
      roles = roleResult.items || []; modules = moduleResult.items || [];
      window.kubemanagerPlatformRoles = roles;
      renderRoles();
    } catch (cause) { box.innerHTML = `<div class="empty-state">角色读取失败：${e(cause.message)}</div>`; }
  };

  function renderRoles() {
    const box = document.querySelector('#platformRoleList'); if (!box) return;
    const needle = query.trim().toLowerCase();
    document.querySelector('.platform-role-panel')?.classList.toggle('hidden', roleScope === 'template');
    const filtered = roles.filter(role => !needle || `${role.name} ${role.id} ${role.description}`.toLowerCase().includes(needle));
    const pageCount = Math.max(1,Math.ceil(filtered.length/rolePageSize)); rolePage=Math.min(rolePage,pageCount);
    const offset=(rolePage-1)*rolePageSize, pageItems=filtered.slice(offset,offset+rolePageSize);
    const rows=pageItems.map(role => `<details class="platform-role-card ${role.builtIn?'built-in':''}"><summary><div class="role-card-head"><div><b>${e(role.name)}</b><code>${e(role.id)}</code></div><div class="role-summary-meta"><span class="platform-role role-${e(role.baseRole)}">${e(baseNames[role.baseRole]||role.baseRole)}</span><span>${role.modules?.length||0} 个模块</span><span>${role.builtIn?'内置':'自定义'}</span><i>⌄</i></div></div></summary><div class="platform-role-card-body"><p>${e(role.description||'未填写说明')}</p><div class="role-module-list">${(role.modules||[]).map(id=>`<span>${e(moduleName(id))}</span>`).join('')}</div><div class="role-card-foot"><small>${role.builtIn?'内置角色 · 不可修改':'自定义角色'}</small>${role.builtIn?'':`<div class="row-actions"><button onclick="openPlatformRoleForm('${e(role.id)}')">编辑</button><button class="danger" onclick="deletePlatformRole('${e(role.id)}')">删除</button></div>`}</div></div></details>`).join('');
    box.innerHTML=`<div class="platform-role-list">${rows||'<div class="empty-state">没有匹配的角色</div>'}</div><div class="pagination role-pagination"><span>共 ${filtered.length} 条</span><label>每页 <select data-role-page-size><option value="10" ${rolePageSize===10?'selected':''}>10</option><option value="20" ${rolePageSize===20?'selected':''}>20</option><option value="50" ${rolePageSize===50?'selected':''}>50</option></select></label><button data-role-page="prev" ${rolePage<=1?'disabled':''}>上一页</button><b>${rolePage} / ${pageCount}</b><button data-role-page="next" ${rolePage>=pageCount?'disabled':''}>下一页</button></div>`;
    box.querySelector('[data-role-page-size]').onchange=event=>{rolePageSize=Number(event.currentTarget.value)||10;rolePage=1;renderRoles()};
    box.querySelectorAll('[data-role-page]').forEach(button=>button.onclick=()=>{rolePage+=button.dataset.rolePage==='next'?1:-1;renderRoles()});
  }

  window.platformRoleFilterV78 = () => ({scope: roleScope, query});

  function updateRoleSearch() {
    rolePage = 1;
    renderRoles();
    window.refreshRBACTemplateFilterV78?.();
  }

  window.openPlatformRoleForm = async function(id='') {
    if (!roles.length || !modules.length) await loadPlatformRoles();
    const role = id ? roleByID(id) : null;
    if (role?.builtIn) return toast('内置角色不可修改');
    const modal=document.createElement('div'); modal.className='manage-modal';
    const selected=new Set(role?.modules || ['overview','workloads','network','config','events']);
    modal.innerHTML=`<div class="manage-card platform-role-form"><div class="manage-head"><div><h2>${role?'编辑角色':'新建角色'}</h2><p>执行权限由基础角色约束，模块权限决定页面可见范围</p></div><button class="close">×</button></div><div class="form-grid"><label>角色名称<input id="roleName" value="${e(role?.name||'')}" placeholder="例如 应用运维"></label>${role?'':`<label>角色标识（可选）<input id="roleID" placeholder="例如 app-operator"></label>`}<label class="full">说明<input id="roleDescription" value="${e(role?.description||'')}" placeholder="角色适用范围"></label><label>基础执行权限<select id="roleBase"><option value="viewer" ${role?.baseRole==='viewer'?'selected':''}>只读</option><option value="editor" ${role?.baseRole==='editor'?'selected':''}>可写</option><option value="admin" ${role?.baseRole==='admin'?'selected':''}>平台管理员</option></select><small>后端仍按该级别执行安全检查。</small></label></div><section class="section-box"><h4>可见功能模块</h4><div class="role-module-checks">${modules.map(item=>`<label><input type="checkbox" value="${e(item.id)}" ${selected.has(item.id)?'checked':''}>${e(item.name)}</label>`).join('')}</div></section><div id="roleFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn primary-action" id="savePlatformRole">保存角色</button></div></div>`;
    document.body.append(modal); const close=()=>modal.remove(); modal.querySelectorAll('.close').forEach(button=>button.onclick=close); modal.onclick=event=>{if(event.target===modal)close()};
    modal.querySelector('#savePlatformRole').onclick=async event=>{const error=modal.querySelector('#roleFormError'),payload={name:modal.querySelector('#roleName').value.trim(),description:modal.querySelector('#roleDescription').value.trim(),baseRole:modal.querySelector('#roleBase').value,modules:[...modal.querySelectorAll('.role-module-checks input:checked')].map(input=>input.value)};if(!role)payload.id=modal.querySelector('#roleID').value.trim();if(!payload.name||!payload.modules.length){error.textContent='请填写角色名称并至少选择一个模块';error.classList.remove('hidden');return}event.currentTarget.disabled=true;try{await api(role?`/api/platform-roles?id=${encodeURIComponent(role.id)}`:'/api/platform-roles',{method:role?'PUT':'POST',body:JSON.stringify(payload)});close();await loadPlatformRoles();await window.loadPlatformUsers?.();toast(role?'角色已更新':'角色已创建')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');event.currentTarget.disabled=false}};
  };

  window.deletePlatformRole = function(id) { const role=roleByID(id);if(!role||role.builtIn)return;const modal=document.createElement('div');modal.className='manage-modal';modal.innerHTML=`<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>删除角色</h2><p>${e(role.name)}</p></div><button class="close">×</button></div><p>仅未绑定用户和用户组的自定义角色可以删除。</p><div id="deleteRoleError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn danger" id="confirmDeleteRole">确认删除</button></div></div>`;document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#confirmDeleteRole').onclick=async event=>{event.currentTarget.disabled=true;try{await api(`/api/platform-roles?id=${encodeURIComponent(id)}`,{method:'DELETE'});close();await loadPlatformRoles();toast('角色已删除')}catch(cause){const error=modal.querySelector('#deleteRoleError');error.textContent=cause.message;error.classList.remove('hidden');event.currentTarget.disabled=false}}; };

  window.loadPlatformGroups = async function() { const box=document.querySelector('#platformGroupList');if(!box)return;box.innerHTML='<tr><td colspan="5" class="empty-state">正在读取用户组…</td></tr>';try{const jobs=[api('/api/platform-groups'),roles.length?Promise.resolve({items:roles}):api('/api/platform-roles'),window.kubemanagerPlatformUsers?.length?Promise.resolve({items:window.kubemanagerPlatformUsers}):api('/api/platform-users')];const [groupResult,roleResult,userResult]=await Promise.all(jobs);groups=groupResult.items||[];roles=roleResult.items||roles;window.kubemanagerPlatformRoles=roles;window.kubemanagerPlatformUsers=userResult.items||window.kubemanagerPlatformUsers||[];renderGroups()}catch(cause){box.innerHTML=`<tr><td colspan="5" class="empty-state">用户组读取失败：${e(cause.message)}</td></tr>`}};

  function renderGroups(){const box=document.querySelector('#platformGroupList');if(!box)return;document.querySelector('#platformGroupCount').textContent=groups.length;const permText=g=>{const nPerm=g.permissions?.length||0,nRbac=g.rbacBindings?.length||0;if(!nPerm&&!nRbac)return '—';return nPerm+' 项命名空间'+(nRbac?' · '+nRbac+' 项 RBAC':'')};box.innerHTML=groups.map(group=>`<tr data-group-id="${e(group.id)}"><td><div class="resource-name"><b>${e(group.name)}</b><span>${e(group.description||'未填写说明')}</span></div></td><td>${e(group.roleName||group.roleId)} · ${e(baseNames[group.baseRole]||group.baseRole)}</td><td><div class="group-cell-v86"><b>${group.userIds?.length||0} 人</b><small>${(group.userIds||[]).map(id=>e(userByID(id)?.username||id)).join('、')||'尚无成员'}</small></div></td><td class="group-perm-cell">${e(permText(group))}</td><td><div class="row-actions"><button onclick="openPlatformGroupForm('${e(group.id)}')">编辑</button><button class="danger" onclick="deletePlatformGroup('${e(group.id)}')">删除</button></div></td></tr>`).join('')||'<tr><td colspan="5" class="empty-state">尚未创建用户组</td></tr>'}

  window.openPlatformGroupForm=async function(id=''){if(!roles.length||!window.kubemanagerPlatformUsers?.length)await loadPlatformGroups();const group=groups.find(item=>item.id===id),members=new Set(group?.userIds||[]),users=window.kubemanagerPlatformUsers||[];const modal=document.createElement('div');modal.className='manage-modal';modal.innerHTML=`<div class="manage-card platform-group-form"><div class="manage-head"><div><h2>${group?'编辑用户组':'新建用户组'}</h2><p>成员继承用户组绑定角色，可同时属于多个组</p></div><button class="close">×</button></div><div class="form-grid"><label>名称<input id="groupName" value="${e(group?.name||'')}"></label><label>绑定角色<select id="groupRole">${roles.map(role=>`<option value="${e(role.id)}" ${role.id===(group?.roleId||'viewer')?'selected':''}>${e(role.name)} · ${e(baseNames[role.baseRole])}</option>`).join('')}</select></label><label class="full">说明<input id="groupDescription" value="${e(group?.description||'')}"></label></div><section class="section-box"><h4>组成员（可多选）</h4><div class="group-user-checks">${users.map(user=>`<label><input type="checkbox" value="${e(user.id)}" ${members.has(user.id)?'checked':''}><span><b>${e(user.username)}</b><small>${e(user.displayName||'')}</small></span></label>`).join('')||'<div class="empty-state">没有可选用户</div>'}</div></section><div id="groupFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn primary-action" id="savePlatformGroup">保存用户组</button></div></div>`;document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#savePlatformGroup').onclick=async event=>{const payload={name:modal.querySelector('#groupName').value.trim(),description:modal.querySelector('#groupDescription').value.trim(),roleId:modal.querySelector('#groupRole').value,userIds:[...modal.querySelectorAll('.group-user-checks input:checked')].map(input=>input.value)},error=modal.querySelector('#groupFormError');if(!payload.name){error.textContent='请填写用户组名称';error.classList.remove('hidden');return}event.currentTarget.disabled=true;try{await api(group?`/api/platform-groups?id=${encodeURIComponent(group.id)}`:'/api/platform-groups',{method:group?'PUT':'POST',body:JSON.stringify(payload)});close();await loadPlatformGroups();await window.loadPlatformUsers?.();toast(group?'用户组已更新':'用户组已创建')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');event.currentTarget.disabled=false}}};

  window.deletePlatformGroup=function(id){const group=groups.find(item=>item.id===id);if(!group)return;const modal=document.createElement('div');modal.className='manage-modal';modal.innerHTML=`<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>删除用户组</h2><p>${e(group.name)}</p></div><button class="close">×</button></div><p>删除后成员立即停止继承该组角色，不会删除用户。</p><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn danger" id="confirmDeleteGroup">确认删除</button></div></div>`;document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#confirmDeleteGroup').onclick=async()=>{try{await api(`/api/platform-groups?id=${encodeURIComponent(id)}`,{method:'DELETE'});close();await loadPlatformGroups();await window.loadPlatformUsers?.();toast('用户组已删除')}catch(cause){toast(cause.message)}}};

  const moduleNavigation = [
    ['#nav > button[data-view="overview"], #nav > button[data-view="clusters"], #nav > button[data-view="namespaces"]', 'overview', 'overview'],
    ['.app-nav-group', 'workloads', 'applications'],
    ['.service-nav-group', 'network', 'services'],
    ['.helm-nav-group', 'helm', 'helm'],
    ['.config-nav-group', 'config', 'configs'],
    ['.rbac-nav-group', 'rbac', 'rbac'],
    ['.resource-nav-group', 'crd', 'resources'],
    ['.storage-nav-group', 'storage', 'storage'],
    ['#nav > button[data-view="events"]', 'events', 'events'],
    ['.admin-nav-group', 'platform', 'admin']
  ];

  function effectiveModules(user) {
    if (Array.isArray(user?.platformModules)) return new Set(user.platformModules);
    const defaults = moduleNavigation.map(([, module]) => module);
    return new Set(user?.role === 'admin' ? defaults : defaults.filter(module => module !== 'platform'));
  }

  function applyModuleVisibility() {
    const user = window.kubemanagerCurrentUser;
    const trackedNodes = moduleNavigation.flatMap(([selector]) => [...document.querySelectorAll(selector)]);
    // A previous restricted session must never leak its hidden state into the
    // login screen or the next user session.
    trackedNodes.forEach(node => node.classList.remove('role-module-hidden'));
    if (!user) return;

    const allowed = effectiveModules(user);
    // Platform-management APIs require the administrator base role even when a
    // custom role was accidentally configured with the platform module.
    if (user.role !== 'admin') allowed.delete('platform');
    moduleNavigation.forEach(([selector, moduleName]) => {
      document.querySelectorAll(selector).forEach(node => node.classList.toggle('role-module-hidden', !allowed.has(moduleName)));
    });

    const currentModule = ({
      overview: 'overview', clusters: 'overview', namespaces: 'overview',
      applications: 'workloads', services: 'network', helm: 'helm',
      configs: 'config', rbac: 'rbac', resources: 'crd', storage: 'storage',
      events: 'events', admin: 'platform'
    })[window.view || (typeof view !== 'undefined' ? view : '')];
    if (!currentModule || allowed.has(currentModule)) return;

    const fallback = moduleNavigation.find(([, moduleName]) => allowed.has(moduleName))?.[2];
    if (!fallback || typeof module !== 'function') return;
    localStorage.setItem('kubemanager.view', fallback);
    module(fallback);
  }
  new MutationObserver(applyModuleVisibility).observe(document.querySelector('.head-actions')||document.body,{childList:true,subtree:true});
  document.addEventListener('input',event=>{if(event.target.id==='platformRoleSearch'){query=event.target.value;updateRoleSearch()}});
  document.addEventListener('change',event=>{if(event.target.id==='platformRoleScope'){roleScope=event.target.value;updateRoleSearch()}});
  document.addEventListener('click',event=>{if(event.target.id==='platformRoleCreate')openPlatformRoleForm();if(event.target.id==='platformRoleRefresh'){loadPlatformRoles();window.loadRBACTemplates?.()}if(event.target.id==='platformGroupCreate')openPlatformGroupForm();if(event.target.id==='platformGroupRefresh')loadPlatformGroups()});
  applyModuleVisibility();
})();
