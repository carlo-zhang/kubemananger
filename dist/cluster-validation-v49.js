(() => {
  const drawer = document.querySelector('#drawer');
  if (!drawer) return;

  const environmentOptions = ['生产', '测试', '开发', '本地', '未分组'];
  let validationTimer = 0;
  let validationGeneration = 0;

  const clusters = () => window.kubemanagerClusters?.() || [];
  const byID = id => clusters().find(cluster => cluster.id === id);
  const postClusterEndpoint = async (path, body) => {
    const response = await fetch(path, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Kubemanager-Cluster': currentClusterId},
      body: JSON.stringify(body)
    });
    const payload = await response.json().catch(() => ({error: response.statusText}));
    if (!response.ok || payload.ok === false) {
      const cause = new Error(payload.output || payload.error || response.statusText || '操作失败');
      cause.payload = payload;
      throw cause;
    }
    return payload;
  };
  const closeDrawer = () => {
    clearTimeout(validationTimer);
    validationGeneration += 1;
    drawer.classList.remove('open');
  };
  const displayDate = value => {
    if (!value) return '—';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString();
  };
  const certificateStatus = certificate => {
    const raw = String(certificate.status || '').toLowerCase().replace(/[ _]/g, '-');
    if (raw.includes('not-yet') || raw.includes('future')) return 'not-yet-valid';
    if (raw.includes('invalid') || raw.includes('malformed')) return 'invalid';
    if (raw.includes('expired')) return 'expired';
    if (raw.includes('expir')) return 'expiring';
    const days = Number(certificate.daysRemaining ?? certificate.remainingDays);
    if (Number.isFinite(days)) {
      if (days < 0) return 'expired';
      if (days <= 30) return 'expiring';
    }
    return 'valid';
  };
  const certificateLabel = status => ({
    valid: '有效',
    expiring: '即将到期',
    expired: '已过期',
    invalid: '格式无效',
    'not-yet-valid': '尚未生效'
  })[status] || status;
  const certificateFatal = status => ['expired', 'invalid', 'not-yet-valid'].includes(status);

  function normalizeValidation(response) {
    const value = response?.validation || response?.result || response || {};
    const certificates = Array.isArray(value.certificates) ? value.certificates : Array.isArray(value.certs) ? value.certs : [];
    const normalizedCertificates = certificates.map(certificate => ({...certificate, status: certificateStatus(certificate)}));
    const formatValid = value.formatValid !== false && value.yamlValid !== false;
    const explicitlyValid = value.valid === undefined ? response?.ok === true : value.valid === true;
    const valid = explicitlyValid && formatValid && value.certificatesValid !== false && !value.error && !normalizedCertificates.some(certificate => certificateFatal(certificate.status));
    const clusterValue = value.cluster;
    return {
      valid,
      currentContext: value.currentContext || value.context || '',
      cluster: typeof clusterValue === 'string' ? clusterValue : clusterValue?.name || value.clusterName || '',
      user: value.user || value.userName || '',
      server: value.server || clusterValue?.server || value.clusterServer || '',
      certificates: normalizedCertificates,
      warnings: Array.isArray(value.warnings) ? value.warnings : value.warning ? [value.warning] : [],
      error: value.error || ''
    };
  }

  function certificateHTML(certificate) {
    const status = certificate.status;
    const remaining = Number(certificate.daysRemaining ?? certificate.remainingDays);
    const remainingText = Number.isFinite(remaining) ? (remaining >= 0 ? `剩余 ${Math.floor(remaining)} 天` : `已过期 ${Math.abs(Math.ceil(remaining))} 天`) : '有效期未知';
    return `<article class="cluster-certificate ${e(status)}"><div><span>${e(certificate.type || certificate.name || certificate.source || '证书')}</span><strong>${e(certificate.subject || certificate.commonName || '未提供主题')}</strong></div><em>${e(certificateLabel(status))}</em><dl><div><dt>签发者</dt><dd>${e(certificate.issuer || '—')}</dd></div><div><dt>生效时间</dt><dd>${e(displayDate(certificate.notBefore || certificate.validFrom))}</dd></div><div><dt>到期时间</dt><dd>${e(displayDate(certificate.notAfter || certificate.expiresAt))}</dd></div><div><dt>有效期</dt><dd>${e(remainingText)}</dd></div></dl></article>`;
  }

  function renderValidation(panel, state) {
    panel.className = `cluster-validation-panel ${state.kind}`;
    if (state.kind === 'empty') {
      panel.innerHTML = `<div class="cluster-validation-empty"><i>◇</i><div><b>${state.editing ? '保留现有凭据' : '等待 KubeConfig'}</b><span>${state.editing ? '留空可仅更新名称和环境；粘贴新配置后会自动校验。' : '粘贴后自动检查上下文、集群地址和证书有效期。'}</span></div></div>`;
      return;
    }
    if (state.kind === 'checking') {
      panel.innerHTML = '<div class="cluster-validation-progress"><i></i><div><b>正在校验 KubeConfig</b><span>解析配置并检查内嵌证书…</span></div></div>';
      return;
    }
    if (state.kind === 'invalid') {
      const result = state.result;
      panel.innerHTML = `<div class="cluster-validation-message"><i>!</i><div><b>校验未通过</b><span>${e(state.message || 'KubeConfig 格式或证书无效')}</span></div></div>${result ? `<div class="cluster-validation-facts"><div><span>当前上下文</span><b>${e(result.currentContext || '—')}</b></div><div><span>集群</span><b>${e(result.cluster || '—')}</b></div><div><span>API Server</span><b title="${e(result.server || '')}">${e(result.server || '—')}</b></div><div><span>用户</span><b>${e(result.user || '—')}</b></div></div>${result.certificates.length ? `<div class="cluster-certificate-list">${result.certificates.map(certificateHTML).join('')}</div>` : ''}${result.warnings.length ? `<div class="cluster-validation-warnings"><b>注意事项</b>${result.warnings.map(warning => `<span>• ${e(warning)}</span>`).join('')}</div>` : ''}` : ''}`;
      return;
    }
    const result = state.result;
    panel.innerHTML = `<div class="cluster-validation-heading"><div><i>✓</i><div><b>KubeConfig 校验通过</b><span>上下文和证书格式可用于连接测试</span></div></div><span class="cluster-validation-badge">有效</span></div><div class="cluster-validation-facts"><div><span>当前上下文</span><b>${e(result.currentContext || '—')}</b></div><div><span>集群</span><b>${e(result.cluster || '—')}</b></div><div><span>API Server</span><b title="${e(result.server || '')}">${e(result.server || '—')}</b></div><div><span>用户</span><b>${e(result.user || '—')}</b></div></div>${result.certificates.length ? `<div class="cluster-certificate-list">${result.certificates.map(certificateHTML).join('')}</div>` : '<div class="cluster-no-certificates"><b>未发现内嵌证书</b><span>配置可能使用 Token、Exec 插件或文件路径；请继续执行连接测试。</span></div>'}${result.warnings.length ? `<div class="cluster-validation-warnings"><b>注意事项</b>${result.warnings.map(warning => `<span>• ${e(warning)}</span>`).join('')}</div>` : ''}`;
  }

  function renderConnection(panel, response, failedMessage = '') {
    if (failedMessage) {
      const stage = response?.stage || response?.errorStage || response?.phase || '';
      panel.className = 'cluster-test-result failed';
      panel.innerHTML = `<div class="cluster-test-title"><i>!</i><div><b>连接失败</b><span>${stage ? `失败阶段：${e(stage)}` : '未能完成 Kubernetes API 连接'}</span></div></div><p>${e(failedMessage)}</p>`;
      return;
    }
    const connection = response?.connection || response?.cluster || response || {};
    const observedStatus = response?.cluster?.status || connection.status || '';
    const connected = observedStatus ? observedStatus === 'connected' : response?.connected === true || response?.ok === true;
    const version = response?.version || response?.serverVersion || connection.version || connection.serverVersion || '—';
    const nodes = response?.nodes ?? connection.nodes ?? 0;
    const readyNodes = response?.readyNodes ?? connection.readyNodes ?? 0;
    const latency = response?.latencyMs ?? connection.latencyMs;
    const clusterAdmin = response?.clusterAdmin ?? connection.clusterAdmin;
    panel.className = `cluster-test-result ${connected ? 'success' : 'failed'}`;
    const connectionError = connection.error || response?.cluster?.error || response?.error || '';
    panel.innerHTML = `<div class="cluster-test-title"><i>${connected ? '✓' : '!'}</i><div><b>${connected ? '连接成功' : '连接失败'}</b><span>${e(connection.context || response?.currentContext || '—')}</span></div></div><div class="cluster-test-facts"><div><span>Kubernetes</span><b>${e(version)}</b></div><div><span>节点</span><b>${e(`${readyNodes}/${nodes} Ready`)}</b></div><div><span>Cluster Admin</span><b>${clusterAdmin === undefined ? '未返回' : clusterAdmin ? '已验证' : '未通过'}</b></div><div><span>延迟</span><b>${latency === undefined ? '—' : `${e(latency)} ms`}</b></div></div>${connectionError ? `<p>${e(connectionError)}</p>` : ''}`;
  }

  function openInClusterDetails(cluster) {
    clearTimeout(validationTimer);
    validationGeneration += 1;
    drawer.innerHTML = `<div class="drawer-card cluster-readonly-card"><button class="close" type="button" aria-label="关闭">×</button><div class="cluster-readonly-head"><div class="drawer-mark">⬡</div><div><span>内置管理集群</span><h2>${e(cluster.name || 'in-cluster')}</h2><p>使用 Pod ServiceAccount 连接，凭据由 Kubernetes 自动挂载，不在平台中编辑。</p></div></div><div class="cluster-readonly-status ${cluster.status === 'connected' ? 'connected' : 'failed'}"><i></i><b>${cluster.status === 'connected' ? '连接正常' : '连接异常'}</b><span>${e(cluster.error || cluster.context || '—')}</span></div><div class="cluster-readonly-grid"><div><span>集群 ID</span><b>${e(cluster.id)}</b></div><div><span>环境</span><b>${e(cluster.environment || '本地')}</b></div><div><span>Kubernetes 上下文</span><b>${e(cluster.context || '—')}</b></div><div><span>节点</span><b>${e(`${cluster.readyNodes || 0}/${cluster.nodes || 0} Ready`)}</b></div><div><span>凭据来源</span><b>${e(cluster.source || 'ServiceAccount')}</b></div><div><span>最近检查</span><b>${cluster.lastSeen ? e(new Date(cluster.lastSeen).toLocaleString()) : '—'}</b></div></div><div class="form-footer"><button class="action-btn cluster-readonly-close" type="button">关闭</button>${cluster.id !== currentClusterId ? `<button class="action-btn primary-action" id="useInCluster" type="button">切换到此集群</button>` : ''}</div></div>`;
    drawer.querySelector('.close').onclick = closeDrawer;
    drawer.querySelector('.cluster-readonly-close').onclick = closeDrawer;
    drawer.querySelector('#useInCluster')?.addEventListener('click', async () => {
      closeDrawer();
      await window.kubemanagerSelectCluster?.(cluster.id);
    });
    drawer.classList.add('open');
  }

  function openClusterForm(cluster = null) {
    if (cluster?.id === 'in-cluster') return openInClusterDetails(cluster);
    clearTimeout(validationTimer);
    validationGeneration += 1;
    const editing = Boolean(cluster);
    let validation = null;
    let validating = false;
    let saving = false;
    let testing = false;

    drawer.innerHTML = `<div class="drawer-card cluster-validate-card"><div class="cluster-validate-head"><div class="drawer-mark">⬡</div><div><span>${editing ? '更新受管集群' : '接入外部集群'}</span><h2>${editing ? e(cluster.name) : '添加 Kubernetes 集群'}</h2><p>KubeConfig 仅发送到本地管理服务校验；保存后写入管理集群 Secret。</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="cluster-validation-layout"><section class="cluster-form-section"><div class="cluster-section-title"><span>基本信息</span><small>用于平台内识别和分组</small></div><div class="cluster-basic-grid"><label>集群 ID<input id="clusterV49ID" value="${e(cluster?.id || 'prod-cluster')}" ${editing ? 'disabled' : ''} placeholder="例如 prod-shanghai"></label><label>显示名称<input id="clusterV49Name" value="${e(cluster?.name || '生产集群')}"></label><label>环境<select id="clusterV49Env">${environmentOptions.map(value => `<option ${value === (cluster?.environment || '生产') ? 'selected' : ''}>${e(value)}</option>`).join('')}</select></label></div><div class="cluster-form-note"><b>${editing ? '更新说明' : '接入要求'}</b><span>${editing ? 'KubeConfig 留空时只更新显示名称和环境；粘贴新配置时必须先通过校验。' : '集群 ID 创建后不可修改；KubeConfig 需要具备平台管理所需权限。'}</span></div></section><section class="cluster-kube-section"><div class="cluster-section-title"><span>KubeConfig</span><small id="clusterV49InputState">${editing ? '留空保留现有凭据' : '等待粘贴'}</small></div><textarea id="clusterV49Kubeconfig" spellcheck="false" autocomplete="off" placeholder="粘贴完整 KubeConfig…"></textarea><div id="clusterV49Validation" class="cluster-validation-panel empty"></div><div id="clusterV49Connection" class="cluster-test-result hidden"></div></section></div><div id="clusterV49Error" class="form-error hidden"></div><div class="cluster-validate-footer"><span id="clusterV49FooterState">${editing ? '当前凭据不会显示在浏览器中' : '粘贴后自动校验'}</span><div><button class="action-btn" id="clusterV49Test" type="button" disabled>测试连接</button><button class="action-btn primary-action" id="clusterV49Save" type="button" disabled>${editing ? '保存更新' : '接入集群'}</button></div></div></div>`;
    drawer.classList.add('open');

    const find = selector => drawer.querySelector(selector);
    const idField = find('#clusterV49ID');
    const nameField = find('#clusterV49Name');
    const envField = find('#clusterV49Env');
    const kubeconfigField = find('#clusterV49Kubeconfig');
    const validationPanel = find('#clusterV49Validation');
    const connectionPanel = find('#clusterV49Connection');
    const inputState = find('#clusterV49InputState');
    const footerState = find('#clusterV49FooterState');
    const errorPanel = find('#clusterV49Error');
    const testButton = find('#clusterV49Test');
    const saveButton = find('#clusterV49Save');

    const input = () => ({
      id: idField.value.trim().toLowerCase(),
      name: nameField.value.trim(),
      environment: envField.value,
      kubeconfig: kubeconfigField.value.trim()
    });
    const basicValid = () => /^[a-z0-9](?:[-a-z0-9.]{0,38}[a-z0-9])?$/.test(input().id) && Boolean(input().name);
    const canSave = () => basicValid() && !saving && !testing && !validating && (editing ? !input().kubeconfig || validation?.valid : Boolean(input().kubeconfig) && validation?.valid);
    const syncButtons = () => {
      testButton.disabled = saving || testing || validating || !input().kubeconfig || !validation?.valid;
      saveButton.disabled = !canSave();
    };
    const showError = message => {
      errorPanel.textContent = message;
      errorPanel.classList.remove('hidden');
    };
    const clearError = () => errorPanel.classList.add('hidden');

    const validateKubeconfig = async value => {
      const requestGeneration = ++validationGeneration;
      validating = true;
      validation = null;
      inputState.textContent = '正在校验';
      footerState.textContent = '正在解析上下文与证书';
      renderValidation(validationPanel, {kind: 'checking'});
      connectionPanel.classList.add('hidden');
      clearError();
      syncButtons();
      try {
        const response = await postClusterEndpoint('/api/clusters/validate', {kubeconfig: value});
        if (requestGeneration !== validationGeneration) return;
        const result = normalizeValidation(response);
        validation = result;
        if (result.valid) {
          inputState.textContent = '格式与证书有效';
          footerState.textContent = '可以测试连接或保存';
          renderValidation(validationPanel, {kind: 'valid', result});
        } else {
          inputState.textContent = '校验未通过';
          footerState.textContent = '请修正 KubeConfig';
          renderValidation(validationPanel, {kind: 'invalid', message: result.error || '证书无效或配置引用不完整', result});
        }
      } catch (cause) {
        if (requestGeneration !== validationGeneration) return;
        validation = {valid: false};
        inputState.textContent = '校验未通过';
        footerState.textContent = '请修正 KubeConfig';
        renderValidation(validationPanel, {kind: 'invalid', message: cause.message});
      } finally {
        if (requestGeneration === validationGeneration) {
          validating = false;
          syncButtons();
        }
      }
    };

    const scheduleValidation = () => {
      clearTimeout(validationTimer);
      validationGeneration += 1;
      validation = null;
      connectionPanel.classList.add('hidden');
      const value = kubeconfigField.value.trim();
      if (!value) {
        validating = false;
        inputState.textContent = editing ? '留空保留现有凭据' : '等待粘贴';
        footerState.textContent = editing ? '可直接保存名称与环境' : '粘贴后自动校验';
        renderValidation(validationPanel, {kind: 'empty', editing});
        syncButtons();
        return;
      }
      validating = true;
      inputState.textContent = '等待校验';
      renderValidation(validationPanel, {kind: 'checking'});
      syncButtons();
      validationTimer = setTimeout(() => validateKubeconfig(value), 420);
    };

    renderValidation(validationPanel, {kind: 'empty', editing});
    drawer.querySelectorAll('.close').forEach(button => button.onclick = closeDrawer);
    kubeconfigField.addEventListener('input', scheduleValidation);
    [idField, nameField, envField].forEach(field => field.addEventListener('input', () => {
      clearError();
      syncButtons();
    }));

    testButton.onclick = async () => {
      if (!validation?.valid) return;
      const connectionGeneration = validationGeneration;
      testing = true;
      clearError();
      testButton.textContent = '正在连接…';
      footerState.textContent = '正在访问 Kubernetes API Server';
      connectionPanel.className = 'cluster-test-result testing';
      connectionPanel.innerHTML = '<div class="cluster-validation-progress"><i></i><div><b>正在测试连接</b><span>读取版本、节点与管理权限…</span></div></div>';
      syncButtons();
      try {
        const response = await postClusterEndpoint('/api/clusters/test', input());
        if (connectionGeneration !== validationGeneration) return;
        renderConnection(connectionPanel, response);
        footerState.textContent = '连接测试完成';
      } catch (cause) {
        if (connectionGeneration !== validationGeneration) return;
        renderConnection(connectionPanel, cause.payload || null, cause.message);
        footerState.textContent = '连接测试失败';
      } finally {
        testing = false;
        testButton.textContent = '测试连接';
        syncButtons();
      }
    };

    saveButton.onclick = async () => {
      const values = input();
      if (!basicValid()) return showError('集群 ID 或显示名称不符合要求');
      if (!editing && !validation?.valid) return showError('请先粘贴并通过 KubeConfig 校验');
      if (values.kubeconfig && !validation?.valid) return showError('新的 KubeConfig 尚未通过校验');
      saving = true;
      clearError();
      saveButton.textContent = '正在保存…';
      footerState.textContent = '正在写入管理集群 Secret';
      syncButtons();
      try {
        await api('/api/clusters', {method: editing ? 'PUT' : 'POST', body: JSON.stringify(values)});
        await window.kubemanagerRefreshClusters?.();
        footerState.textContent = editing ? '集群信息已更新' : '集群已接入';
        toast(editing ? '集群信息已更新' : '集群已接入');
        if (!editing) {
          closeDrawer();
          module('clusters');
          await window.kubemanagerSelectCluster?.(values.id);
        } else {
          setTimeout(() => {
            closeDrawer();
            module('clusters');
          }, 300);
        }
      } catch (cause) {
        showError(cause.message);
        footerState.textContent = '保存失败';
      } finally {
        saving = false;
        saveButton.textContent = editing ? '保存更新' : '接入集群';
        syncButtons();
      }
    };
    syncButtons();
    requestAnimationFrame(() => (editing ? nameField : kubeconfigField).focus());
  }

  function harmonizeClusterActions() {
    if (view !== 'clusters') return;
    const catalog = clusters();
    const rows = document.querySelectorAll('[data-cluster-panel="inventory"] tbody tr');
    rows.forEach((row, index) => {
      const cluster = catalog[index];
      if (!cluster) return;
      const actions = row.lastElementChild?.querySelector('.row-actions');
      if (!actions) return;
      const configure = [...actions.querySelectorAll('button')].find(button => ['配置', '连接详情', '更新凭据'].includes(button.textContent.trim()));
      if (!configure) return;
      configure.textContent = cluster.id === 'in-cluster' ? '连接详情' : '更新凭据';
      configure.onclick = () => cluster.id === 'in-cluster' ? openInClusterDetails(cluster) : openClusterForm(cluster);
    });
  }

  const addClusterButton = document.querySelector('#addCluster');
  if (addClusterButton) addClusterButton.onclick = () => openClusterForm();
  if (typeof create === 'function') {
    const previousCreate = create;
    create = function(next) {
      if (next === 'clusters') return openClusterForm();
      return previousCreate(next);
    };
  }
  if (typeof create3 === 'function') {
    const previousCreate3 = create3;
    create3 = function(next) {
      if (next === 'clusters') return openClusterForm();
      return previousCreate3(next);
    };
  }
  window.editManagedCluster = id => {
    const cluster = byID(id);
    if (!cluster) return toast('集群信息已刷新，请重试');
    cluster.id === 'in-cluster' ? openInClusterDetails(cluster) : openClusterForm(cluster);
  };
  window.openClusterConnectionDetails = id => {
    const cluster = byID(id);
    if (cluster) cluster.id === 'in-cluster' ? openInClusterDetails(cluster) : openClusterForm(cluster);
  };

  const previousModule = module;
  module = function(next) {
    previousModule(next);
    if (next === 'clusters') requestAnimationFrame(harmonizeClusterActions);
  };
  drawer.addEventListener('click', event => {
    if (event.target === drawer) closeDrawer();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drawer.classList.contains('open')) closeDrawer();
  });
  if (view === 'clusters') requestAnimationFrame(harmonizeClusterActions);
})();
