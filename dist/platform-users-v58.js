(() => {
  const validAdminTabs = new Set(['status', 'users', 'roles', 'groups', 'clusters-admin', 'security', 'identity', 'branding', 'audit', 'forwards', 'shell']);
  const roleLabels = {admin:'平台管理员', editor:'平台编辑者', viewer:'只读用户'};
  const statusLabels = {active:'已启用', disabled:'已停用', expired:'已过期'};
  const sourceLabels = {local:'本地用户', ldap:'LDAP 用户', oidc:'OIDC 用户', oauth2:'OAuth2 用户', cas:'CAS 用户', keycloak:'Keycloak 用户', sso:'SSO 用户'};
  let users = [];
  let userQuery = '';
  let userRole = 'all';
  let userStatus = 'all';
  let platformRoles = [
    {id:'admin',name:'平台管理员',baseRole:'admin',builtIn:true},
    {id:'editor',name:'平台编辑者',baseRole:'editor',builtIn:true},
    {id:'viewer',name:'只读用户',baseRole:'viewer',builtIn:true}
  ];

  function roleName(user) { return user?.roleName || platformRoles.find(role => role.id === (user?.roleId || user?.role))?.name || roleLabels[user?.role] || user?.role || '用户'; }
  function roleOptions(selected='viewer') { return platformRoles.map(role => `<option value="${e(role.id)}" data-base-role="${e(role.baseRole)}" ${role.id===selected?'selected':''}>${e(role.name)}${role.builtIn?' · 内置':''}</option>`).join(''); }

  const adminViewV58 = adminView;
  adminView = function() {
    const base = adminViewV58().replace(
      '<button class="on" data-admin-tab="status">平台状态</button>',
      '<button class="on" data-admin-tab="status">平台状态</button><button data-admin-tab="users">用户管理</button>'
    );
    return base + `<section data-admin-pane="users" class="hidden"><div id="platformUserSummary" class="resource-summary"><div class="summary-card"><span>平台用户</span><b>读取中</b></div></div><div class="module-filterbar platform-user-filter"><label class="resource-search"><span>检索</span><input id="platformUserSearch" placeholder="用户名、显示名称或邮箱"></label><label class="resource-filter"><span>角色</span><select id="platformUserRole"><option value="all">全部角色</option><option value="admin">平台管理员</option><option value="editor">平台编辑者</option><option value="viewer">只读用户</option></select></label><label class="resource-filter"><span>状态</span><select id="platformUserStatus"><option value="all">全部状态</option><option value="active">已启用</option><option value="disabled">已停用</option><option value="expired">已过期</option></select></label><button class="action-btn primary-action" id="platformUserCreate" type="button">＋ 新增用户</button></div><article class="panel"><div class="panel-head"><div><h2>平台用户</h2><p>账号来源、平台角色、有效期与二次认证</p></div><button class="action-btn" id="platformUserRefresh" type="button">刷新</button></div><div class="table-wrap"><table class="resource-table platform-user-table"><thead><tr><th>用户 / 来源</th><th>显示名称 / 邮箱</th><th>平台角色</th><th>状态</th><th>登录安全</th><th>有效期</th><th>最近登录</th><th>操作</th></tr></thead><tbody id="platformUserRows"><tr><td colspan="8" class="empty-state">正在读取用户…</td></tr></tbody></table></div></article></section>`;
  };

  function selectedAdminTab() {
    const saved = localStorage.getItem('kubemanager.adminTab');
    return validAdminTabs.has(saved) ? saved : 'status';
  }

  window.activateAdminPane = function(tab = selectedAdminTab()) {
    if (!validAdminTabs.has(tab)) tab = 'status';
    if (tab === 'users' && window.kubemanagerCurrentUser?.role !== 'admin') tab = 'status';
    localStorage.setItem('kubemanager.adminTab', tab);
    document.querySelectorAll('[data-admin-tab]').forEach(button => button.classList.toggle('on', button.dataset.adminTab === tab));
    document.querySelectorAll('[data-admin-pane]').forEach(pane => pane.classList.toggle('hidden', pane.dataset.adminPane !== tab));
    document.querySelectorAll('.admin-nav-group [data-admin]').forEach(button => button.classList.toggle('active', button.dataset.admin === tab));
    if (tab === 'users') loadPlatformUsers();
    if (tab === 'roles') window.loadPlatformRoles?.();
    if (tab === 'groups') window.loadPlatformGroups?.();
    if (tab === 'forwards') window.loadForwardSessions?.();
    if (tab === 'shell') window.prepareClusterShellPane?.();
  };

  const moduleV58 = module;
  module = function(nextView) {
    moduleV58(nextView);
    if (nextView !== 'admin') return;
    requestAnimationFrame(() => {
      activateAdminPane();
      ensureDatabaseStatusCard();
    });
  };

  const loadAdminV58 = loadAdmin;
  loadAdmin = async function() {
    await loadAdminV58();
    const jobs = [loadPlatformDatabaseStatus()];
    if (window.kubemanagerCurrentUser?.role === 'admin') jobs.push(loadPlatformUsers());
    await Promise.allSettled(jobs);
    activateAdminPane();
  };

  function ensureDatabaseStatusCard() {
    const grid = document.querySelector('[data-admin-pane="status"] .admin-grid');
    if (!grid || document.querySelector('#platformDatabaseDetails')) return;
    const card = document.createElement('article');
    card.className = 'panel platform-database-card';
    card.innerHTML = `<div class="panel-head"><div><h2>平台数据存储</h2><p>平台用户与登录会话的持久层</p></div></div><div id="platformDatabaseDetails" class="detail-lines"><div><span>连接状态</span><b>读取中…</b></div></div>`;
    grid.append(card);
  }

  async function loadPlatformDatabaseStatus() {
    ensureDatabaseStatusCard();
    const box = document.querySelector('#platformDatabaseDetails');
    if (!box) return;
    try {
      const system = await api('/api/system');
      const driver = system.databaseDriver || system.database?.driver || '未配置';
      const state = system.databaseStatus || system.database?.status || 'unknown';
      const accessType = system.database?.accessType || 'readwrite';
      const tlsMode = system.database?.tlsMode || 'auto';
      const connected = state === 'connected' || state === 'ready' || state === 'ok';
      box.innerHTML = `<div><span>存储驱动</span><b>${e(driver)}</b></div><div><span>连接状态</span><b class="database-state ${connected?'connected':'unavailable'}">${connected?'已连接':e(state==='unknown'?'状态未知':state)}</b></div><div><span>访问模式</span><b>${e(accessType)}</b></div><div><span>TLS 模式</span><b>${e(tlsMode)}</b></div><div><span>配置来源</span><b>DATABASE_DRIVER / DATABASE_DSN</b></div>`;
    } catch (cause) {
      box.innerHTML = `<div><span>连接状态</span><b class="database-state unavailable">读取失败</b></div><div><span>原因</span><b>${e(cause.message)}</b></div>`;
    }
  }

  window.loadPlatformUsers = async function() {
    const body = document.querySelector('#platformUserRows');
    if (!body) return;
    body.innerHTML = '<tr><td colspan="8" class="empty-state">正在读取用户…</td></tr>';
    try {
      const [result, roleResult] = await Promise.all([api('/api/platform-users'), api('/api/platform-roles')]);
      platformRoles = roleResult.items || platformRoles;
      window.kubemanagerPlatformRoles = platformRoles;
      users = Array.isArray(result) ? result : result.items || [];
      window.kubemanagerPlatformUsers = users;
      const roleFilter = document.querySelector('#platformUserRole');
      if (roleFilter) roleFilter.innerHTML = '<option value="all">全部角色</option>' + platformRoles.map(role => `<option value="${e(role.id)}">${e(role.name)}</option>`).join('');
      renderPlatformUsers();
    } catch (cause) {
      body.innerHTML = `<tr><td colspan="8" class="empty-state">用户读取失败：${e(cause.message)}</td></tr>`;
      updateUserSummary([]);
    }
  };

  function effectiveStatus(user) {
    if (user.status === 'disabled') return 'disabled';
    if (user.status === 'expired') return 'expired';
    if (user.expiresAt && new Date(user.expiresAt).getTime() <= Date.now()) return 'expired';
    return 'active';
  }

  function updateUserSummary(items) {
    const summary = document.querySelector('#platformUserSummary');
    if (!summary) return;
    const active = items.filter(user => effectiveStatus(user) === 'active').length;
    const admins = items.filter(user => user.role === 'admin').length;
    const temporary = items.filter(user => Boolean(user.expiresAt)).length;
    const disabled = items.filter(user => effectiveStatus(user) !== 'active').length;
    summary.innerHTML = [['全部用户',items.length],['已启用',active],['平台管理员',admins],['临时 / 停用',`${temporary} / ${disabled}`]].map(([label,value]) => `<div class="summary-card"><span>${e(label)}</span><b>${e(value)}</b></div>`).join('');
  }

  function renderPlatformUsers() {
    const body = document.querySelector('#platformUserRows');
    if (!body) return;
    const query = userQuery.trim().toLowerCase();
    const filtered = users.filter(user => {
      const state = effectiveStatus(user);
      return (userRole === 'all' || (user.roleId||user.role) === userRole) && (userStatus === 'all' || state === userStatus) && (!query || `${user.username} ${user.displayName} ${user.email||''} ${roleName(user)} ${sourceLabels[user.source]||user.source||'local'}`.toLowerCase().includes(query));
    });
    updateUserSummary(users);
    body.innerHTML = filtered.map(user => {
      const state = effectiveStatus(user);
      const expiry = user.expiresAt ? new Date(user.expiresAt).toLocaleString() : '长期有效';
      const lastLogin = user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : '从未登录';
      const protectedUser = user.protected || user.bootstrap;
      const currentUser = String(window.kubemanagerCurrentUser?.id||'') === String(user.id||'');
      const locked = user.lockedUntil && new Date(user.lockedUntil).getTime() > Date.now();
      const security = `<div class="platform-security-flags"><span class="${user.totpEnabled?'ok':''}">${user.totpEnabled?'2FA 已启用':'2FA 未启用'}</span>${user.mustChangePassword?'<span class="warn">首次登录改密</span>':''}${locked?`<span class="danger">锁定至 ${e(new Date(user.lockedUntil).toLocaleTimeString())}</span>`:''}</div>`;
      const scopeAction = user.role === 'admin'
        ? '<span class="platform-user-protected" title="平台管理员拥有全部集群与命名空间权限">全局权限</span>'
        : `<button type="button" onclick="openUserPermissionForm('${e(user.id||user.username)}','${e(user.username)}','${e(user.role)}')">授权范围</button>`;
      const actions = protectedUser
        ? '<div class="row-actions"><span class="platform-user-protected">引导管理员</span><span class="platform-user-protected" title="引导管理员始终拥有全局权限">全局权限</span></div>'
        : currentUser
          ? `<div class="row-actions"><button type="button" onclick="editPlatformUser('${e(user.id||user.username)}')">编辑资料</button>${scopeAction}<span class="platform-user-protected">当前用户</span></div>`
          : `<div class="row-actions"><button type="button" onclick="editPlatformUser('${e(user.id||user.username)}')">编辑</button>${scopeAction}<button type="button" onclick="resetPlatformUserPassword('${e(user.id||user.username)}')">重置密码</button>${locked?`<button type="button" onclick="unlockPlatformUser('${e(user.id||user.username)}')">解锁</button>`:''}<button type="button" onclick="resetPlatformUserTOTP('${e(user.id||user.username)}')">重置 2FA</button><button type="button" onclick="togglePlatformUser('${e(user.id||user.username)}')">${state==='disabled'?'启用':'停用'}</button><button class="danger" type="button" onclick="deletePlatformUser('${e(user.id||user.username)}')">删除</button></div>`;
      const groupNames=(user.groups||[]).map(group=>group.name).join('、');
      const source = user.source || 'local';
      return `<tr><td class="resource-name"><b>${e(user.username)}</b><span><i class="user-source source-${e(source)}">${e(sourceLabels[source]||source)}</i>${protectedUser?' · 引导账号':''}${groupNames?` · 组：${e(groupNames)}`:''}</span></td><td><b>${e(user.displayName||'—')}</b><small>${e(user.email||'未填写邮箱')}</small></td><td><span class="platform-role role-${e(user.role)}">${e(roleName(user))}</span><small>执行权限：${e(roleLabels[user.role]||user.role)}</small></td><td><span class="platform-user-status ${e(state)}"><i></i>${e(statusLabels[state]||state)}</span></td><td>${security}</td><td>${e(expiry)}</td><td>${e(lastLogin)}</td><td>${actions}</td></tr>`;
    }).join('') || '<tr><td colspan="8" class="empty-state">没有匹配的用户</td></tr>';
  }

  function userByID(id) {
    return users.find(user => String(user.id||user.username) === String(id));
  }

  window.openPlatformUserForm = function(user = null) {
    const editing = Boolean(user);
    const editingSelf = editing && String(window.kubemanagerCurrentUser?.id||'') === String(user?.id||'');
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    const expiry = user?.expiresAt ? localDateTimeValue(user.expiresAt) : '';
    const minimumPasswordLength = window.kubemanagerMinimumPasswordLength || 12;
    const passwordFields = editing ? '' : `<label class="full">初始密码<div class="platform-password-field"><input id="platformPassword" type="password" autocomplete="new-password" placeholder="至少 ${minimumPasswordLength} 位"><button type="button" id="platformPasswordToggle">显示</button></div></label><label class="full inline-check"><input id="platformMustChangePassword" type="checkbox" checked> 首次登录必须修改初始密码</label>`;
    modal.innerHTML = `<div class="manage-card platform-user-form"><div class="manage-head"><div><h2>${editing?'编辑用户':'新增平台用户'}</h2><p>${editing?e(user.username):'创建可登录 kubemanager 的本地账号'}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="form-grid"><label>用户名<input id="platformUsername" value="${e(user?.username||'')}" ${editing?'disabled':''} autocomplete="off" placeholder="例如 ops-user"></label><label>显示名称<input id="platformDisplayName" value="${e(user?.displayName||'')}" placeholder="例如 运维值班"></label><label class="full">邮箱（可选）<input id="platformEmail" type="email" value="${e(user?.email||'')}" autocomplete="off" placeholder="ops@example.com"></label><label>平台角色<select id="platformRole" ${editingSelf?'disabled title="当前登录用户不能修改自己的角色"':''}>${roleOptions(user?.roleId||user?.role||'viewer')}</select><small>自定义角色仍映射到安全的基础执行权限。</small></label><label>状态<select id="platformStatus" ${editingSelf?'disabled title="当前登录用户不能停用自己"':''}><option value="active" ${user?.status!=='disabled'?'selected':''}>已启用</option><option value="disabled" ${user?.status==='disabled'?'selected':''}>已停用</option></select></label>${passwordFields}<label class="full">账号有效期（可选）<input id="platformExpiresAt" type="datetime-local" value="${e(expiry)}"><small>留空表示长期有效；到期后登录会被拒绝。</small></label></div><div id="platformUserFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="platformUserSave" type="button">${editing?'保存更新':'创建用户'}</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    if (!editing) modal.querySelector('#platformPasswordToggle').onclick = event => {
      const input = modal.querySelector('#platformPassword'), reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      event.currentTarget.textContent = reveal ? '隐藏' : '显示';
    };
    modal.querySelector('#platformUserSave').onclick = async () => {
      const error = modal.querySelector('#platformUserFormError');
      const button = modal.querySelector('#platformUserSave');
      const password = modal.querySelector('#platformPassword')?.value || '';
      const expiresAtRaw = modal.querySelector('#platformExpiresAt').value;
      const payload = {
        username: modal.querySelector('#platformUsername').value.trim(),
        displayName: modal.querySelector('#platformDisplayName').value.trim(),
        email: modal.querySelector('#platformEmail').value.trim(),
        roleId: modal.querySelector('#platformRole').value,
        role: modal.querySelector('#platformRole').selectedOptions[0]?.dataset.baseRole || 'viewer',
        status: modal.querySelector('#platformStatus').value,
        expiresAt: expiresAtRaw ? new Date(expiresAtRaw).toISOString() : '',
        mustChangePassword: editing ? Boolean(user?.mustChangePassword) : modal.querySelector('#platformMustChangePassword').checked
      };
      if (password) payload.password = password;
      if (!payload.username || !payload.displayName || (!editing && [...password].length < minimumPasswordLength) || (password && [...password].length < minimumPasswordLength)) {
        error.textContent = !payload.username || !payload.displayName ? '请填写用户名和显示名称' : `密码至少需要 ${minimumPasswordLength} 位`;
        error.classList.remove('hidden');
        return;
      }
      button.disabled = true;
      button.textContent = editing ? '保存中…' : '创建中…';
      error.classList.add('hidden');
      try {
        const id = user?.id || user?.username;
        await api(editing?`/api/platform-users?id=${encodeURIComponent(id)}`:'/api/platform-users', {method:editing?'PUT':'POST', body:JSON.stringify(payload)});
        close();
        await loadPlatformUsers();
        toast(editing?'用户已更新':'用户已创建');
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = editing ? '保存更新' : '创建用户';
      }
    };
  };

  window.editPlatformUser = id => {
    const user = userByID(id);
    if (user) openPlatformUserForm(user);
  };

  window.togglePlatformUser = async id => {
    const user = userByID(id);
    if (!user) return;
    const payload = {username:user.username, displayName:user.displayName, email:user.email||'', role:user.role, roleId:user.roleId||user.role, status:user.status==='disabled'?'active':'disabled', expiresAt:user.expiresAt||''};
    try {
      await api(`/api/platform-users?id=${encodeURIComponent(id)}`, {method:'PUT', body:JSON.stringify(payload)});
      await loadPlatformUsers();
      toast(payload.status==='active'?'用户已启用':'用户已停用');
    } catch (cause) { toast(cause.message); }
  };

  window.openPlatformSecuritySettings = async function() {
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card platform-security-settings"><div class="manage-head"><div><h2>登录与会话安全</h2><p>策略保存到平台数据库并适用于全部本地账号</p></div><button class="close" type="button">×</button></div><div class="form-grid"><label>最小密码长度<input id="securityMinPassword" type="number" min="8" max="72" value="12"><small>新建、重置与修改密码时生效</small></label><label>会话有效期（小时）<input id="securitySessionHours" type="number" min="1" max="720" value="12"><small>新登录会话使用此时长</small></label><label>单用户最大会话数<input id="securityMaxSessions" type="number" min="1" max="50" value="5"><small>超出后撤销最旧会话</small></label><label>连续失败次数<input id="securityMaxFailures" type="number" min="3" max="20" value="5"><small>达到后临时锁定账号</small></label><label>锁定时间（分钟）<input id="securityLockoutMinutes" type="number" min="1" max="1440" value="15"><small>到期后自动解锁</small></label></div><div class="immutable-note">密码与动态验证码错误都会计入失败次数；管理员可在用户列表提前解锁。</div><div id="platformSecurityError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="savePlatformSecurity" type="button">保存策略</button></div></div>`;
    document.body.append(modal);
    const close=()=>modal.remove(); modal.querySelectorAll('.close').forEach(button=>button.onclick=close); modal.onclick=event=>{if(event.target===modal)close()};
    try {
      const settings=await api('/api/platform-security');
      modal.querySelector('#securityMinPassword').value=settings.minPasswordLength||12;
      modal.querySelector('#securitySessionHours').value=settings.sessionHours||12;
      modal.querySelector('#securityMaxSessions').value=settings.maxSessionsPerUser||5;
      modal.querySelector('#securityMaxFailures').value=settings.maxLoginFailures||5;
      modal.querySelector('#securityLockoutMinutes').value=settings.lockoutMinutes||15;
      window.kubemanagerMinimumPasswordLength=settings.minPasswordLength||12;
    } catch(cause) { const error=modal.querySelector('#platformSecurityError'); error.textContent=cause.message; error.classList.remove('hidden'); }
    modal.querySelector('#savePlatformSecurity').onclick=async()=>{
      const button=modal.querySelector('#savePlatformSecurity'),error=modal.querySelector('#platformSecurityError');
      const payload={minPasswordLength:+modal.querySelector('#securityMinPassword').value,sessionHours:+modal.querySelector('#securitySessionHours').value,maxSessionsPerUser:+modal.querySelector('#securityMaxSessions').value,maxLoginFailures:+modal.querySelector('#securityMaxFailures').value,lockoutMinutes:+modal.querySelector('#securityLockoutMinutes').value};
      button.disabled=true; error.classList.add('hidden');
      try{await api('/api/platform-security',{method:'PUT',body:JSON.stringify(payload)});close();toast('登录安全策略已保存')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false}
    };
  };

  window.resetPlatformUserPassword = function(id) {
    const user=userByID(id); if(!user)return;
    const minimumPasswordLength=window.kubemanagerMinimumPasswordLength||12;
    const modal=document.createElement('div'); modal.className='manage-modal';
    modal.innerHTML=`<div class="manage-card platform-password-reset"><div class="manage-head"><div><h2>重置用户密码</h2><p>${e(user.username)} · 现有会话将全部失效</p></div><button class="close" type="button">×</button></div><label>临时密码<div class="platform-password-field"><input id="resetUserPassword" type="password" autocomplete="new-password" placeholder="至少 ${minimumPasswordLength} 位"><button id="resetUserPasswordToggle" type="button">显示</button></div></label><label class="inline-check"><input id="resetMustChange" type="checkbox" checked> 首次使用临时密码登录后必须修改</label><div id="resetUserPasswordError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="resetUserPasswordSubmit" type="button">确认重置</button></div></div>`;
    document.body.append(modal); const close=()=>modal.remove(); modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};
    modal.querySelector('#resetUserPasswordToggle').onclick=event=>{const input=modal.querySelector('#resetUserPassword'),show=input.type==='password';input.type=show?'text':'password';event.currentTarget.textContent=show?'隐藏':'显示'};
    modal.querySelector('#resetUserPasswordSubmit').onclick=async()=>{const password=modal.querySelector('#resetUserPassword').value,error=modal.querySelector('#resetUserPasswordError'),button=modal.querySelector('#resetUserPasswordSubmit');if([...password].length<minimumPasswordLength){error.textContent=`临时密码至少需要 ${minimumPasswordLength} 位`;error.classList.remove('hidden');return}button.disabled=true;try{await api(`/api/platform-users/reset-password?id=${encodeURIComponent(id)}`,{method:'POST',body:JSON.stringify({password,mustChangePassword:modal.querySelector('#resetMustChange').checked})});close();await loadPlatformUsers();toast('密码已重置，原会话已撤销')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false}};
  };

  function platformUserSecurityConfirm(id,title,message,path,success) {
    const user=userByID(id);if(!user)return;const modal=document.createElement('div');modal.className='manage-modal';
    modal.innerHTML=`<div class="manage-card platform-user-delete"><div class="manage-head"><div><h2>${e(title)}</h2><p>${e(user.username)}</p></div><button class="close" type="button">×</button></div><div class="platform-user-delete-warning"><b>${e(message)}</b><span>操作后该用户的现有会话会失效。</span></div><div id="securityActionError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="securityActionSubmit" type="button">确认操作</button></div></div>`;
    document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#securityActionSubmit').onclick=async()=>{const button=modal.querySelector('#securityActionSubmit'),error=modal.querySelector('#securityActionError');button.disabled=true;try{await api(`${path}?id=${encodeURIComponent(id)}`,{method:'POST',body:'{}'});close();await loadPlatformUsers();toast(success)}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false}};
  }

  window.unlockPlatformUser=id=>platformUserSecurityConfirm(id,'解锁平台用户','清除失败次数并立即解除登录锁定','/api/platform-users/unlock','用户已解锁');
  window.resetPlatformUserTOTP=id=>platformUserSecurityConfirm(id,'重置二次认证','删除该用户现有的 Google Authenticator 绑定','/api/platform-users/reset-totp','二次认证已重置');

  window.deletePlatformUser = id => {
    const user = userByID(id);
    if (!user) return;
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card platform-user-delete"><div class="manage-head"><div><h2>删除平台用户</h2><p>${e(user.displayName||user.username)}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="platform-user-delete-warning"><b>此操作会撤销该用户的全部登录会话</b><span>输入用户名确认删除，操作不可撤销。</span></div><label>输入 <code>${e(user.username)}</code><input id="platformUserDeleteName" autocomplete="off" spellcheck="false" placeholder="${e(user.username)}"></label><div id="platformUserDeleteError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="platformUserDeleteSubmit" type="button" disabled>确认删除</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove(), input = modal.querySelector('#platformUserDeleteName'), submit = modal.querySelector('#platformUserDeleteSubmit');
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    input.oninput = () => submit.disabled = input.value !== user.username;
    submit.onclick = async () => {
      submit.disabled = true; submit.textContent = '删除中…';
      try {
        await api(`/api/platform-users?id=${encodeURIComponent(id)}`, {method:'DELETE'});
        close(); await loadPlatformUsers(); toast('用户已删除');
      } catch (cause) {
        const error = modal.querySelector('#platformUserDeleteError');
        error.textContent = cause.message; error.classList.remove('hidden');
        submit.disabled = false; submit.textContent = '确认删除';
      }
    };
    setTimeout(() => input.focus(), 0);
  };

  function localDateTimeValue(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const local = new Date(date.getTime() - date.getTimezoneOffset()*60000);
    return local.toISOString().slice(0,16);
  }

  function authOverlay() {
    let overlay = document.querySelector('.platform-login-overlay');
    if (overlay) return overlay;
    overlay = document.createElement('div');
    overlay.className = 'platform-login-overlay hidden';
    overlay.innerHTML = `<div class="platform-login-card"><div class="platform-login-brand"><div class="brand-mark"><i></i><i></i><i></i></div><b>kubemanager</b></div><div class="platform-login-copy"><h1 data-platform-login-title>登录</h1></div><form id="platformLoginForm"><label>用户名<input id="platformLoginUsername" autocomplete="username" autofocus></label><label>密码<div class="platform-password-field platform-login-password"><input id="platformLoginPassword" type="password" autocomplete="current-password"><button id="platformLoginPasswordToggle" class="password-eye" type="button" aria-label="显示密码" title="显示密码"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.7"/></svg></button></div></label><label id="platformLoginTOTPField" class="hidden">Google Authenticator 验证码<input id="platformLoginTOTP" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="6 位动态验证码"></label><div id="platformLoginError" class="form-error hidden"></div><button class="action-btn primary-action platform-login-submit" type="submit">登录</button></form></div>`;
    document.body.append(overlay);
    overlay.querySelector('#platformLoginPasswordToggle').onclick = event => {
      const input = overlay.querySelector('#platformLoginPassword'), reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      event.currentTarget.setAttribute('aria-label', reveal ? '隐藏密码' : '显示密码');
      event.currentTarget.title = reveal ? '隐藏密码' : '显示密码';
      event.currentTarget.classList.toggle('revealed', reveal);
    };
    overlay.querySelector('#platformLoginForm').onsubmit = loginPlatform;
    return overlay;
  }

  // A 401 during the first paint is not an expired session: /api/auth/me has
  // not answered yet and no platform session ever existed. Suppress the
  // misleading "登录已失效" error until a real session has been established.
  let platformSessionEverEstablished = false;

  function showLogin(message = '') {
    const overlay = authOverlay(), error = overlay.querySelector('#platformLoginError');
    overlay.classList.remove('hidden');
    document.body.classList.add('platform-auth-locked');
    const url = new URL(location.href), result = url.searchParams.get('oidc');
    if(result) {url.searchParams.delete('oidc'); history.replaceState(history.state,'',url);}
    if(result==='failed') message='企业登录失败，请检查身份认证、用户组映射和集群授权';
    const local=overlay.querySelector('#platformLoginForm');
    overlay.querySelector('.oidc-login')?.remove();
    const box=document.createElement('div');
    box.className='oidc-login';
    box.style.cssText='display:grid;gap:10px;margin-top:12px';
    local.after(box);
    local.hidden=false;
    if(result==='totp'){
      local.style.display='none';
      box.innerHTML='<form method="post" action="/auth/oidc/totp"><label>动态验证码<input name="code" required autocomplete="one-time-code" inputmode="numeric" pattern="[0-9]{6}"></label><button class="action-btn primary-action" type="submit">验证并登录</button></form><a href="/">返回登录</a>';
      box.querySelector('input').focus();
      return;
    }
    local.style.removeProperty('display');
    fetch('/auth/oidc/providers',{cache:'no-store'}).then(res=>res.ok?res.json():[]).then(items=>{
      for(const item of items){
        const button=document.createElement('button');
        button.type='button';button.className='action-btn';button.textContent='企业登录 · '+item.name;
        button.onclick=()=>location.assign('/auth/oidc/start?id='+encodeURIComponent(item.id));
        box.append(button);
      }
      if(!items.length) box.remove();
    }).catch(()=>box.remove());
    error.textContent = message;
    error.classList.toggle('hidden', !message);
    setTimeout(() => overlay.querySelector('#platformLoginUsername')?.focus(), 0);
  }

  function hideLogin() {
    authOverlay().classList.add('hidden');
    document.body.classList.remove('platform-auth-locked');
  }

  function clearSensitivePlatformState() {
    summaryLoadController?.abort();
    loadGeneration += 1;
    data = {};
    users = [];
    window.adminAudit = [];
    window.kubemanagerCurrentUser = null;
    window.dispatchEvent(new Event('kubemanager:logout'));
    window.kubemanagerClearClusterCatalog?.();
    document.body.dataset.platformRole = '';
    document.querySelector('.platform-session')?.remove();
    document.querySelectorAll('.manage-modal').forEach(modal => modal.remove());
    document.querySelectorAll('.drawer.open').forEach(drawer => drawer.classList.remove('open'));
    document.querySelectorAll('#drawer textarea,#drawer input[type="password"]').forEach(field => field.value = '');
    const moduleView = document.querySelector('#moduleView');
    if (moduleView) moduleView.innerHTML = '';
    const rows = document.querySelector('#clusterRows');
    if (rows) rows.innerHTML = '';
    const alerts = document.querySelector('#alertList');
    if (alerts) alerts.innerHTML = '<div class="empty-state">登录后读取事件</div>';
    document.querySelectorAll('.metrics article').forEach(card => {
      const value = card.querySelector('strong'), note = card.querySelector('small');
      if (value) value.textContent = '—';
      if (note) note.textContent = '等待登录';
    });
    const status = document.querySelector('.status-strip');
    if (status) {
      const title = status.querySelector('b'), detail = status.querySelector('span');
      if (title) title.textContent = '等待平台登录';
      if (detail) detail.textContent = '资源数据已清空';
    }
  }

  function lockPlatformSession(message) {
    const username = window.kubemanagerCurrentUser?.username || '';
    // Once the session is torn down, further 401s (parallel requests, or a
    // deliberate logout) are no longer "expired sessions" and must not keep
    // re-showing the red banner.
    platformSessionEverEstablished = false;
    clearSensitivePlatformState();
    const overlay = authOverlay();
    if (username) overlay.querySelector('#platformLoginUsername').value = username;
    overlay.querySelector('#platformLoginPassword').value = '';
    overlay.querySelector('#platformLoginTOTP').value = '';
    overlay.querySelector('#platformLoginTOTPField').classList.add('hidden');
    showLogin(message);
  }

  async function loginPlatform(event) {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('.platform-login-submit'), error = form.querySelector('#platformLoginError');
    const username = form.querySelector('#platformLoginUsername').value.trim(), password = form.querySelector('#platformLoginPassword').value, totp=form.querySelector('#platformLoginTOTP').value.trim();
    if (!username || !password) {
      error.textContent = '请输入用户名和密码'; error.classList.remove('hidden'); return;
    }
    button.disabled = true; button.textContent = '正在登录…'; error.classList.add('hidden');
    try {
      const response = await fetch('/api/auth/login', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({username,password,totp})});
      const result = await response.json().catch(() => ({}));
      if (!response.ok && result.requiresTOTP) {
        form.querySelector('#platformLoginTOTPField').classList.remove('hidden');
        form.querySelector('#platformLoginTOTP').focus();
        throw new Error(result.error || '请输入动态验证码');
      }
      if (!response.ok) throw new Error(result.error || '登录失败');
      form.querySelector('#platformLoginPassword').value = '';
      form.querySelector('#platformLoginTOTP').value = '';
      form.querySelector('#platformLoginTOTPField').classList.add('hidden');
      await establishPlatformSession(result.user);
    } catch (cause) {
      error.textContent = cause.message; error.classList.remove('hidden');
    } finally {
      button.disabled = false; button.textContent = '登录';
    }
  }

  async function establishPlatformSession(user, options = {}) {
    const restoring = options.restoring === true;
    const overlay = authOverlay(), button = overlay.querySelector('.platform-login-submit'), error = overlay.querySelector('#platformLoginError');
    if (!restoring) {
      overlay.classList.remove('hidden');
      document.body.classList.add('platform-auth-locked');
      button.disabled = true;
      button.textContent = '正在加载平台…';
      error.classList.add('hidden');
    }
    window.kubemanagerCurrentUser = user;
    platformSessionEverEstablished = true;
    document.body.dataset.platformRole = user?.role || 'viewer';
    if (user?.mustChangePassword) {
      renderPlatformSession(user);
      openMandatoryPasswordChange();
      return;
    }
    if (user?.totpRequired && !user?.totpEnabled) {
      renderPlatformSession(user);
      window.openAccountSecurity?.(true);
      return;
    }
    window.dispatchEvent(new Event('kubemanager:authenticated'));
    if (user?.role !== 'admin' && selectedAdminTab() === 'users') localStorage.setItem('kubemanager.adminTab', 'status');
    // Authentication and the initial Kubernetes inventory are independent.
    // Enter the shell immediately after a valid session, then hydrate cluster
    // data behind the existing loading state instead of keeping the login card
    // blocked on remote-cluster discovery.
    renderPlatformSession(user);
    hideLogin();
    try {
      const catalog = await window.kubemanagerRefreshClusters?.();
      if (!Array.isArray(catalog) || !catalog.length) throw new Error('集群目录读取失败');
      await window.kubemanagerStart?.();
    } catch (cause) {
      toast(`平台数据加载失败：${cause.message}`);
    } finally {
      button.disabled = false;
      button.textContent = '登录';
    }
  }

  function renderPlatformSession(user) {
    const actions = document.querySelector('.head-actions');
    if (!actions) return;
    let session = actions.querySelector('.platform-session');
    if (!session) {
      session = document.createElement('div');
      session.className = 'platform-session';
      actions.append(session);
    }
    session.innerHTML = `<button class="platform-session-user" type="button" title="账号安全设置"><span>${e((user?.username||'U').slice(0,1).toUpperCase())}</span><i><b>${e(user?.username||'—')}</b>${user?.displayName&&user.displayName!==user.username?`<small>${e(user.displayName)}</small>`:''}</i></button><button class="platform-logout" type="button">退出</button>`;
    session.querySelector('.platform-session-user').onclick = () => openAccountSecurity();
    session.querySelector('.platform-logout').onclick = logoutPlatform;
  }

  async function platformAuthPost(path,payload={}) {
    const response=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const result=await response.json().catch(()=>({}));
    if(response.status===401)window.dispatchEvent(new CustomEvent('kubemanager:authrequired'));
    if(!response.ok||result.ok===false)throw new Error(result.error||'操作失败');
    return result;
  }

  function passwordChangeModal(required=false) {
    if (required && document.querySelector('.mandatory-password-modal')) return;
    const policy={minPasswordLength:window.kubemanagerMinimumPasswordLength||12};
    const modal=document.createElement('div');
    modal.className=`manage-modal ${required?'mandatory-password-modal':''}`;
    modal.innerHTML=`<form class="manage-card account-security-card account-password-card" id="accountPasswordForm"><div class="manage-head"><div><h2>${required?'首次登录修改密码':'修改登录密码'}</h2><p>${required?'请设置新的登录密码':'修改后需要重新登录'}</p></div>${required?'':'<button class="close" type="button">×</button>'}</div><div class="account-password-content"><div class="form-grid">${required?'':'<label class="full">当前密码<input id="accountCurrentPassword" type="password" autocomplete="current-password" required></label>'}<label>新密码<input id="accountNewPassword" type="password" autocomplete="new-password" required></label><label>确认新密码<input id="accountConfirmPassword" type="password" autocomplete="new-password" required></label></div><p id="accountPasswordPolicy" class="account-password-policy" aria-live="polite"></p><div id="accountPasswordError" class="form-error hidden" role="alert"></div></div><div class="form-footer account-password-footer">${required?'':'<button class="action-btn close" type="button">取消</button>'}<button class="action-btn primary-action" id="accountPasswordSubmit" type="submit" disabled>确认修改</button></div></form>`;
    document.body.append(modal);
    const form=modal.querySelector('#accountPasswordForm');
    const current=form.querySelector('#accountCurrentPassword');
    const password=form.querySelector('#accountNewPassword');
    const confirmation=form.querySelector('#accountConfirmPassword');
    const error=form.querySelector('#accountPasswordError');
    const button=form.querySelector('#accountPasswordSubmit');
    const close=()=>modal.remove();
    const showError=message=>{error.textContent=message;error.classList.remove('hidden')};
    const describePolicy=()=>{
      const requirements=[`至少 ${policy.minPasswordLength} 个字符`];
      if(policy.requireUppercase)requirements.push('大写字母');
      if(policy.requireLowercase)requirements.push('小写字母');
      if(policy.requireNumber)requirements.push('数字');
      if(policy.requireSpecial)requirements.push('特殊字符');
      form.querySelector('#accountPasswordPolicy').textContent=`密码要求：${requirements.join('、')}；最多 72 个 UTF-8 字节`;
    };
    describePolicy();
    fetch('/api/platform-security',{headers:{Accept:'application/json'}}).then(async response=>{
      if(!response.ok)throw new Error('读取密码要求失败');
      return response.json();
    }).then(settings=>{
      Object.assign(policy,settings);
      policy.minPasswordLength=Number(settings.minPasswordLength)||policy.minPasswordLength;
      window.kubemanagerMinimumPasswordLength=policy.minPasswordLength;
      if(modal.isConnected)describePolicy();
    }).catch(()=>{});
    let submitting=false;
    const updateButton=()=>{
      const mismatch=Boolean(confirmation.value&&password.value&&confirmation.value!==password.value);
      if(mismatch)showError('两次输入的新密码不一致');
      else if(error.textContent==='两次输入的新密码不一致'){error.textContent='';error.classList.add('hidden')}
      button.disabled=submitting||!password.value||!confirmation.value||(!required&&!current.value)||mismatch;
    };
    form.querySelectorAll('input').forEach(input=>input.addEventListener('input',()=>{
      if(error.textContent!=='两次输入的新密码不一致'){error.textContent='';error.classList.add('hidden')}
      updateButton();
    }));
    if(!required){modal.querySelectorAll('.close').forEach(item=>item.onclick=close);modal.onclick=event=>{if(event.target===modal)close()}};
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submitting)return;
      const newPassword=password.value;
      const confirm=confirmation.value;
      if(newPassword!==confirm){showError('两次输入的新密码不一致');updateButton();return}
      if([...newPassword].length<policy.minPasswordLength){showError(`密码至少需要 ${policy.minPasswordLength} 个字符`);return}
      if(new TextEncoder().encode(newPassword).length>72){showError('密码不能超过 72 个 UTF-8 字节');return}
      const requiredCharacters=[['requireUppercase',/[A-Z]/,'大写字母'],['requireLowercase',/[a-z]/,'小写字母'],['requireNumber',/[0-9]/,'数字']];
      for(const [rule,pattern,label] of requiredCharacters){if(policy[rule]&&!pattern.test(newPassword)){showError(`密码必须包含${label}`);return}}
      if(policy.requireSpecial&&![...newPassword].some(character=>'!@#$%^&*()_+-=[]{}|;:,.<>?/~`'.includes(character))){showError('密码必须包含特殊字符');return}
      submitting=true;button.disabled=true;button.textContent='正在修改…';error.classList.add('hidden');
      try{
        await platformAuthPost('/api/auth/change-password',required?{newPassword}:{currentPassword:current.value,newPassword});
        close();
        lockPlatformSession('密码已更新，请使用新密码重新登录');
      }catch(cause){showError(cause.message||'密码更新失败')}
      finally{if(modal.isConnected){submitting=false;button.textContent='确认修改';updateButton()}}
    };
    password.focus();
  }

  window.openMandatoryPasswordChange=()=>passwordChangeModal(true);

  window.openAccountSecurity = function(required = false) {
    const user=window.kubemanagerCurrentUser;if(!user)return;const modal=document.createElement('div');modal.className=`manage-modal ${required?'mandatory-totp-modal':''}`;
    const draw=()=>{modal.innerHTML=`<div class="manage-card account-security-card"><div class="manage-head"><div><h2>${required?'绑定二次验证':'账号安全'}</h2><p>${e(user.username)}</p></div>${required?'':'<button class="close" type="button">×</button>'}</div><div class="detail-lines account-security-summary"><div><span>显示名称</span><b>${e(user.displayName||'—')}</b></div><div><span>登录账号</span><b>${e(user.username)}</b></div><div><span>Google Authenticator</span><b class="${user.totpEnabled?'security-ok':'security-muted'}">${user.totpEnabled?'已启用':'未启用'}</b></div><div><span>最近登录</span><b>${e(user.lastLoginAt?new Date(user.lastLoginAt).toLocaleString():'当前会话')}</b></div></div><div id="accountSecurityBody"></div><div id="accountSecurityError" class="form-error hidden"></div>${required?'<div class="mandatory-totp-note">管理员要求所有用户启用二次验证。完成绑定后即可继续使用平台。</div>':`<div class="form-footer"><button class="action-btn" id="accountChangePassword" type="button">修改密码</button><button class="action-btn ${user.totpEnabled?'danger':'primary-action'}" id="accountTOTPAction" type="button">${user.totpEnabled?'关闭二次认证':'启用二次认证'}</button><button class="action-btn close" type="button">关闭</button></div>`}</div>`;const close=()=>modal.remove();if(!required){modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#accountChangePassword').onclick=()=>{modal.classList.add('operation-context-parent');passwordChangeModal(false)};modal.querySelector('#accountTOTPAction').onclick=()=>user.totpEnabled?drawDisableTOTP():startTOTPSetup()}};
    const showError=cause=>{const error=modal.querySelector('#accountSecurityError');error.textContent=cause.message||String(cause);error.classList.remove('hidden')};
    const startTOTPSetup=async()=>{const button=modal.querySelector('#accountTOTPAction');if(button)button.disabled=true;try{const setup=await platformAuthPost('/api/auth/totp/setup');const body=modal.querySelector('#accountSecurityBody');body.innerHTML=`<section class="section-box totp-setup"><h4>添加到 Google Authenticator</h4><ol><li>在验证器中选择“输入设置密钥”</li><li>账号填写 <b>${e(user.username)}</b>，密钥填写下方内容</li><li>输入验证器生成的 6 位验证码完成绑定</li></ol><label>设置密钥<div class="copy-field"><input value="${e(setup.secret)}" readonly><button class="action-btn" id="copyTOTPSecret" type="button">复制</button></div></label><details><summary>显示 otpauth URI</summary><code>${e(setup.uri)}</code></details><label>动态验证码<input id="confirmTOTPCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button class="action-btn primary-action" id="confirmTOTP" type="button">验证并启用</button></section>`;modal.querySelector('#copyTOTPSecret').onclick=async()=>{try{await navigator.clipboard.writeText(setup.secret);toast('设置密钥已复制')}catch{toast('浏览器未允许写入剪贴板')}};modal.querySelector('#confirmTOTP').onclick=async()=>{try{await platformAuthPost('/api/auth/totp/confirm',{code:modal.querySelector('#confirmTOTPCode').value});user.totpEnabled=true;user.totpRequired=false;if(required){modal.remove();await establishPlatformSession(user)}else draw();toast('Google Authenticator 已启用')}catch(cause){showError(cause)}}}catch(cause){showError(cause);if(button)button.disabled=false}};
    const drawDisableTOTP=()=>{const body=modal.querySelector('#accountSecurityBody');body.innerHTML=`<section class="section-box totp-disable"><h4>关闭 Google Authenticator</h4><p>需要同时验证当前密码和动态验证码。</p><label>当前密码<input id="disableTOTPPassword" type="password" autocomplete="current-password"></label><label>动态验证码<input id="disableTOTPCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code"></label><button class="action-btn danger" id="disableTOTPSubmit" type="button">确认关闭</button></section>`;modal.querySelector('#disableTOTPSubmit').onclick=async()=>{try{await platformAuthPost('/api/auth/totp/disable',{password:modal.querySelector('#disableTOTPPassword').value,code:modal.querySelector('#disableTOTPCode').value});user.totpEnabled=false;draw();toast('二次认证已关闭')}catch(cause){showError(cause)}}};
    document.body.append(modal);draw();if(required)startTOTPSetup();
  };

  async function logoutPlatform() {
    try { await fetch('/api/auth/logout', {method:'POST', headers:{'Content-Type':'application/json'}}); } catch (_) {}
    lockPlatformSession('已安全退出');
  }

  async function initPlatformAuth() {
    const overlay = authOverlay(), button = overlay.querySelector('.platform-login-submit');
    button.disabled = true;
    button.textContent = '正在验证会话…';
    try {
      const response = await fetch('/api/auth/me', {headers:{'Accept':'application/json'}});
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.authenticated || !result.user) {
        clearSensitivePlatformState();
        showLogin();
        return;
      }
      await establishPlatformSession(result.user, {restoring:true});
    } catch (cause) {
      // Network failures on a cold start are not session expirations either.
      // Keep the login form clean instead of showing a red error banner.
      if (!platformSessionEverEstablished) {
        clearSensitivePlatformState();
        showLogin();
      } else if (!document.querySelector('.platform-login-overlay:not(.hidden)')) lockPlatformSession(cause.message);
      else showLogin(cause.message);
    } finally {
      button.disabled = false;
      button.textContent = '登录';
    }
  }

  window.addEventListener('kubemanager:authrequired', () => {
    if (!platformSessionEverEstablished && !window.kubemanagerCurrentUser) return;
    lockPlatformSession('登录已失效，请重新登录');
  });

  document.addEventListener('click', event => {
    if (event.target.id === 'platformUserCreate') openPlatformUserForm();
    if (event.target.id === 'platformUserRefresh') loadPlatformUsers();
    if (event.target.id === 'platformSecuritySettings') openPlatformSecuritySettings();
    const tab = event.target.closest('[data-admin-tab]');
    if (tab?.dataset.adminTab) activateAdminPane(tab.dataset.adminTab);
  });
  document.addEventListener('input', event => {
    if (event.target.id === 'platformUserSearch') { userQuery = event.target.value; renderPlatformUsers(); }
  });
  document.addEventListener('change', event => {
    if (event.target.id === 'platformUserRole') { userRole = event.target.value; renderPlatformUsers(); }
    if (event.target.id === 'platformUserStatus') { userStatus = event.target.value; renderPlatformUsers(); }
  });
  initPlatformAuth();
})();
