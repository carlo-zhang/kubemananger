(() => {
  const originalEdit = window.workloadFormEditV9;
  if (!originalEdit) return;

  window.workloadFormEditV9 = function(key, namespace, name) {
    const resource = it(key).find(item => ns(item) === namespace && item.metadata.name === name);
    originalEdit(key, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    if (!overlay || !resource) return;

    const selector = overlay.querySelector('#uContainer');
    const containers = resource.spec?.template?.spec?.containers || [];
    const fields = {
      image: overlay.querySelector('#uImage'), pull: overlay.querySelector('#uPull'),
      cpuReq: overlay.querySelector('#uCpuReq'), cpuLim: overlay.querySelector('#uCpuLim'),
      memReq: overlay.querySelector('#uMemReq'), memLim: overlay.querySelector('#uMemLim')
    };
    const showContainer = () => {
      const container = containers[Number(selector?.value) || 0] || {}, resources = container.resources || {};
      fields.image.value = container.image || '';
      fields.pull.value = container.imagePullPolicy || 'IfNotPresent';
      fields.cpuReq.value = resources.requests?.cpu || '';
      fields.cpuLim.value = resources.limits?.cpu || '';
      fields.memReq.value = resources.requests?.memory || '';
      fields.memLim.value = resources.limits?.memory || '';
      updateSummary();
    };

    const summary = document.createElement('div');
    summary.className = 'update-summary';
    overlay.querySelector('.form-error')?.before(summary);
    const updateSummary = () => {
      const selected = containers[Number(selector?.value) || 0]?.name || 'container';
      const strategy = overlay.querySelector('#uStrategy')?.value || '—';
      const replicas = overlay.querySelector('#uReplicas')?.value;
      const node = [overlay.querySelector('#uNodeKey')?.value, overlay.querySelector('#uNodeValue')?.value].filter(Boolean).join('=') || '不指定';
      const limits = [fields.cpuLim?.value && `CPU ${fields.cpuLim.value}`, fields.memLim?.value && `内存 ${fields.memLim.value}`].filter(Boolean).join(' · ') || '不设置';
      summary.innerHTML = `<b>本次更新摘要</b><span>容器 ${e(selected)}</span>${replicas !== undefined ? `<span>副本 ${e(replicas)}</span>` : ''}<span>策略 ${e(strategy)}</span><span>节点 ${e(node)}</span><span>Limit ${e(limits)}</span>`;
    };
    selector?.addEventListener('change', showContainer);
    overlay.querySelectorAll('input,select,textarea').forEach(field => field.addEventListener('input', updateSummary));

    // The older form starts from the live object and merges metadata. Temporarily
    // reduce that source to selector labels while its synchronous clone is made,
    // then restore the in-memory cache. This makes removed labels/annotations
    // disappear from the submitted manifest while preserving selector labels.
    overlay.querySelector('.ok')?.addEventListener('click', () => {
      const templateMeta = resource.spec.template.metadata || (resource.spec.template.metadata = {});
      const oldLabels = templateMeta.labels, oldAnnotations = templateMeta.annotations;
      templateMeta.labels = { ...(resource.spec.selector?.matchLabels || {}) };
      templateMeta.annotations = {};
      queueMicrotask(() => { templateMeta.labels = oldLabels; templateMeta.annotations = oldAnnotations; });
    }, true);

    const note = overlay.querySelector('.immutable-note');
    if (note) note.textContent += ' Pod 标签与注解以当前表单为准，删除某一行会移除对应配置；Selector 标签会自动保留。';
    showContainer();
  };
})();
