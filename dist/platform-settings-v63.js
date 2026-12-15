(() => {
  const managedTabs = new Set(['clusters-admin', 'security', 'branding', 'identity']);
  let managedClusters = [];
  let identityProviders = [];
  let brandingSettings = null;
  let brandingScopeObserver = null;
  let brandingScopeFrame = 0;
  const defaultGitHubIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 .7a11.5 11.5 0 0 0-3.64 22.4c.58.1.79-.25.79-.56v-2.23c-3.23.7-3.91-1.37-3.91-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.17.08 1.78 1.2 1.78 1.2 1.04 1.78 2.72 1.27 3.38.97.1-.75.4-1.27.74-1.56-2.58-.3-5.29-1.29-5.29-5.69 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.47.11-3.05 0 0 .97-.31 3.16 1.18a10.9 10.9 0 0 1 5.76 0c2.19-1.49 3.15-1.18 3.15-1.18.64 1.58.24 2.76.12 3.05.74.81 1.19 1.83 1.19 3.09 0 4.42-2.72 5.39-5.31 5.68.42.36.79 1.07.79 2.16v3.2c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .7Z"/></svg>';

  const previousAdminView = adminView;
  adminView = function() {
    const base = previousAdminView();
    const marker = '</div><section data-admin-pane="status"';
    const tabs = '<button data-admin-tab="clusters-admin">集群管理</button><button data-admin-tab="security">安全维护</button><button data-admin-tab="identity">身份提供商</button><button data-admin-tab="branding">平台外观</button>';
    return base.replace(marker, tabs + marker) + platformSettingsPanes();
  };

  function platformSettingsPanes() {
    return `
      <section data-admin-pane="clusters-admin" class="hidden">
        <div class="module-filterbar"><div><b id="managedClusterCount">0</b><span> 个已接入集群</span></div><button class="action-btn" id="managedClusterRefresh" type="button">刷新</button><button class="action-btn primary-action" id="managedClusterCreate" type="button">＋ 接入集群</button></div>
        <article class="panel"><div class="panel-head"><div><h2>集群管理</h2><p>修改连接信息、验证已保存凭据或移除集群连接</p></div></div><div class="table-wrap"><table class="resource-table platform-cluster-table"><thead><tr><th>集群</th><th>环境</th><th>连接状态</th><th>节点</th><th>凭据来源</th><th>最近检查</th><th>操作</th></tr></thead><tbody id="managedClusterRows"><tr><td colspan="7" class="empty-state">正在读取集群…</td></tr></tbody></table></div></article>
      </section>
      <section data-admin-pane="security" class="hidden">
        <article class="panel platform-settings-card"><div class="panel-head"><div><h2>安全维护</h2><p>本地账号密码、登录失败锁定与会话策略</p></div><span id="securityPolicyUpdated" class="settings-updated"></span></div>
          <form id="platformSecurityForm" class="settings-form-grid">
            <label>最小密码长度<input id="settingsMinPassword" type="number" min="8" max="72" required><small>新建、重置和修改密码时生效</small></label>
            <label>会话有效期（小时）<input id="settingsSessionHours" type="number" min="1" max="720" required><small>仅影响此后创建的新会话</small></label>
            <label>单用户最大会话数<input id="settingsMaxSessions" type="number" min="1" max="50" required><small>新登录后自动撤销最旧会话</small></label>
            <label>连续登录失败次数<input id="settingsMaxFailures" type="number" min="3" max="20" required><small>密码或动态验证码错误都会计数</small></label>
            <label>账号锁定时间（分钟）<input id="settingsLockoutMinutes" type="number" min="1" max="1440" required><small>到期后自动解除锁定</small></label>
            <fieldset class="security-rules full"><legend>密码复杂度</legend><label class="settings-toggle"><input id="settingsRequireUppercase" type="checkbox"><span>至少一个大写字母</span></label><label class="settings-toggle"><input id="settingsRequireLowercase" type="checkbox"><span>至少一个小写字母</span></label><label class="settings-toggle"><input id="settingsRequireNumber" type="checkbox"><span>至少一个数字</span></label><label class="settings-toggle"><input id="settingsRequireSpecial" type="checkbox"><span>至少一个特殊字符</span></label></fieldset>
            <label class="settings-policy-toggle full"><span><b>强制所有用户启用二次验证</b><small>默认关闭；启用后，尚未绑定验证器的用户登录后必须先完成绑定。</small></span><input id="settingsForceTOTP" type="checkbox" role="switch"></label>
            <div class="settings-form-actions"><span id="platformSecurityMessage"></span><button class="action-btn primary-action" type="submit">保存安全策略</button></div>
          </form>
        </article>
      </section>
      <section data-admin-pane="branding" class="hidden">
        <article class="panel platform-settings-card branding-settings-card"><div class="panel-head"><div><h2>平台外观</h2></div><div class="row-actions"><button class="action-btn" id="brandingResetPreview" type="button">取消修改</button><button class="action-btn" id="brandingResetAll" type="button">还原全部外观</button></div></div>
          <div class="branding-tabs" role="tablist" aria-label="外观定制分类"><button class="on" type="button" role="tab" aria-selected="true" data-branding-tab="login">登录页定制</button><button type="button" role="tab" aria-selected="false" data-branding-tab="header">顶部导航栏定制</button><button type="button" role="tab" aria-selected="false" data-branding-tab="advanced">高级定制</button></div>
          <form id="platformBrandingForm" class="branding-form">
            <div class="settings-form-grid branding-pane" data-branding-pane="login">
              <label>登录窗口标题<input id="brandingLoginTitle" maxlength="80" placeholder="登录"></label>
              <label class="full">登录页 Logo URL 或 data URL<input id="brandingLoginLogo" placeholder="https://… 或上传图片"><small>建议 354 × 112 像素；JPG、JPEG、PNG、SVG；小于 1 MB</small></label>
              <label class="upload-field">上传登录页 Logo<input id="brandingLoginLogoUpload" type="file" accept="image/jpeg,image/png,image/svg+xml"><span>选择图片</span></label>
              <div class="branding-preview login-logo-preview"><span>登录 Logo 预览</span><div id="brandingLoginLogoPreview">未设置</div></div>
              <label class="full">登录页背景 URL 或 data URL<input id="brandingLoginBackground" placeholder="https://… 或上传图片"><small>建议 2560 × 1600 像素；JPG、JPEG、PNG、SVG；小于 1 MB</small></label>
              <label class="upload-field">上传登录背景<input id="brandingLoginBackgroundUpload" type="file" accept="image/jpeg,image/png,image/svg+xml"><span>选择背景图片</span></label>
              <div class="branding-preview login-background-preview"><span>背景预览</span><div id="brandingLoginBackgroundPreview">未设置</div></div>
              <label class="full branding-login-filing">备案信息（可选）<textarea id="brandingRegistration" maxlength="512" rows="3" placeholder="填写登录页备案信息"></textarea></label>
            </div>
            <div class="settings-form-grid branding-pane hidden" data-branding-pane="header">
              <fieldset class="branding-identity full"><legend>平台标识</legend><div class="branding-identity-grid"><label>平台名称<input id="brandingName" maxlength="80" required placeholder="kubemanager"></label><label class="settings-toggle"><input id="brandingShowName" type="checkbox"><span>显示平台名称</span></label><label class="settings-toggle"><input id="brandingShowLogo" type="checkbox"><span>显示平台 Logo</span></label></div></fieldset>
              <label class="full">平台 Logo URL 或 data URL<input id="brandingLogo" placeholder="https://… 或上传图片"><small>建议 220 × 72 像素；JPG、JPEG、PNG、SVG；小于 1 MB</small></label>
              <label class="upload-field">上传平台 Logo<input id="brandingLogoUpload" type="file" accept="image/jpeg,image/png,image/svg+xml"><span>选择图片</span></label>
              <div class="branding-preview"><span>Logo 预览</span><div id="brandingLogoPreview">未设置</div></div>
              <label class="full">浏览器图标 URL 或 data URL<input id="brandingFavicon" placeholder="https://… 或上传图片"><small>建议 32 × 32 像素；JPG、JPEG、PNG、SVG、ICO；小于 1 MB</small></label>
              <label class="upload-field">上传浏览器图标<input id="brandingFaviconUpload" type="file" accept="image/jpeg,image/png,image/svg+xml,image/x-icon,image/vnd.microsoft.icon"><span>选择图标</span></label>
              <div class="branding-preview favicon-preview"><span>图标预览</span><div id="brandingFaviconPreview">未设置</div></div>
              <fieldset class="branding-project full"><legend>项目入口</legend><div class="branding-project-grid"><label>入口名称<input id="brandingGitHubLabel" maxlength="80" placeholder="kubemanager"></label><label>项目地址<input id="brandingGitHubURL" type="url" maxlength="2048" placeholder="https://github.com/…"></label><label class="full">图标 URL 或 data URL<input id="brandingGitHubIcon" placeholder="留空使用 GitHub 图标"></label><label class="upload-field">上传项目图标<input id="brandingGitHubIconUpload" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"><span>选择图标</span></label><div class="branding-preview github-preview"><span>项目入口预览</span><div id="brandingGitHubPreview"></div></div><label class="settings-policy-toggle full"><span><b>显示项目入口</b><small>关闭后侧栏与“关于平台”中的项目跳转入口都会隐藏。</small></span><input id="brandingShowGitHub" type="checkbox" role="switch"></label></div></fieldset>
            </div>
            <div class="branding-pane branding-advanced-pane hidden" data-branding-pane="advanced">
              <section class="branding-css-section"><div class="branding-css-head"><div><h3>登录页 CSS</h3><p>只在登录窗口显示时生效</p></div><div><button class="action-btn" type="button" data-branding-css-reset="login">一键还原</button><button class="action-btn" type="button" data-branding-css-save="login">保存</button></div></div><textarea id="brandingLoginCSS" maxlength="65536" spellcheck="false" aria-label="登录页 CSS" placeholder="输入登录页 CSS"></textarea></section>
              <section class="branding-css-section"><div class="branding-css-head"><div><h3>登录后页面 CSS</h3><p>只在控制台生效</p></div><div><button class="action-btn" type="button" data-branding-css-reset="console">一键还原</button><button class="action-btn" type="button" data-branding-css-save="console">保存</button></div></div><textarea id="brandingConsoleCSS" maxlength="65536" spellcheck="false" aria-label="登录后页面 CSS" placeholder="输入控制台 CSS"></textarea></section>
              <section class="branding-css-section hidden" id="brandingLegacyCSSSection"><div class="branding-css-head"><div><h3>旧版通用 CSS</h3><p>当前仍作用于登录页和控制台；清空后可只使用上面两个区域。</p></div><div><button class="action-btn" type="button" data-branding-css-reset="legacy">清空旧样式</button><button class="action-btn" type="button" data-branding-css-save="legacy">保存</button></div></div><textarea id="brandingCustomCSS" maxlength="65536" spellcheck="false" aria-label="旧版通用 CSS"></textarea></section>
            </div>
            <div class="settings-form-actions"><span id="platformBrandingMessage"></span><button class="action-btn primary-action" type="submit">保存并应用</button></div>
          </form>
        </article>
      </section>
      <section data-admin-pane="identity" class="hidden">
        <article class="panel identity-settings-panel"><div class="panel-head"><div><h2>身份提供商</h2><p>LDAP、OIDC、OAuth2 与通用 SSO 配置</p></div><span class="settings-state muted">配置管理</span></div><div class="module-filterbar identity-provider-toolbar"><div><b id="identityProviderCount">0</b><span> 个配置</span></div><button class="action-btn" id="identityProviderRefresh" type="button">刷新</button><button class="action-btn primary-action" id="identityProviderCreate" type="button">＋ 新增配置</button></div><div id="identityProviderList" class="identity-provider-grid"><div class="empty-state">正在读取身份提供商…</div></div><p class="identity-provider-boundary">启用 OIDC 并配置用户组映射后，登录页将显示企业登录入口。其他协议仅支持配置校验。</p></article>
      </section>`;
  }

  const previousActivateAdminPane = window.activateAdminPane;
  window.activateAdminPane = function(tab) {
    if (!managedTabs.has(tab)) {
      previousActivateAdminPane?.(tab);
      return;
    }
    if (window.kubemanagerCurrentUser?.role !== 'admin') {
      previousActivateAdminPane?.('status');
      return;
    }
    localStorage.setItem('kubemanager.adminTab', tab);
    document.querySelectorAll('[data-admin-tab]').forEach(button => button.classList.toggle('on', button.dataset.adminTab === tab));
    document.querySelectorAll('[data-admin-pane]').forEach(pane => pane.classList.toggle('hidden', pane.dataset.adminPane !== tab));
    document.querySelectorAll('.admin-nav-group [data-admin]').forEach(button => button.classList.toggle('active', button.dataset.admin === tab));
    if (tab === 'clusters-admin') loadManagedClusters();
    if (tab === 'security') loadSecurityPolicy();
    if (tab === 'branding') loadBrandingForm();
    if (tab === 'identity') loadIdentityProviders();
  };

  const previousModule = module;
  module = function(nextView) {
    const requestedAdminTab = nextView === 'admin' ? localStorage.getItem('kubemanager.adminTab') : '';
    previousModule(nextView);
    if (nextView === 'admin' && managedTabs.has(requestedAdminTab)) requestAnimationFrame(() => activateAdminPane(requestedAdminTab));
  };

  const previousLoadAdmin = loadAdmin;
  loadAdmin = async function() {
    const requestedAdminTab = localStorage.getItem('kubemanager.adminTab');
    await previousLoadAdmin();
    if (managedTabs.has(requestedAdminTab)) activateAdminPane(requestedAdminTab);
  };

  function statusLabel(cluster) {
    if (cluster.status === 'connected') return '<span class="settings-state ok">已连接</span>';
    return `<span class="settings-state danger">不可用</span>${cluster.error ? `<small class="cluster-error" title="${e(cluster.error)}">${e(cluster.error)}</small>` : ''}`;
  }

  async function loadManagedClusters(force = false) {
    const rows = document.querySelector('#managedClusterRows');
    if (!rows) return;
    rows.innerHTML = '<tr><td colspan="7" class="empty-state">正在读取集群…</td></tr>';
    try {
      const result = await api(force ? '/api/clusters?refresh=1' : '/api/clusters');
      managedClusters = Array.isArray(result) ? result : (result.items || []);
      document.querySelector('#managedClusterCount').textContent = managedClusters.length;
      rows.innerHTML = managedClusters.map(cluster => `<tr data-managed-cluster="${e(cluster.id)}"><td><b>${e(cluster.name || cluster.id)}</b><small>${e(cluster.id)} · ${e(cluster.context || '—')}</small></td><td>${e(cluster.environment || '未分组')}</td><td>${statusLabel(cluster)}</td><td>${cluster.readyNodes || 0} / ${cluster.nodes || 0} Ready</td><td>${e(cluster.source || '—')}</td><td>${e(cluster.lastSeen ? new Date(cluster.lastSeen).toLocaleString() : '—')}</td><td><div class="row-actions"><button type="button" data-cluster-action="test" data-id="${e(cluster.id)}">测试</button><button type="button" data-cluster-action="edit" data-id="${e(cluster.id)}">修改</button>${cluster.id === 'in-cluster' ? '' : `<button class="danger" type="button" data-cluster-action="delete" data-id="${e(cluster.id)}">删除</button>`}</div></td></tr>`).join('') || '<tr><td colspan="7" class="empty-state">尚未接入集群</td></tr>';
    } catch (cause) {
      rows.innerHTML = `<tr><td colspan="7" class="empty-state">集群读取失败：${e(cause.message)}</td></tr>`;
    }
  }

  async function testManagedCluster(id, button) {
    button.disabled = true;
    const old = button.textContent;
    button.textContent = '测试中…';
    try {
      const result = await api('/api/clusters/test', {method:'POST', body:JSON.stringify({id})});
      const connection = result.connection || {};
      toast(`连接正常 · ${connection.serverVersion || 'Kubernetes'} · ${connection.readyNodes || 0}/${connection.nodes || 0} Ready · ${connection.latencyMs || 0} ms`);
      await loadManagedClusters();
    } catch (cause) {
      toast(`连接测试失败：${cause.message}`);
    } finally {
      button.disabled = false;
      button.textContent = old;
    }
  }

  function confirmDeleteManagedCluster(id) {
    const cluster = managedClusters.find(item => item.id === id) || (window.kubemanagerClusters?.() || []).find(item => item.id === id);
    if (!cluster || id === 'in-cluster') return;
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>移除集群连接</h2><p>${e(cluster.name)} · ${e(cluster.id)}</p></div><button class="close" type="button">×</button></div><div class="destructive-note">只删除平台保存的 KubeConfig Secret，不会删除目标集群中的工作负载。输入集群名称确认。</div><label>输入 <code>${e(cluster.name)}</code><input id="deleteManagedClusterName" autocomplete="off"></label><div id="deleteManagedClusterError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="deleteManagedClusterSubmit" type="button" disabled>确认移除</button></div></div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    const input = modal.querySelector('#deleteManagedClusterName');
    const submit = modal.querySelector('#deleteManagedClusterSubmit');
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    input.oninput = () => submit.disabled = input.value !== cluster.name;
    submit.onclick = async () => {
      submit.disabled = true;
      submit.textContent = '移除中…';
      try {
        await api(`/api/clusters?id=${encodeURIComponent(id)}`, {method:'DELETE'});
        if (window.currentClusterId === id || (typeof currentClusterId !== 'undefined' && currentClusterId === id)) await window.kubemanagerSelectCluster?.('in-cluster');
        await window.kubemanagerRefreshClusters?.();
        close();
        await loadManagedClusters();
        toast('集群连接已移除');
      } catch (cause) {
        const error = modal.querySelector('#deleteManagedClusterError');
        error.textContent = cause.message;
        error.classList.remove('hidden');
        submit.disabled = false;
        submit.textContent = '确认移除';
      }
    };
    setTimeout(() => input.focus(), 0);
  }

  window.deleteManagedCluster = confirmDeleteManagedCluster;

  async function loadSecurityPolicy() {
    const form = document.querySelector('#platformSecurityForm');
    if (!form) return;
    try {
      const settings = await api('/api/platform-security');
      form.querySelector('#settingsMinPassword').value = settings.minPasswordLength || 12;
      form.querySelector('#settingsSessionHours').value = settings.sessionHours || 12;
      form.querySelector('#settingsMaxSessions').value = settings.maxSessionsPerUser || 5;
      form.querySelector('#settingsMaxFailures').value = settings.maxLoginFailures || 5;
      form.querySelector('#settingsLockoutMinutes').value = settings.lockoutMinutes || 15;
      form.querySelector('#settingsRequireUppercase').checked = settings.requireUppercase === true;
      form.querySelector('#settingsRequireLowercase').checked = settings.requireLowercase === true;
      form.querySelector('#settingsRequireNumber').checked = settings.requireNumber === true;
      form.querySelector('#settingsRequireSpecial').checked = settings.requireSpecial === true;
      form.querySelector('#settingsForceTOTP').checked = settings.forceTOTP === true;
      window.kubemanagerMinimumPasswordLength = settings.minPasswordLength || 12;
      document.querySelector('#securityPolicyUpdated').textContent = settings.updatedAt ? `更新于 ${new Date(settings.updatedAt).toLocaleString()}` : '';
    } catch (cause) {
      showInlineMessage('#platformSecurityMessage', cause.message, true);
    }
  }

  async function saveSecurityPolicy(event) {
    event.preventDefault();
    const form = event.target;
    const payload = {
      minPasswordLength: +form.querySelector('#settingsMinPassword').value,
      sessionHours: +form.querySelector('#settingsSessionHours').value,
      maxSessionsPerUser: +form.querySelector('#settingsMaxSessions').value,
      maxLoginFailures: +form.querySelector('#settingsMaxFailures').value,
      lockoutMinutes: +form.querySelector('#settingsLockoutMinutes').value,
      requireUppercase: form.querySelector('#settingsRequireUppercase').checked,
      requireLowercase: form.querySelector('#settingsRequireLowercase').checked,
      requireNumber: form.querySelector('#settingsRequireNumber').checked,
      requireSpecial: form.querySelector('#settingsRequireSpecial').checked,
      forceTOTP: form.querySelector('#settingsForceTOTP').checked
    };
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await api('/api/platform-security', {method:'PUT', body:JSON.stringify(payload)});
      window.kubemanagerMinimumPasswordLength = payload.minPasswordLength;
      showInlineMessage('#platformSecurityMessage', '安全策略已保存');
      toast('安全策略已保存');
      if (payload.forceTOTP && !window.kubemanagerCurrentUser?.totpEnabled) {
        window.kubemanagerCurrentUser.totpRequired = true;
        window.openAccountSecurity?.(true);
      } else await loadSecurityPolicy();
    } catch (cause) {
      showInlineMessage('#platformSecurityMessage', cause.message, true);
    } finally { button.disabled = false; }
  }

  function showInlineMessage(selector, message, error = false) {
    const target = document.querySelector(selector);
    if (!target) return;
    target.textContent = message || '';
    target.classList.toggle('error', error);
  }

  async function loadBrandingSettings() {
    const response = await fetch('/api/platform-branding', {headers:{Accept:'application/json'}});
    const settings = await response.json();
    if (!response.ok) throw new Error(settings.error || '平台外观读取失败');
    brandingSettings = settings;
    applyBranding(settings);
    return settings;
  }

  async function loadBrandingForm() {
    const form = document.querySelector('#platformBrandingForm');
    if (!form) return;
    try {
      const settings = brandingSettings || await loadBrandingSettings();
      form.querySelector('#brandingName').value = settings.platformName || 'kubemanager';
      form.querySelector('#brandingLogo').value = settings.logo || '';
      form.querySelector('#brandingLoginLogo').value = settings.loginLogo || '';
      form.querySelector('#brandingShowName').checked = settings.showBrandName !== false;
      form.querySelector('#brandingShowLogo').checked = settings.showBrandLogo !== false;
      form.querySelector('#brandingGitHubLabel').value = settings.githubLabel || 'kubemanager';
      form.querySelector('#brandingGitHubURL').value = settings.githubURL || 'https://github.com/carlo-zhang/kubemananger';
      form.querySelector('#brandingGitHubIcon').value = settings.githubIcon || '';
      form.querySelector('#brandingShowGitHub').checked = settings.showGithubLink !== false;
      form.querySelector('#brandingFavicon').value = settings.favicon || '';
      form.querySelector('#brandingRegistration').value = settings.registrationInfo || '';
      form.querySelector('#brandingLoginTitle').value = settings.loginTitle || '';
      form.querySelector('#brandingLoginBackground').value = settings.loginBackground || '';
      form.querySelector('#brandingCustomCSS').value = settings.customCSS || '';
      form.querySelector('#brandingLoginCSS').value = settings.loginCSS || '';
      form.querySelector('#brandingConsoleCSS').value = settings.consoleCSS || '';
      form.querySelector('#brandingLegacyCSSSection').classList.toggle('hidden', !settings.customCSS);
      renderBrandingPreview(form);
    } catch (cause) { showInlineMessage('#platformBrandingMessage', cause.message, true); }
  }

  function applyBranding(settings, preview = false) {
    if (!settings) return;
    const name = settings.platformName || 'kubemanager';
    const color = '#44e1e6';
    for (const variable of ['--cyan', '--blue', '--platform-primary', '--platform-primary-strong', '--platform-primary-contrast']) {
      document.documentElement.style.removeProperty(variable);
    }
    document.title = name;
    document.querySelectorAll('.brand b,.mobile-brand,.header-context>b,.platform-login-brand b').forEach(node => { node.textContent = name; node.hidden = settings.showBrandName === false; });
    document.querySelectorAll('.brand-mark').forEach(mark => {
      mark.hidden = settings.showBrandLogo === false;
      mark.classList.toggle('custom-platform-logo', Boolean(settings.logo));
      mark.style.backgroundImage = settings.logo ? `url(${JSON.stringify(settings.logo).slice(1,-1)})` : '';
    });
    document.querySelectorAll('.platform-login-brand').forEach(container => {
      const mark = container.querySelector('.brand-mark');
      const loginLogo = settings.loginLogo || '';
      container.classList.toggle('has-login-logo', Boolean(loginLogo));
      if (!mark) return;
      mark.classList.toggle('custom-login-logo', Boolean(loginLogo));
      if (loginLogo) mark.style.backgroundImage = `url(${JSON.stringify(loginLogo).slice(1,-1)})`;
      else if (settings.logo) mark.style.backgroundImage = `url(${JSON.stringify(settings.logo).slice(1,-1)})`;
    });
    let favicon = document.querySelector('link[data-platform-favicon]');
    if (settings.favicon) {
      if (!favicon) { favicon = document.createElement('link'); favicon.rel = 'icon'; favicon.dataset.platformFavicon = 'true'; document.head.append(favicon); }
      favicon.href = settings.favicon;
    } else favicon?.remove();
    const overlay = document.querySelector('.platform-login-overlay');
    if (overlay) overlay.style.backgroundImage = settings.loginBackground ? `linear-gradient(#05091299,#05091299),url(${JSON.stringify(settings.loginBackground).slice(1,-1)})` : '';
    const loginTitle = document.querySelector('[data-platform-login-title]');
    if (loginTitle) loginTitle.textContent = settings.loginTitle || '登录';
    let customStyle = document.querySelector('#platformCustomCSS');
    if (!customStyle) { customStyle = document.createElement('style'); customStyle.id = 'platformCustomCSS'; document.head.append(customStyle); }
    customStyle.textContent = settings.customCSS || '';
    let loginStyle = document.querySelector('#platformLoginCSS');
    if (!loginStyle) { loginStyle = document.createElement('style'); loginStyle.id = 'platformLoginCSS'; document.head.append(loginStyle); }
    loginStyle.textContent = settings.loginCSS || '';
    let consoleStyle = document.querySelector('#platformConsoleCSS');
    if (!consoleStyle) { consoleStyle = document.createElement('style'); consoleStyle.id = 'platformConsoleCSS'; document.head.append(consoleStyle); }
    consoleStyle.textContent = settings.consoleCSS || '';
    scheduleBrandingScope();
    if (!brandingScopeObserver) {
      brandingScopeObserver = new MutationObserver(scheduleBrandingScope);
      brandingScopeObserver.observe(document.body, {childList:true, subtree:true, attributes:true, attributeFilter:['class']});
    }
    let filing = document.querySelector('.platform-login-filing');
    if (settings.registrationInfo && overlay) {
      if (!filing) { filing = document.createElement('div'); filing.className = 'platform-login-filing'; overlay.append(filing); }
      filing.textContent = settings.registrationInfo;
    } else filing?.remove();
    const themeMeta = document.querySelector('meta[name="theme-color"]') || document.head.appendChild(Object.assign(document.createElement('meta'), {name:'theme-color'}));
    themeMeta.content = color;
    applyProjectBranding(settings);
    if (!preview) {
      window.kubemanagerBrandingSettings = settings;
      document.dispatchEvent(new CustomEvent('kubemanager:brandingchange',{detail:settings}));
    }
  }

  function scheduleBrandingScope() {
    if (brandingScopeFrame) return;
    brandingScopeFrame = requestAnimationFrame(() => {
      brandingScopeFrame = 0;
      const loginVisible = Boolean(document.querySelector('.platform-login-overlay:not(.hidden)'));
      const loginStyle = document.querySelector('#platformLoginCSS');
      const consoleStyle = document.querySelector('#platformConsoleCSS');
      if (loginStyle) loginStyle.disabled = !loginVisible;
      if (consoleStyle) consoleStyle.disabled = loginVisible;
    });
  }

  function projectIcon(settings) {
    return settings.githubIcon ? `<img src="${e(settings.githubIcon)}" alt="">` : defaultGitHubIcon;
  }

  function applyProjectBranding(settings) {
    if (!settings) return;
    const label = settings.githubLabel || 'kubemanager';
    const url = settings.githubURL || 'https://github.com/carlo-zhang/kubemananger';
    document.querySelectorAll('.sidebar-project').forEach(link => {
      link.hidden = settings.showGithubLink === false;
      link.href = url;
      link.innerHTML = `${projectIcon(settings)}<span>${e(label)}</span>`;
      link.title = link.classList.contains('disabled') ? '当前已在关于平台' : `打开 ${label} 项目地址`;
    });
    document.querySelectorAll('.sidebar-platform-brand-v71').forEach(link => {
      const enabled = settings.showGithubLink !== false;
      link.dataset.projectEnabled = String(enabled);
      link.title = link.classList.contains('disabled') ? '当前已在关于平台' : enabled ? `打开 ${label} 项目地址` : (settings.platformName || 'kubemanager');
      link.setAttribute('aria-label', enabled ? `打开 ${label} 项目` : (settings.platformName || 'kubemanager'));
      const badge = link.querySelector('.brand-project-badge-v71');
      if (badge) { badge.hidden = !enabled; badge.innerHTML = projectIcon(settings); }
      if (enabled) {
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      } else {
        link.removeAttribute('href');
        link.removeAttribute('target');
        link.removeAttribute('rel');
      }
    });
    document.querySelectorAll('.about-project-card').forEach(card => {
      card.hidden = settings.showGithubLink === false;
      const heading = card.querySelector('.panel-head p'); if (heading) heading.textContent = label;
      const identity = card.querySelector('.project-identity'); if (identity) identity.innerHTML = `${projectIcon(settings)}<div><b>${e(label)}</b><span>开源 Kubernetes 多集群管理平台</span></div>`;
      const address = card.querySelector('.detail-lines>div:first-child b'); if (address) address.textContent = url;
      const action = card.querySelector('.management-actions a'); if (action) { action.href = url; action.textContent = `${label} 项目`; }
    });
  }
  window.kubemanagerApplyProjectBranding = settings => applyProjectBranding(settings || window.kubemanagerBrandingSettings);

  function renderBrandingPreview(form) {
    const savedCSS = brandingSettings || window.kubemanagerBrandingSettings || {};
    const logo = form.querySelector('#brandingLogo').value.trim();
    const favicon = form.querySelector('#brandingFavicon').value.trim();
    const loginLogo = form.querySelector('#brandingLoginLogo').value.trim();
    const loginBackground = form.querySelector('#brandingLoginBackground').value.trim();
    const githubIcon = form.querySelector('#brandingGitHubIcon').value.trim();
    const logoBox = form.querySelector('#brandingLogoPreview');
    const faviconBox = form.querySelector('#brandingFaviconPreview');
    const loginLogoBox = form.querySelector('#brandingLoginLogoPreview');
    const loginBackgroundBox = form.querySelector('#brandingLoginBackgroundPreview');
    logoBox.innerHTML = logo ? `<img src="${e(logo)}" alt="Logo 预览">` : '未设置';
    faviconBox.innerHTML = `<img src="${e(favicon || 'favicon-kubemanager-v1.png')}" alt="${favicon ? '自定义图标预览' : '默认图标预览'}">`;
    loginLogoBox.innerHTML = loginLogo ? `<img src="${e(loginLogo)}" alt="登录 Logo 预览">` : '未设置';
    loginBackgroundBox.innerHTML = loginBackground ? `<img src="${e(loginBackground)}" alt="登录背景预览">` : '未设置';
    const githubPreview=form.querySelector('#brandingGitHubPreview');githubPreview.innerHTML=`${githubIcon?`<img src="${e(githubIcon)}" alt="">`:defaultGitHubIcon}<span>${e(form.querySelector('#brandingGitHubLabel').value.trim()||'kubemanager')}</span>`;
    applyBranding({platformName:form.querySelector('#brandingName').value.trim() || 'kubemanager', primaryColor:'#44e1e6', logo, loginLogo, showBrandName:form.querySelector('#brandingShowName').checked, showBrandLogo:form.querySelector('#brandingShowLogo').checked, githubLabel:form.querySelector('#brandingGitHubLabel').value.trim()||'kubemanager', githubURL:form.querySelector('#brandingGitHubURL').value.trim()||'https://github.com/carlo-zhang/kubemananger', githubIcon, showGithubLink:form.querySelector('#brandingShowGitHub').checked, favicon, registrationInfo:form.querySelector('#brandingRegistration').value.trim(), loginTitle:form.querySelector('#brandingLoginTitle').value.trim(), loginBackground, gpuLabelKey:savedCSS.gpuLabelKey || 'gpu-mode', gpuLabelValues:savedCSS.gpuLabelValues || 'nvidia-gpu:NVIDIA GPU', gpuLabelRules:savedCSS.gpuLabelRules || [], customCSS:savedCSS.customCSS || '', loginCSS:savedCSS.loginCSS || '', consoleCSS:savedCSS.consoleCSS || ''}, true);
  }

  function readBrandingFile(input, target) {
    const file = input.files?.[0];
    if (!file) return;
    const faviconTarget = target === '#brandingFavicon';
    const allowed = faviconTarget
      ? new Set(['image/jpeg','image/png','image/svg+xml','image/x-icon','image/vnd.microsoft.icon'])
      : new Set(['image/jpeg','image/png','image/svg+xml']);
    if (!allowed.has(file.type)) { toast(faviconTarget ? '仅支持 JPG、JPEG、PNG、SVG、ICO' : '仅支持 JPG、JPEG、PNG、SVG'); input.value = ''; return; }
    if (file.size >= 1024 * 1024) { toast('图片文件必须小于 1 MB'); input.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { document.querySelector(target).value = String(reader.result || ''); renderBrandingPreview(document.querySelector('#platformBrandingForm')); };
    reader.onerror = () => toast('图片读取失败');
    reader.readAsDataURL(file);
  }

  async function saveBranding(event) {
    event.preventDefault();
    const form = event.target;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      const saved = brandingSettings || await loadBrandingSettings();
      const payload = {...saved, primaryColor:'#44e1e6'};
      const activeTab = form.closest('.branding-settings-card')?.querySelector('[data-branding-tab].on')?.dataset.brandingTab || 'login';
      if (activeTab === 'login') {
        Object.assign(payload, {loginLogo:form.querySelector('#brandingLoginLogo').value.trim(), loginTitle:form.querySelector('#brandingLoginTitle').value.trim(), loginBackground:form.querySelector('#brandingLoginBackground').value.trim(), registrationInfo:form.querySelector('#brandingRegistration').value.trim()});
      } else if (activeTab === 'header') {
        Object.assign(payload, {platformName:form.querySelector('#brandingName').value.trim(), logo:form.querySelector('#brandingLogo').value.trim(), showBrandName:form.querySelector('#brandingShowName').checked, showBrandLogo:form.querySelector('#brandingShowLogo').checked, githubLabel:form.querySelector('#brandingGitHubLabel').value.trim(), githubURL:form.querySelector('#brandingGitHubURL').value.trim(), githubIcon:form.querySelector('#brandingGitHubIcon').value.trim(), showGithubLink:form.querySelector('#brandingShowGitHub').checked, favicon:form.querySelector('#brandingFavicon').value.trim()});
      } else {
        Object.assign(payload, {customCSS:form.querySelector('#brandingCustomCSS').value, loginCSS:form.querySelector('#brandingLoginCSS').value, consoleCSS:form.querySelector('#brandingConsoleCSS').value});
      }
      const result = await api('/api/platform-branding', {method:'PUT', body:JSON.stringify(payload)});
      brandingSettings = result.settings || payload;
      applyBranding(brandingSettings);
      await loadBrandingForm();
      showInlineMessage('#platformBrandingMessage', '平台外观已保存并应用');
      toast('平台外观已保存');
    } catch (cause) { showInlineMessage('#platformBrandingMessage', cause.message, true); }
    finally { button.disabled = false; }
  }

  async function saveBrandingCSS(scope, button, reset = false) {
    const mapping = {login:['loginCSS','#brandingLoginCSS'], console:['consoleCSS','#brandingConsoleCSS'], legacy:['customCSS','#brandingCustomCSS']};
    const [key, selector] = mapping[scope] || [];
    const form = document.querySelector('#platformBrandingForm');
    const input = form?.querySelector(selector);
    if (!key || !input) return;
    const previous = input.value;
    if (reset) input.value = '';
    button.disabled = true;
    try {
      const saved = brandingSettings || await loadBrandingSettings();
      const payload = {...saved, primaryColor:'#44e1e6', [key]:input.value};
      const result = await api('/api/platform-branding', {method:'PUT', body:JSON.stringify(payload)});
      brandingSettings = result.settings || payload;
      applyBranding(brandingSettings);
      form.querySelector('#brandingLegacyCSSSection').classList.toggle('hidden', !brandingSettings.customCSS);
      showInlineMessage('#platformBrandingMessage', reset ? '样式已还原' : '样式已保存并应用');
    } catch (cause) {
      if (reset) input.value = previous;
      showInlineMessage('#platformBrandingMessage', cause.message, true);
    } finally { button.disabled = false; }
  }

  async function resetBranding(button) {
    const currentGPU = brandingSettings || window.kubemanagerBrandingSettings || {};
    const defaults = {platformName:'kubemanager', primaryColor:'#44e1e6', logo:'', loginLogo:'', showBrandName:true, showBrandLogo:true, githubLabel:'kubemanager', githubURL:'https://github.com/carlo-zhang/kubemananger', githubIcon:'', showGithubLink:true, favicon:'', registrationInfo:'', loginBackground:'', loginTitle:'', gpuLabelKey:currentGPU.gpuLabelKey || 'gpu-mode', gpuLabelValues:currentGPU.gpuLabelValues || 'nvidia-gpu:NVIDIA GPU', gpuLabelRules:currentGPU.gpuLabelRules || [], customCSS:'', loginCSS:'', consoleCSS:''};
    button.disabled = true;
    try {
      const result = await api('/api/platform-branding', {method:'PUT', body:JSON.stringify(defaults)});
      brandingSettings = result.settings || defaults;
      applyBranding(brandingSettings);
      await loadBrandingForm();
      toast('平台外观已还原');
    } catch (cause) { showInlineMessage('#platformBrandingMessage', cause.message, true); }
    finally { button.disabled = false; }
  }

  async function loadIdentityProviders() {
    const list = document.querySelector('#identityProviderList');
    if (!list) return;
    list.innerHTML = '<div class="empty-state">正在读取身份提供商…</div>';
    try {
      const result = await api('/api/platform-identity-providers');
      identityProviders = result.items || [];
      document.querySelector('#identityProviderCount').textContent = identityProviders.length;
      const typeLabels = {ldap:'LDAP', oidc:'OIDC', oauth2:'OAuth2', sso:'通用 SSO'};
      list.innerHTML = identityProviders.map(item => {
        const target = item.type === 'ldap' ? item.endpoint : (item.issuer || item.authorizationEndpoint || '未填写端点');
        const mapping = item.type === 'ldap' ? `${item.usernameAttribute || 'uid'} / ${item.emailAttribute || 'mail'}` : `${item.usernameClaim || 'preferred_username'} / ${item.groupsClaim || 'groups'}`;
        const transport = item.insecureSkipTls ? '跳过 TLS 校验（风险）' : (item.startTls ? 'StartTLS' : '校验证书');
        return `<article class="identity-provider-card"><div class="provider-card-head"><span class="provider-type">${e(typeLabels[item.type] || item.type.toUpperCase())}</span><span class="settings-state ${item.enabled?'ok':'muted'}">${item.enabled?'配置已启用':'配置已停用'}</span></div><h3>${e(item.name)}</h3><p title="${e(target)}">${e(target)}</p><dl><dt>${item.type==='ldap'?'搜索基准':'Client ID'}</dt><dd>${e(item.baseDn || item.clientId || '—')}</dd><dt>用户映射</dt><dd title="${e(mapping)}">${e(mapping)}</dd><dt>传输安全</dt><dd class="${item.insecureSkipTls?'warning':''}">${e(transport)}</dd><dt>凭据</dt><dd>${item.secretConfigured?'已加密保存':'未配置'}</dd><dt>登录连接器</dt><dd>${item.type==='oidc'?(Object.keys(item.groupMapping||{}).length?'OIDC · '+Object.keys(item.groupMapping).length+' 条映射':'待配置用户组'):'仅配置'}</dd></dl><div class="row-actions"><button type="button" data-idp-action="test" data-id="${e(item.id)}">校验配置</button><button type="button" data-idp-action="toggle" data-id="${e(item.id)}">${item.enabled?'停用':'启用'}</button><button type="button" data-idp-action="edit" data-id="${e(item.id)}">编辑</button><button class="danger" type="button" data-idp-action="delete" data-id="${e(item.id)}">删除</button></div></article>`;
      }).join('') || '<div class="empty-state">尚未配置身份提供商</div>';
    } catch (cause) { list.innerHTML = `<div class="empty-state">身份提供商读取失败：${e(cause.message)}</div>`; }
  }

  function identityProviderCallbackURL(name = 'provider', type = 'oidc') {
    const protocol = ['oidc','oauth2','sso'].includes(type) ? type : 'oidc';
    return `${window.location.origin}/auth/${protocol}/${encodeURIComponent((name || 'provider').trim() || 'provider')}/callback`;
  }

  function identityProviderPayload(item, enabled = item.enabled) {
    return {groupMapping:item.groupMapping,name:item.name, type:item.type, enabled, endpoint:item.endpoint || '', issuer:item.issuer || '', clientId:item.clientId || '', clientSecret:'', redirectUrl:item.redirectUrl || identityProviderCallbackURL(item.name, item.type), authorizationEndpoint:item.authorizationEndpoint || '', tokenEndpoint:item.tokenEndpoint || '', userinfoEndpoint:item.userinfoEndpoint || '', jwksUri:item.jwksUri || '', logoutEndpoint:item.logoutEndpoint || '', scopes:item.scopes || '', usernameClaim:item.usernameClaim || '', emailClaim:item.emailClaim || '', groupsClaim:item.groupsClaim || '', baseDn:item.baseDn || '', bindDn:item.bindDn || '', usernameAttribute:item.usernameAttribute || '', emailAttribute:item.emailAttribute || '', userSearchFilter:item.userSearchFilter || '', groupBaseDn:item.groupBaseDn || '', groupSearchFilter:item.groupSearchFilter || '', groupNameAttribute:item.groupNameAttribute || '', startTls:!!item.startTls, insecureSkipTls:!!item.insecureSkipTls, ssoMode:item.ssoMode || ''};
  }

  function openIdentityProviderForm(item = null) {
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    const callbackURL = item?.redirectUrl || identityProviderCallbackURL(item?.name, item?.type || 'oidc');
    modal.innerHTML = `<div class="manage-card identity-provider-form"><div class="manage-head"><div><h2>${item?'编辑身份提供商':'新增身份提供商'}</h2><p>按协议保存连接参数与加密凭据</p></div><button class="close" type="button">×</button></div><div class="form-grid idp-form-grid"><label>名称<input id="idpName" maxlength="80" value="${e(item?.name || '')}" placeholder="例如 公司统一身份"></label><label>协议类型<select id="idpType"><option value="ldap">LDAP</option><option value="oidc">OIDC</option><option value="oauth2">OAuth2</option><option value="sso">通用 SSO</option></select></label>
      <label class="full idp-federated">平台回调地址<div class="copy-field"><input id="idpRedirectURL" value="${e(callbackURL)}"><button id="idpResetCallback" type="button">使用自动地址</button><button id="idpCopyCallback" type="button">复制</button></div><small>默认按当前平台地址与配置名称生成；反向代理或外部域名场景可覆写。</small></label>
      <label class="full idp-ldap">LDAP 服务器<input id="idpEndpoint" value="${e(item?.endpoint || '')}" placeholder="ldap://ldap.example.com:389 或 ldaps://ldap.example.com:636"></label><label class="idp-ldap">用户 Base DN<input id="idpBaseDN" value="${e(item?.baseDn || '')}" placeholder="ou=users,dc=example,dc=com"></label><label class="idp-ldap">Bind DN<input id="idpBindDN" value="${e(item?.bindDn || '')}" placeholder="cn=reader,dc=example,dc=com"></label><label class="idp-ldap">Bind Password<input id="idpLDAPSecret" type="password" autocomplete="new-password" placeholder="${item?.secretConfigured?'留空保留已加密凭据':'可选'}"><small>保存后不回显</small></label><label class="idp-ldap">用户搜索过滤器<input id="idpUserSearchFilter" value="${e(item?.userSearchFilter || '(uid={0})')}" placeholder="(uid={0})"><small>{0} 表示登录名</small></label><label class="idp-ldap">用户名属性<input id="idpUsernameAttribute" value="${e(item?.usernameAttribute || 'uid')}"></label><label class="idp-ldap">邮箱属性<input id="idpEmailAttribute" value="${e(item?.emailAttribute || 'mail')}"></label><label class="idp-ldap">组 Base DN（可选）<input id="idpGroupBaseDN" value="${e(item?.groupBaseDn || '')}" placeholder="ou=groups,dc=example,dc=com"></label><label class="idp-ldap">组搜索过滤器<input id="idpGroupSearchFilter" value="${e(item?.groupSearchFilter || '(member={dn})')}" placeholder="(member={dn})"><small>{dn} 表示已匹配用户 DN</small></label><label class="idp-ldap">组名称属性<input id="idpGroupNameAttribute" value="${e(item?.groupNameAttribute || 'cn')}"></label>
      <label class="full idp-oidc">OIDC Issuer<input id="idpIssuer" value="${e(item?.issuer || '')}" placeholder="https://id.example.com"><small>通过 .well-known/openid-configuration Discovery 获取授权、Token、UserInfo 与 JWKS 端点。</small></label><label class="idp-federated">Client ID<input id="idpClientID" value="${e(item?.clientId || '')}"></label><label class="idp-federated">Client Secret<input id="idpFederatedSecret" type="password" autocomplete="new-password" placeholder="${item?.secretConfigured?'留空保留已加密凭据':'可选'}"><small>保存后不回显</small></label><label class="idp-federated idp-explicit-oauth">授权端点<input id="idpAuthorizationEndpoint" value="${e(item?.authorizationEndpoint || '')}" placeholder="https://id.example.com/oauth2/authorize"></label><label class="idp-federated idp-explicit-oauth">Token 端点<input id="idpTokenEndpoint" value="${e(item?.tokenEndpoint || '')}" placeholder="https://id.example.com/oauth2/token"></label><label class="idp-federated idp-explicit-oauth">UserInfo 端点（可选）<input id="idpUserInfoEndpoint" value="${e(item?.userinfoEndpoint || '')}"></label><label class="idp-federated idp-explicit-oauth">JWKS URI（可选）<input id="idpJWKSURI" value="${e(item?.jwksUri || '')}"></label><label class="idp-federated idp-explicit-oauth">退出端点（可选）<input id="idpLogoutEndpoint" value="${e(item?.logoutEndpoint || '')}"></label><label class="idp-federated">Scopes<input id="idpScopes" value="${e(item?.scopes || 'openid profile email')}"></label><label class="idp-federated">用户名 Claim<input id="idpUsernameClaim" value="${e(item?.usernameClaim || 'preferred_username')}"></label><label class="idp-federated">邮箱 Claim<input id="idpEmailClaim" value="${e(item?.emailClaim || 'email')}"></label><label class="idp-federated">用户组 Claim<input id="idpGroupsClaim" value="${e(item?.groupsClaim || 'groups')}"></label><label class="idp-federated idp-explicit-oauth">授权流程<input id="idpSSOMode" value="${e(item?.ssoMode || 'authorization_code')}" placeholder="authorization_code"></label>
      <label class="idp-ldap idp-check"><input id="idpStartTLS" type="checkbox" ${item?.startTls?'checked':''}><span>启用 StartTLS</span><small>仅与 ldap:// 地址配合使用</small></label><label class="idp-check"><input id="idpInsecureSkipTLS" type="checkbox" ${item?.insecureSkipTls?'checked':''}><span>跳过 TLS 证书校验</span><small class="risk-text">仅用于受控内网排障，可能遭受中间人攻击。</small></label><label class="full idp-check"><input id="idpEnabled" type="checkbox" ${item?.enabled?'checked':''}><span>启用此配置</span></label></div><div id="identityProviderFormError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="identityProviderSave" type="button">保存配置</button></div></div>`;
    document.body.append(modal);
    modal.querySelector('#idpType').value = item?.type || 'oidc';
    const mapping = document.createElement('section');
    mapping.className = 'section-box';
    mapping.innerHTML = '<div class="panel-head"><h4>用户组映射</h4><button type="button" class="action-btn">＋ 添加映射</button></div><p>按 ID Token 中的组名精确匹配，目标组需有集群授权或管理员角色。</p><div class="oidc-rows"></div>';
    modal.querySelector('.idp-form-grid').after(mapping);
    const rows = mapping.querySelector('.oidc-rows');
    let groups;
    function addMapping(key='', value='') {
      const row = document.createElement('div');
      row.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;gap:8px;margin-top:8px';
      row.innerHTML = '<label>外部组名<input required></label><label>平台用户组<select required><option value="">请选择</option></select></label><button class="action-btn" type="button" style="align-self:end">移除</button>';
      row.querySelector('input').value = key;
      const select = row.querySelector('select');
      for(const g of groups) select.add(new Option(g.name,g.id));
      select.value = value;
      row.querySelector('button').onclick = () => row.remove();
      rows.append(row);
    }
    const add = mapping.querySelector('button');
    add.disabled = true;
    add.onclick = () => addMapping();
    api('/api/platform-groups').then(result => {
      groups = result.items || [];
      Object.entries(item?.groupMapping || {}).forEach(([key,value]) => addMapping(key,value));
      add.disabled = false;
    }).catch(() => {mapping.querySelector('p').textContent='用户组读取失败，请重新打开配置';});
    let callbackAutomatic = !item?.redirectUrl;
    const refreshCallback = force => {
      if (!force && !callbackAutomatic) return;
      callbackAutomatic = true;
      modal.querySelector('#idpRedirectURL').value = identityProviderCallbackURL(modal.querySelector('#idpName').value, modal.querySelector('#idpType').value);
    };
    const updateType = () => {
      const type = modal.querySelector('#idpType').value;
      mapping.hidden = type !== 'oidc';
      modal.querySelector('.identity-provider-form').dataset.providerType = type;
      modal.querySelector('#idpIssuer').required = type === 'oidc';
      modal.querySelector('#idpAuthorizationEndpoint').required = type !== 'ldap' && type !== 'oidc';
      modal.querySelector('#idpTokenEndpoint').required = type !== 'ldap' && type !== 'oidc';
      modal.querySelector('#idpScopes').value ||= type === 'oidc' ? 'openid profile email' : 'profile email';
      refreshCallback(false);
    };
    updateType();
    modal.querySelector('#idpType').onchange = updateType;
    modal.querySelector('#idpName').oninput = () => refreshCallback(false);
    modal.querySelector('#idpRedirectURL').oninput = () => { callbackAutomatic = false; };
    modal.querySelector('#idpResetCallback').onclick = () => refreshCallback(true);
    modal.querySelector('#idpCopyCallback').onclick = async () => {
      const input = modal.querySelector('#idpRedirectURL');
      try { await navigator.clipboard.writeText(input.value); }
      catch (_) { input.select(); document.execCommand('copy'); }
      toast('回调地址已复制');
    };
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    modal.onclick = event => { if (event.target === modal) close(); };
    modal.querySelector('#identityProviderSave').onclick = async event => {
      const type = modal.querySelector('#idpType').value;
      const groupMapping = Object.create(null);
      if (type==='oidc') {
        if (!groups) return toast('请等待用户组加载完成');
        for(const row of rows.children) {
          const key=row.querySelector('input').value.trim(), value=row.querySelector('select').value;
          if(!key || !value || groupMapping[key]) return toast('请完整填写映射，外部组名不能重复');
          groupMapping[key]=value;
        }
      }
      const payload = {groupMapping,name:modal.querySelector('#idpName').value.trim(), type, enabled:modal.querySelector('#idpEnabled').checked, endpoint:modal.querySelector('#idpEndpoint').value.trim(), issuer:modal.querySelector('#idpIssuer').value.trim(), clientId:modal.querySelector('#idpClientID').value.trim(), clientSecret:(type==='ldap'?modal.querySelector('#idpLDAPSecret'):modal.querySelector('#idpFederatedSecret')).value, redirectUrl:modal.querySelector('#idpRedirectURL').value.trim(), authorizationEndpoint:modal.querySelector('#idpAuthorizationEndpoint').value.trim(), tokenEndpoint:modal.querySelector('#idpTokenEndpoint').value.trim(), userinfoEndpoint:modal.querySelector('#idpUserInfoEndpoint').value.trim(), jwksUri:modal.querySelector('#idpJWKSURI').value.trim(), logoutEndpoint:modal.querySelector('#idpLogoutEndpoint').value.trim(), scopes:modal.querySelector('#idpScopes').value.trim(), usernameClaim:modal.querySelector('#idpUsernameClaim').value.trim(), emailClaim:modal.querySelector('#idpEmailClaim').value.trim(), groupsClaim:modal.querySelector('#idpGroupsClaim').value.trim(), baseDn:modal.querySelector('#idpBaseDN').value.trim(), bindDn:modal.querySelector('#idpBindDN').value.trim(), usernameAttribute:modal.querySelector('#idpUsernameAttribute').value.trim(), emailAttribute:modal.querySelector('#idpEmailAttribute').value.trim(), userSearchFilter:modal.querySelector('#idpUserSearchFilter').value.trim(), groupBaseDn:modal.querySelector('#idpGroupBaseDN').value.trim(), groupSearchFilter:modal.querySelector('#idpGroupSearchFilter').value.trim(), groupNameAttribute:modal.querySelector('#idpGroupNameAttribute').value.trim(), startTls:modal.querySelector('#idpStartTLS').checked, insecureSkipTls:modal.querySelector('#idpInsecureSkipTLS').checked, ssoMode:modal.querySelector('#idpSSOMode').value.trim()};
      const button = event.currentTarget, error = modal.querySelector('#identityProviderFormError');
      button.disabled = true; error.classList.add('hidden');
      try {
        await api(item ? `/api/platform-identity-providers?id=${encodeURIComponent(item.id)}` : '/api/platform-identity-providers', {method:item?'PUT':'POST', body:JSON.stringify(payload)});
        close(); await loadIdentityProviders(); toast(item?'身份提供商配置已更新':'身份提供商配置已创建');
      } catch (cause) { error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; }
    };
  }

  async function toggleIdentityProvider(id) {
    const item = identityProviders.find(value => value.id === id);
    if (!item) return;
    try {
      await api(`/api/platform-identity-providers?id=${encodeURIComponent(id)}`, {method:'PUT', body:JSON.stringify(identityProviderPayload(item, !item.enabled))});
      await loadIdentityProviders(); toast(item.enabled?'配置已停用':'配置已启用');
    } catch (cause) { toast(cause.message); }
  }

  async function testIdentityProvider(id) {
    try {
      const result = await api(`/api/platform-identity-providers/test?id=${encodeURIComponent(id)}`, {method:'POST', body:'{}'});
      toast(result.message || '配置字段校验完成');
    } catch (cause) { toast(cause.message); }
  }

  function deleteIdentityProvider(id) {
    const item = identityProviders.find(value => value.id === id);
    if (!item) return;
    const modal = document.createElement('div'); modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card compact-confirm"><div class="manage-head"><div><h2>删除身份提供商</h2><p>${e(item.name)}</p></div><button class="close" type="button">×</button></div><p>删除后加密凭据与配置一并移除。请输入配置名称确认。</p><label>输入 <code>${e(item.name)}</code><input id="deleteIdentityProviderName"></label><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="deleteIdentityProviderSubmit" type="button" disabled>确认删除</button></div></div>`;
    document.body.append(modal); const close = () => modal.remove(), input = modal.querySelector('#deleteIdentityProviderName'), submit = modal.querySelector('#deleteIdentityProviderSubmit');
    modal.querySelectorAll('.close').forEach(button => button.onclick = close); modal.onclick = event => { if (event.target === modal) close(); }; input.oninput = () => submit.disabled = input.value !== item.name;
    submit.onclick = async () => { submit.disabled = true; try { await api(`/api/platform-identity-providers?id=${encodeURIComponent(id)}`, {method:'DELETE'}); close(); await loadIdentityProviders(); toast('身份提供商已删除'); } catch (cause) { toast(cause.message); submit.disabled = false; } };
  }

  document.addEventListener('submit', event => {
    if (event.target.id === 'platformSecurityForm') saveSecurityPolicy(event);
    if (event.target.id === 'platformBrandingForm') saveBranding(event);
  });

  document.addEventListener('input', event => {
    if (['brandingName','brandingLogo','brandingFavicon','brandingLoginLogo','brandingGitHubLabel','brandingGitHubURL','brandingGitHubIcon','brandingRegistration','brandingLoginTitle','brandingLoginBackground'].includes(event.target.id)) {
      renderBrandingPreview(document.querySelector('#platformBrandingForm'));
    }
  });

  document.addEventListener('change', event => {
    if (event.target.id === 'brandingLogoUpload') readBrandingFile(event.target, '#brandingLogo');
    if (event.target.id === 'brandingFaviconUpload') readBrandingFile(event.target, '#brandingFavicon');
    if (event.target.id === 'brandingLoginLogoUpload') readBrandingFile(event.target, '#brandingLoginLogo');
    if (event.target.id === 'brandingLoginBackgroundUpload') readBrandingFile(event.target, '#brandingLoginBackground');
    if (event.target.id === 'brandingGitHubIconUpload') readBrandingFile(event.target, '#brandingGitHubIcon');
    if (['brandingShowName','brandingShowLogo','brandingShowGitHub'].includes(event.target.id)) renderBrandingPreview(document.querySelector('#platformBrandingForm'));
  });

  document.addEventListener('click', event => {
    const cssSave = event.target.closest('[data-branding-css-save]');
    if (cssSave) saveBrandingCSS(cssSave.dataset.brandingCssSave, cssSave);
    const cssReset = event.target.closest('[data-branding-css-reset]');
    if (cssReset) saveBrandingCSS(cssReset.dataset.brandingCssReset, cssReset, true);
    const brandingTab = event.target.closest('[data-branding-tab]');
    if (brandingTab) {
      const card = brandingTab.closest('.branding-settings-card');
      card?.querySelectorAll('[data-branding-tab]').forEach(button => {
        const active = button === brandingTab;
        button.classList.toggle('on', active);
        button.setAttribute('aria-selected', String(active));
      });
      card?.querySelectorAll('[data-branding-pane]').forEach(pane => pane.classList.toggle('hidden', pane.dataset.brandingPane !== brandingTab.dataset.brandingTab));
      card?.querySelector('button[type="submit"]')?.classList.toggle('hidden', brandingTab.dataset.brandingTab === 'advanced');
    }
    const adminButton = event.target.closest('[data-admin]');
    if (adminButton && managedTabs.has(adminButton.dataset.admin)) {
      localStorage.setItem('kubemanager.adminTab', adminButton.dataset.admin);
      requestAnimationFrame(() => activateAdminPane(adminButton.dataset.admin));
    }
    const tab = event.target.closest('[data-admin-tab]');
    if (tab && managedTabs.has(tab.dataset.adminTab)) activateAdminPane(tab.dataset.adminTab);
    if (event.target.id === 'managedClusterRefresh') loadManagedClusters(true);
    if (event.target.id === 'managedClusterCreate') document.querySelector('#addCluster')?.click();
    const clusterAction = event.target.closest('[data-cluster-action]');
    if (clusterAction?.dataset.clusterAction === 'test') testManagedCluster(clusterAction.dataset.id, clusterAction);
    if (clusterAction?.dataset.clusterAction === 'edit') window.editManagedCluster?.(clusterAction.dataset.id);
    if (clusterAction?.dataset.clusterAction === 'delete') confirmDeleteManagedCluster(clusterAction.dataset.id);
    if (event.target.id === 'brandingResetPreview') loadBrandingForm();
    if (event.target.id === 'brandingResetAll') resetBranding(event.target);
    if (event.target.id === 'identityProviderCreate') openIdentityProviderForm();
    if (event.target.id === 'identityProviderRefresh') loadIdentityProviders();
    const idpAction = event.target.closest('[data-idp-action]');
    const idp = idpAction ? identityProviders.find(value => value.id === idpAction.dataset.id) : null;
    if (idpAction?.dataset.idpAction === 'edit') openIdentityProviderForm(idp);
    if (idpAction?.dataset.idpAction === 'toggle') toggleIdentityProvider(idpAction.dataset.id);
    if (idpAction?.dataset.idpAction === 'test') testIdentityProvider(idpAction.dataset.id);
    if (idpAction?.dataset.idpAction === 'delete') deleteIdentityProvider(idpAction.dataset.id);
  });

  // Keep the existing shortcut in the user list but route it to the centralized pane.
  window.openPlatformSecuritySettings = () => activateAdminPane('security');
  document.addEventListener('kubemanager:brandingchange', event => {
    if (event.detail) brandingSettings = event.detail;
  });

  const authStateObserver = new MutationObserver(() => {
    if (!document.body.dataset.platformRole) return;
    api('/api/platform-security').then(settings => { window.kubemanagerMinimumPasswordLength = settings.minPasswordLength || 12; }).catch(() => {});
  });
  authStateObserver.observe(document.body, {attributes:true, attributeFilter:['data-platform-role']});
  const projectBrandingObserver = new MutationObserver(records => {
    if (!brandingSettings) return;
    const added = records.some(record => [...record.addedNodes].some(node => node.nodeType === 1 && (node.matches?.('.sidebar-project,.about-project-card,.platform-login-brand') || node.querySelector?.('.sidebar-project,.about-project-card,.platform-login-brand'))));
    if (added) applyBranding(brandingSettings);
  });
  projectBrandingObserver.observe(document.body, {childList:true, subtree:true});
  loadBrandingSettings().catch(() => {});
})();
