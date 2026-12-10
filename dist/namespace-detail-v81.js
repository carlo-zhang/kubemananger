/* v81: namespace detail modal.
   - Split labels and annotations into two independent editors with add/remove.
   - Save changes back to the Namespace object via /api/apply.
   - Fix the "正在读取命名空间策略…" hint that never stopped loading. */
(() => {
  const e = window.e || (value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c])));

  const metaBlock = (id, title) => `
          <section class="section-box config-meta-section namespace-meta-v81">
            <div class="container-head"><h4>${title}</h4><button class="action-btn config-meta-add" type="button">＋ 添加</button></div>
            <div id="${id}" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div>
          </section>`;

  window.namespaceDetail = async function (name) {
    const namespace = (window.it ? it('namespaces') : []).find(x => x.metadata && x.metadata.name === name);
    if (!namespace) return window.toast && toast('命名空间已不存在');

    const inNS = x => (window.ns ? ns(x) : x?.metadata?.namespace) === name;
    const items = key => (window.it ? it(key) : []) || [];
    const pods = items('pods').filter(inNS);
    const workloads = [['deployments', 'Deployment'], ['statefulsets', 'StatefulSet'], ['daemonsets', 'DaemonSet']]
      .flatMap(([key, title]) => items(key).filter(inNS).map(x => ({ key, title, name: x.metadata.name, status: x.status })));
    const services = items('services').filter(inNS);

    const m = document.createElement('div');
    m.className = 'manage-modal';
    m.innerHTML = `<div class="manage-card namespace-detail-card namespace-detail-v81">
      <div class="manage-head"><div><h2>命名空间 · ${e(name)}</h2><p>资源概况、配额和默认限制</p></div><button class="close" type="button">×</button></div>
      <div class="detail-metrics">
        <div><span>状态</span><b>${e(namespace.status?.phase || 'Unknown')}</b></div>
        <div><span>Pods</span><b>${pods.length}</b></div>
        <div><span>工作负载</span><b>${workloads.length}</b></div>
        <div><span>Service</span><b>${services.length}</b></div>
      </div>
      <section class="section-box">
        <div class="container-head"><div><h4>ResourceQuota 与 LimitRange</h4><small id="namespacePolicyStatusV81">正在读取命名空间策略…</small></div><button class="action-btn" id="createNamespacePolicy">＋ 创建策略</button></div>
        <div id="namespacePolicies" class="namespace-policies"><div class="empty-state">加载中…</div></div>
      </section>
      <h4 class="namespace-meta-heading-v81">元数据</h4>
      <div class="namespace-meta-grid-v81">
        ${metaBlock('namespaceLabelsV81', '标签')}
        ${metaBlock('namespaceAnnotationsV81', '注解')}
      </div>
      <div class="form-footer">
        <button class="action-btn" onclick="yaml('namespace','default','${e(name)}')">修改 YAML</button>
        <button class="action-btn primary-action" id="saveNamespaceMetaV81" type="button">保存元数据</button>
        <button class="action-btn close" type="button">关闭</button>
      </div>
      <div class="form-error namespace-meta-error-v81 hidden"></div>
    </div>`;
    document.body.append(m);
    m.querySelectorAll('.close').forEach(x => x.onclick = () => m.remove());

    const labels = window.configMetadataEditor(m.querySelector('#namespaceLabelsV81'), namespace.metadata.labels || {}, '标签');
    const annotations = window.configMetadataEditor(m.querySelector('#namespaceAnnotationsV81'), namespace.metadata.annotations || {}, '注解');

    const status = m.querySelector('#namespacePolicyStatusV81');
    const loadPolicies = async () => {
      const box = m.querySelector('#namespacePolicies');
      if (!box) return;
      status.textContent = '正在读取命名空间策略…';
      try {
        const [quotas, limits] = await Promise.all([
          api(`/api/custom?resource=resourcequotas&namespace=${encodeURIComponent(name)}`).catch(() => ({ items: [] })),
          api(`/api/custom?resource=limitranges&namespace=${encodeURIComponent(name)}`).catch(() => ({ items: [] }))
        ]);
        const collected = [
          ...(quotas.items || []).map(x => ({ type: 'ResourceQuota', kind: 'resourcequota', x })),
          ...(limits.items || []).map(x => ({ type: 'LimitRange', kind: 'limitrange', x }))
        ];
        status.textContent = collected.length ? `已配置 ${collected.length} 项策略` : '尚未配置策略';
        box.innerHTML = collected.map(item => `<button onclick="yaml('${item.kind}','${e(name)}','${e(item.x.metadata.name)}')"><span>${item.type}</span><b>${e(item.x.metadata.name)}</b><small>${item.type === 'ResourceQuota'
          ? Object.entries(item.x.spec?.hard || {}).map(([k, v]) => `${k}=${v}`).join(', ')
          : (item.x.spec?.limits || []).map(x => x.type).join(', ')}</small></button>`).join('')
          || '<div class="empty-state">尚未配置 ResourceQuota 或 LimitRange</div>';
      } catch (cause) {
        status.textContent = '策略读取失败';
        box.innerHTML = `<div class="empty-state">策略读取失败：${e(cause.message)}</div>`;
      }
    };
    m.querySelector('#createNamespacePolicy').onclick = () => window.namespacePolicyWizard && window.namespacePolicyWizard(name, loadPolicies);
    loadPolicies();

    const showError = cause => {
      const el = m.querySelector('.namespace-meta-error-v81');
      if (!el) return;
      el.textContent = cause?.message || String(cause);
      el.classList.remove('hidden');
    };
    m.querySelector('#saveNamespaceMetaV81').onclick = async event => {
      const button = event.currentTarget;
      const error = m.querySelector('.namespace-meta-error-v81');
      error.classList.add('hidden');
      button.disabled = true;
      try {
        const labelValues = labels.read();
        const annotationValues = annotations.read();
        const payload = {
          apiVersion: 'v1', kind: 'Namespace',
          metadata: { name, labels: labelValues, annotations: annotationValues }
        };
        await api('/api/apply', { method: 'POST', headers: { 'Content-Type': 'text/yaml' }, body: JSON.stringify(payload) });
        m.remove();
        window.toast && toast('命名空间元数据已保存');
        if (window.load) await window.load(false);
      } catch (cause) {
        showError(cause);
      } finally {
        button.disabled = false;
      }
    };
  };
})();
