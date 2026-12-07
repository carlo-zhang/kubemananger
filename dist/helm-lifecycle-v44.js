(() => {
  const query = (release, namespace) => `release=${encodeURIComponent(release)}&namespace=${encodeURIComponent(namespace)}`;
  const statusBadge = status => `<span class="badge ${['failed','pending-install','pending-upgrade','pending-rollback'].includes(status) ? 'warning' : ''}">${e(status || 'unknown')}</span>`;
  const previousCreate3 = create3;
  create3 = function(nextView) {
    if (nextView === 'helm') return window.helmInstallFromRepository();
    return previousCreate3(nextView);
  };

  window.renderHelmRows = function() {
    const box = document.querySelector('#helmContent');
    if (!box) return;
    const rows = helmRows.filter(item => (!helmSearch || `${item.name} ${item.chart} ${item.app_version || ''}`.toLowerCase().includes(helmSearch.toLowerCase())) && (helmNamespace === 'all' || item.namespace === helmNamespace) && (helmStatus === 'all' || item.status === helmStatus));
    box.className = 'table-wrap';
    box.innerHTML = `<table class="resource-table"><thead><tr><th>Release</th><th>命名空间</th><th>Chart</th><th>应用版本</th><th>Revision</th><th>状态</th><th>更新时间</th><th>操作</th></tr></thead><tbody>${rows.map(item => `<tr><td class="resource-name clickable-name" onclick="helmReleaseDetail('${e(item.name)}','${e(item.namespace)}','${e(item.chart)}')"><b>${e(item.name)}</b><span>查看 Values、Manifest 与历史</span></td><td>${e(item.namespace)}</td><td>${e(item.chart)}</td><td>${e(item.app_version || '—')}</td><td>${e(item.revision || '—')}</td><td>${statusBadge(item.status)}</td><td>${e(item.updated || '—')}</td><td><div class="row-actions"><button onclick="helmReleaseDetail('${e(item.name)}','${e(item.namespace)}','${e(item.chart)}')">管理</button><button onclick="helmUpgrade('${e(item.name)}','${e(item.namespace)}','${e(item.chart)}')">升级</button><button class="danger" onclick="helmDel('${e(item.name)}','${e(item.namespace)}')">卸载</button></div></td></tr>`).join('') || '<tr><td colspan="8" class="empty-state">没有匹配当前筛选条件的 Release</td></tr>'}</tbody></table>`;
  };

  window.helmReleaseDetail = async function(release, namespace, listedChart = '') {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card helm-release-card"><div class="manage-head"><div><div class="helm-release-title"><h2>${e(release)}</h2><span class="badge info">${e(namespace)}</span></div><p>Helm Release 生命周期</p></div><button class="close" type="button">×</button></div><div id="helmReleaseBody" class="helm-detail-loading">正在读取 Release…</div></div>`;
    document.body.append(overlay);
    overlay.querySelector('.close').onclick = () => overlay.remove();
    try {
      const detail = await api(`/api/helm-release?action=detail&${query(release, namespace)}`);
      renderDetail(overlay, release, namespace, listedChart, detail);
    } catch (cause) {
      overlay.querySelector('#helmReleaseBody').innerHTML = `<div class="empty-state">读取失败：${e(cause.message)}</div>`;
    }
  };

  function renderDetail(overlay, release, namespace, listedChart, detail) {
    const status = detail.status || {};
    const info = status.info || {};
    const chartMeta = status.chart?.metadata || {};
    const history = Array.isArray(detail.history) ? detail.history : [];
    const currentRevision = Number(status.version || history.reduce((max, item) => Math.max(max, Number(item.revision) || 0), 0));
    const chartLabel = listedChart || [chartMeta.name, chartMeta.version].filter(Boolean).join('-') || '—';
    const body = overlay.querySelector('#helmReleaseBody');
    body.className = '';
    body.innerHTML = `<div class="helm-release-tabs"><button class="on" data-helm-pane="overview">概览</button><button data-helm-pane="values">Values</button><button data-helm-pane="manifest">Manifest</button><button data-helm-pane="history">历史与回滚</button><button data-helm-pane="notes">Notes</button></div><section class="helm-release-pane" data-helm-content="overview"><div class="helm-release-overview"><div><span>状态</span><b>${statusBadge(info.status || status.status)}</b></div><div><span>Revision</span><b>${currentRevision || '—'}</b></div><div><span>Chart</span><b>${e(chartLabel)}</b></div><div><span>应用版本</span><b>${e(chartMeta.appVersion || status.app_version || '—')}</b></div><div><span>首次部署</span><b>${e(formatHelmTime(info.first_deployed))}</b></div><div><span>最后更新</span><b>${e(formatHelmTime(info.last_deployed))}</b></div><div><span>命名空间</span><b>${e(namespace)}</b></div><div><span>资源</span><b>${e((info.resources || '').trim() ? '已渲染' : '—')}</b></div></div><section class="section-box helm-release-description"><h4>状态说明</h4><p>${e(info.description || '—')}</p></section></section><section class="helm-release-pane hidden" data-helm-content="values"><div class="helm-values-tools"><div><button class="action-btn primary-action" data-values-mode="user">用户 Values</button><button class="action-btn" data-values-mode="all">全部 Values</button></div><button class="action-btn" id="helmValuesUpgrade">使用当前 Values 升级</button></div><textarea class="helm-code-editor" id="helmValuesText" readonly>${e(detail.values || '{}\n')}</textarea></section><section class="helm-release-pane hidden" data-helm-content="manifest"><textarea class="helm-code-editor" readonly>${e(detail.manifest || '# 没有渲染资源\n')}</textarea></section><section class="helm-release-pane hidden" data-helm-content="history"><div class="table-wrap"><table class="resource-table helm-history-table"><thead><tr><th>Revision</th><th>状态</th><th>Chart</th><th>应用版本</th><th>更新时间</th><th>描述</th><th>操作</th></tr></thead><tbody>${history.slice().sort((a,b) => Number(b.revision)-Number(a.revision)).map(item => `<tr><td class="${Number(item.revision) === currentRevision ? 'helm-revision-current' : ''}"><b>${e(item.revision)}</b>${Number(item.revision) === currentRevision ? '<br><small>当前</small>' : ''}</td><td>${statusBadge(item.status)}</td><td>${e(item.chart || '—')}</td><td>${e(item.app_version || '—')}</td><td>${e(item.updated || '—')}</td><td>${e(item.description || '—')}</td><td>${Number(item.revision) === currentRevision ? '—' : `<button class="action-btn" onclick="helmReleaseRollback('${e(release)}','${e(namespace)}',${Number(item.revision)})">回滚到此版本</button>`}</td></tr>`).join('') || '<tr><td colspan="7" class="empty-state">没有 Revision 历史</td></tr>'}</tbody></table></div></section><section class="helm-release-pane hidden" data-helm-content="notes"><textarea class="helm-code-editor" readonly>${e(detail.notes || '该 Chart 没有 NOTES。\n')}</textarea></section><div class="form-footer"><button class="action-btn" id="helmDetailRefresh">刷新</button><button class="action-btn primary-action" id="helmDetailUpgrade">升级 Release</button><button class="action-btn danger" id="helmDetailDelete">卸载</button><button class="action-btn close">关闭</button></div>`;
    body.querySelectorAll('[data-helm-pane]').forEach(button => button.onclick = () => {
      body.querySelectorAll('[data-helm-pane]').forEach(item => item.classList.toggle('on', item === button));
      body.querySelectorAll('[data-helm-content]').forEach(item => item.classList.toggle('hidden', item.dataset.helmContent !== button.dataset.helmPane));
    });
    body.querySelectorAll('[data-values-mode]').forEach(button => button.onclick = () => {
      body.querySelectorAll('[data-values-mode]').forEach(item => item.classList.toggle('primary-action', item === button));
      body.querySelector('#helmValuesText').value = button.dataset.valuesMode === 'all' ? detail.allValues || '{}\n' : detail.values || '{}\n';
    });
    body.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    body.querySelector('#helmValuesUpgrade').onclick = () => helmUpgrade(release, namespace, chartLabel, detail.values || '');
    body.querySelector('#helmDetailUpgrade').onclick = () => { overlay.classList.add('operation-context-parent'); helmUpgrade(release, namespace, chartLabel, detail.values || ''); };
    body.querySelector('#helmDetailRefresh').onclick = () => { overlay.remove(); helmReleaseDetail(release, namespace, listedChart); };
    body.querySelector('#helmDetailDelete').onclick = async () => { overlay.remove(); await helmDel(release, namespace); };
  }

  window.helmReleaseRollback = async function(release, namespace, revision) {
    if (!confirm(`确认将 ${namespace}/${release} 回滚到 Revision ${revision}？`)) return;
    try {
      await api('/api/helm-release', {method:'POST', body:JSON.stringify({action:'rollback', release, namespace, revision, wait:true, timeoutSeconds:180})});
      toast(`已回滚到 Revision ${revision}`);
      await helmLoad();
      document.querySelector('.helm-release-card')?.closest('.manage-modal')?.remove();
      helmReleaseDetail(release, namespace);
    } catch (cause) {
      toast(cause.message);
    }
  };

  window.helmUpgrade = function(release, namespace, currentChart = '', initialValues) {
    openHelmApply({release, namespace, currentChart, initialValues, install:false});
  };

  window.helmInstallFromRepository = function() {
    const namespaces = it('namespaces').map(item => item.metadata.name);
    openHelmApply({release:'demo-release', namespace:namespaces.includes('default') ? 'default' : namespaces[0] || 'default', currentChart:'', initialValues:'', install:true});
  };

  async function openHelmApply(options) {
    const requestCluster = currentClusterId;
    let repositories = [];
    try { repositories = await api('/api/helm-repos'); } catch (_) {}
    if (requestCluster !== currentClusterId) return;
    let values = options.initialValues;
    if (values === undefined && !options.install) {
      try { values = (await api(`/api/helm-release?action=values&${query(options.release, options.namespace)}`)).output || ''; } catch (_) { values = ''; }
      if (requestCluster !== currentClusterId) return;
    }
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card helm-upgrade-card"><div class="manage-head"><div><h2>${options.install ? '安装 Helm Chart' : `升级 ${e(options.release)}`}</h2><p>${options.install ? '仓库 Chart 或 OCI Chart' : `${e(options.namespace)} · 当前 ${e(options.currentChart || 'Chart')}`}</p></div><button class="close" type="button">×</button></div><div class="form-grid"><label>Release<input id="helmApplyRelease" value="${e(options.release)}" ${options.install ? '' : 'disabled'}></label><label>命名空间<select id="helmApplyNamespace" ${options.install ? '' : 'disabled'}>${it('namespaces').map(item => `<option value="${e(item.metadata.name)}" ${item.metadata.name === options.namespace ? 'selected' : ''}>${e(item.metadata.name)}</option>`).join('') || `<option>${e(options.namespace)}</option>`}</select></label><label>Chart 仓库<select id="helmApplyRepository"><option value="">直接填写 / OCI</option>${repositories.map(repo => `<option value="${e(repo.name)}">${e(repo.name)} · ${e(repo.url)}</option>`).join('')}</select></label><label>Chart 引用<input id="helmApplyChart" placeholder="bitnami/nginx 或 oci://registry/chart"></label><label>超时时间（秒）<input id="helmApplyTimeout" type="number" min="15" max="600" value="180"></label><label class="full">Values YAML<textarea id="helmApplyValues" class="helm-code-editor" spellcheck="false" placeholder="replicaCount: 2\nimage:\n  tag: latest">${e(values || '')}</textarea></label></div><div class="helm-option-grid"><label><input id="helmApplyWait" type="checkbox" checked> 等待资源就绪</label><label><input id="helmApplyAtomic" type="checkbox"> 失败自动回滚</label><label><input id="helmApplyReuse" type="checkbox" ${options.install ? 'disabled' : ''}> 合并上次 Values</label><label><input id="helmApplyReset" type="checkbox" ${options.install ? 'disabled' : ''}> 重置 Chart 默认值</label></div><div id="helmApplyError" class="form-error hidden"></div><pre id="helmApplyOutput" class="helm-operation-output hidden"></pre><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="helmApplySave" type="button">${options.install ? '校验并安装' : '校验并升级'}</button></div></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    const reuse = overlay.querySelector('#helmApplyReuse'), reset = overlay.querySelector('#helmApplyReset');
    reuse.onchange = () => { if (reuse.checked) reset.checked = false; };
    reset.onchange = () => { if (reset.checked) reuse.checked = false; };
    overlay.querySelector('#helmApplySave').onclick = async () => {
      const button = overlay.querySelector('#helmApplySave');
      const error = overlay.querySelector('#helmApplyError');
      const output = overlay.querySelector('#helmApplyOutput');
      const repository = overlay.querySelector('#helmApplyRepository').value;
      const rawChart = overlay.querySelector('#helmApplyChart').value.trim();
      const chart = repository && rawChart && !rawChart.includes('/') ? `${repository}/${rawChart}` : rawChart;
      if (!chart) { error.textContent = '请选择仓库并填写 Chart，或填写 OCI Chart 地址'; error.classList.remove('hidden'); return; }
      const request = {action:options.install ? 'install' : 'upgrade', release:overlay.querySelector('#helmApplyRelease').value.trim(), namespace:overlay.querySelector('#helmApplyNamespace').value, chart, valuesYaml:overlay.querySelector('#helmApplyValues').value, timeoutSeconds:+overlay.querySelector('#helmApplyTimeout').value, wait:overlay.querySelector('#helmApplyWait').checked, atomic:overlay.querySelector('#helmApplyAtomic').checked, reuseValues:reuse.checked, resetValues:reset.checked};
      button.disabled = true;
      button.textContent = options.install ? '正在安装…' : '正在升级…';
      error.classList.add('hidden');
      try {
        const result = await api('/api/helm-release', {method:'POST', body:JSON.stringify(request)});
        output.textContent = result.output || '操作完成';
        output.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '完成';
        button.onclick = () => overlay.remove();
        await helmLoad();
        toast(options.install ? 'Helm Release 已安装' : 'Helm Release 已升级');
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = options.install ? '校验并安装' : '校验并升级';
      }
    };
  }

  function formatHelmTime(value) {
    if (!value) return '—';
    if (typeof value === 'string') return value.replace('T',' ').replace('Z','');
    if (value.seconds) return new Date(Number(value.seconds) * 1000).toLocaleString();
    return String(value);
  }
})();
