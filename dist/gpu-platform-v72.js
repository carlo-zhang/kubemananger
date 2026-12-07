/* GPU identity derived from real Kubernetes labels and resource requests. */
(() => {
  const escapeText = value => typeof e === 'function' ? e(String(value ?? '')) : String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

  function configuration() {
    const settings = window.kubemanagerBrandingSettings || {};
    let rules = Array.isArray(settings.gpuLabelRules) ? settings.gpuLabelRules.map(rule => ({
      type:String(rule.type || '').trim(), labelKey:String(rule.labelKey || '').trim(),
      labelValue:String(rule.labelValue || '').trim(), resourceKey:String(rule.resourceKey || '').trim()
    })).filter(rule => rule.type && rule.labelKey && rule.labelValue) : [];
    if (!rules.length) {
      const key = String(settings.gpuLabelKey || 'gpu-mode').trim() || 'gpu-mode';
      rules = String(settings.gpuLabelValues || 'nvidia-gpu:NVIDIA GPU').split(/\r?\n/).map(line => {
      const split = line.indexOf(':');
      const value = (split < 0 ? line : line.slice(0, split)).trim();
      const label = (split < 0 ? line : line.slice(split + 1)).trim();
        if (!value) return null;
        const marker = `${label} ${value}`;
        const resourceKey = /nvidia/i.test(marker) ? 'nvidia.com/gpu' : /amd/i.test(marker) ? 'amd.com/gpu' : /intel/i.test(marker) ? 'gpu.intel.com/i915' : '';
        return {type:label || value, labelKey:key, labelValue:value, resourceKey};
      }).filter(Boolean);
    }
    return {rules};
  }

  function nodeGPU(node) {
    const config = configuration();
    const labels = node?.metadata?.labels || {};
    const rule = config.rules.find(item => String(labels[item.labelKey] ?? '') === item.labelValue);
    if (!rule) return null;
    return {key:rule.labelKey, value:rule.labelValue, label:rule.type, resourceKey:rule.resourceKey};
  }

  function nodeByName(name) {
    return (typeof it === 'function' ? it('nodes') : []).find(node => node.metadata?.name === name);
  }

  window.kubemanagerGPUResourceOptions = function() {
    const options = new Map();
    (typeof it === 'function' ? it('nodes') : []).forEach(node => {
      Object.entries(node.status?.allocatable || {}).forEach(([key, value]) => {
        if (/gpu|mig/i.test(key) && key.includes('/') && Number(value) > 0) {
          options.set(key, configuration().rules.find(rule => rule.resourceKey === key)?.type || key);
        }
      });
      const detected = nodeGPU(node);
      if (detected?.resourceKey) options.set(detected.resourceKey, detected.label);
    });
    return [...options].map(([key, label]) => ({key, label}));
  };

  function containerGPU(resource) {
    const spec = resource?.kind === 'Pod' || currentKind() === 'pods' ? resource?.spec : resource?.spec?.template?.spec;
    const configured = new Set(configuration().rules.map(rule => rule.resourceKey).filter(Boolean));
    let count = 0;
    const keys = new Set();
    [...(spec?.initContainers || []), ...(spec?.containers || [])].forEach(container => {
      const resources = {...(container.resources?.requests || {}), ...(container.resources?.limits || {})};
      Object.entries(resources).forEach(([key, value]) => {
        if (!(configured.has(key) || key.toLowerCase().includes('gpu'))) return;
        const parsed = Number(value);
        if (Number.isFinite(parsed) && parsed > 0) { count += parsed; keys.add(key); }
      });
    });
    return {count, keys:[...keys]};
  }

  function currentKind() {
    return typeof workloadKind === 'undefined' ? '' : String(workloadKind || '');
  }

  function workloadGPU(resource) {
    const config = configuration();
    const spec = currentKind() === 'pods' ? resource?.spec : resource?.spec?.template?.spec;
    const values = new Map();
    config.rules.forEach(rule => {
      if (String(spec?.nodeSelector?.[rule.labelKey] ?? '') === rule.labelValue) values.set(`${rule.labelKey}\u0000${rule.labelValue}`, {label:rule.type, key:rule.labelKey, value:rule.labelValue});
    });
    const demand = containerGPU(resource);
    const count = demand.count;
    if (!values.size && !count) return null;
    const matched = [...values.values()];
    const label = matched.map(item => item.label).join(' / ') || demand.keys.map(key => config.rules.find(rule => rule.resourceKey === key)?.type || key).join(' / ') || 'GPU';
    const selectors = matched.map(item => `${item.key}=${item.value}`).join(' · ');
    return {label, count, title: `${selectors}${count ? `${selectors ? ' · ' : ''}请求 ${count}` : ''}`};
  }

  function chip(gpu, extraClass = '') {
    return `<span class="gpu-type-chip-v72 ${extraClass}" title="${escapeText(gpu.title || `${gpu.key}=${gpu.value}`)}"><i></i>${escapeText(gpu.label)}${gpu.count ? `<b>${escapeText(gpu.count)}</b>` : ''}</span>`;
  }

  function enhanceNodes(root = document) {
    root.querySelectorAll?.('.node-management-table tbody tr').forEach(row => {
      const name = row.querySelector('.resource-name b')?.textContent?.trim();
      const cell = row.querySelector('.resource-name');
      if (!name || !cell || cell.querySelector('.gpu-type-chip-v72')) return;
      const gpu = nodeGPU(nodeByName(name));
      if (gpu) cell.insertAdjacentHTML('beforeend', chip({...gpu, title:`${gpu.key}=${gpu.value}`}, 'node-gpu-chip-v72'));
    });
    root.querySelectorAll?.('.node-detail-card').forEach(card => {
      if (card.querySelector('.gpu-node-detail-v72')) return;
      const name = card.querySelector('.manage-head h2')?.textContent?.trim();
      const gpu = nodeGPU(nodeByName(name));
      const copy = card.querySelector('.manage-head>div');
      if (gpu && copy) copy.insertAdjacentHTML('beforeend', `<div class="gpu-node-detail-v72">${chip({...gpu, title:`${gpu.key}=${gpu.value}`})}<code>${escapeText(gpu.key)}=${escapeText(gpu.value)}</code></div>`);
    });
  }

  function enhanceWorkloads(root = document) {
    root.querySelectorAll?.('.workload-dense-table tbody tr').forEach(row => {
      const button = row.querySelector('.workload-name-button');
      if (!button || button.querySelector('.gpu-type-chip-v72')) return;
      const name = button.querySelector('b')?.textContent?.trim();
      const namespace = row.querySelector('.workload-namespace-cell')?.textContent?.trim() || 'default';
      const kind = currentKind();
      const resource = (typeof it === 'function' && kind ? it(kind) : []).find(item => item.metadata?.name === name && (typeof ns === 'function' ? ns(item) : item.metadata?.namespace || 'default') === namespace);
      const gpu = workloadGPU(resource);
      if (gpu) button.insertAdjacentHTML('beforeend', chip(gpu, 'workload-gpu-chip-v72'));
    });
  }

  function serviceGPU(namespace, name) {
    const service = (typeof it === 'function' ? it('services') : []).find(item => item.metadata?.name === name && (typeof ns === 'function' ? ns(item) : item.metadata?.namespace || 'default') === namespace);
    const selector = Object.entries(service?.spec?.selector || {});
    if (!selector.length) return [];
    const types = new Map();
    (typeof it === 'function' ? it('pods') : []).filter(pod => (typeof ns === 'function' ? ns(pod) : pod.metadata?.namespace || 'default') === namespace && selector.every(([key, value]) => pod.metadata?.labels?.[key] === value)).forEach(pod => {
      const demand = containerGPU(pod);
      demand.keys.forEach(key => {
        const rule = configuration().rules.find(item => item.resourceKey === key);
        types.set(key, {label:rule?.type || key, key, value:`请求 ${demand.count}`});
      });
    });
    return [...types.values()];
  }

  const previousPortForward = window.servicePortForward;
  if (typeof previousPortForward === 'function') window.servicePortForward = function(namespace, name) {
    const result = previousPortForward(namespace, name);
    const card = [...document.querySelectorAll('.port-forward-card')].at(-1);
    const setup = card?.querySelector('#portForwardSetup');
    const types = serviceGPU(namespace, name);
    if (setup && types.length && !setup.querySelector('.port-forward-gpu-v72')) setup.insertAdjacentHTML('afterbegin', `<div class="port-forward-gpu-v72"><span>后端 GPU 需求</span><div>${types.map(gpu => chip({...gpu, title:`${gpu.key} · ${gpu.value}`})).join('')}</div></div>`);
    return result;
  };

  function enhance(root = document) {
    enhanceNodes(root);
    enhanceWorkloads(root);
  }

  let pending = false;
  new MutationObserver(records => {
    if (pending || !records.some(record => record.addedNodes.length)) return;
    pending = true;
    queueMicrotask(() => { pending = false; enhance(); });
  }).observe(document.body, {childList:true, subtree:true});
  document.addEventListener('kubemanager:brandingchange', () => {
    document.querySelectorAll('.gpu-type-chip-v72,.gpu-node-detail-v72').forEach(node => node.remove());
    requestAnimationFrame(() => enhance());
  });
  enhance();
})();
