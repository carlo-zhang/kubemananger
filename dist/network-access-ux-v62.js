/* Compact RBAC resource picker and custom verb editor. */
(() => {
  const escape = value => typeof e === 'function' ? e(value) : String(value || '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
  const common = [
    ['', 'pods', 'Pod', true], ['', 'pods/log', 'Pod 日志', true], ['', 'pods/exec', 'Pod 终端', true],
    ['', 'services', 'Service', true], ['', 'endpoints', 'Endpoints', true], ['', 'configmaps', 'ConfigMap', true],
    ['', 'secrets', 'Secret', true], ['', 'persistentvolumeclaims', 'PVC', true], ['', 'serviceaccounts', 'ServiceAccount', true],
    ['', 'events', 'Event', true], ['', 'namespaces', 'Namespace', false], ['', 'nodes', 'Node', false],
    ['', 'persistentvolumes', 'PV', false], ['apps', 'deployments', 'Deployment', true],
    ['apps', 'statefulsets', 'StatefulSet', true], ['apps', 'daemonsets', 'DaemonSet', true],
    ['apps', 'replicasets', 'ReplicaSet', true], ['batch', 'jobs', 'Job', true], ['batch', 'cronjobs', 'CronJob', true],
    ['networking.k8s.io', 'ingresses', 'Ingress', true], ['networking.k8s.io', 'networkpolicies', 'NetworkPolicy', true],
    ['rbac.authorization.k8s.io', 'roles', 'Role', true], ['rbac.authorization.k8s.io', 'rolebindings', 'RoleBinding', true],
    ['rbac.authorization.k8s.io', 'clusterroles', 'ClusterRole', false],
    ['rbac.authorization.k8s.io', 'clusterrolebindings', 'ClusterRoleBinding', false],
    ['storage.k8s.io', 'storageclasses', 'StorageClass', false]
  ];
  const splitIdentity = value => {
    const slash = value.indexOf('/');
    return {group: value.slice(0, slash) === 'core' ? '' : value.slice(0, slash), resource: value.slice(slash + 1)};
  };

  function enhanceRule(row) {
    if (row.dataset.multiResourceReady === 'true') return;
    const resourceInput = row.querySelector('[data-rule$=":resources"]');
    const groupInput = row.querySelector('[data-rule$=":apiGroups"]');
    const discovery = row.closest('.rbac-form-card')?.querySelector('#rbacDiscoveredResources');
    if (!resourceInput || !groupInput || !discovery) return;
    const index = resourceInput.dataset.rule.split(':')[0];
    const clusterScope = Boolean(row.closest('.rbac-form-card')?.querySelector('.manage-head h2')?.textContent.includes('ClusterRole'));
    const catalog = new Map();
    common.filter(item => clusterScope || item[3]).forEach(([group, resource, label]) => {
      const value = `${group || 'core'}/${resource}`;
      catalog.set(value, {value, group, resource, label});
    });
    [...discovery.querySelectorAll('option')].forEach(option => {
      if (!option.value || catalog.has(option.value)) return;
      const {group, resource} = splitIdentity(option.value);
      catalog.set(option.value, {value: option.value, group, resource, label: option.label?.split(' · ')[0] || resource});
    });
    const options = [...catalog.values()];
    const field = document.createElement('div');
    field.className = 'rbac-resource-multi full';
    field.innerHTML = `<div class="rbac-resource-picker-head"><span>选择资源</span><small>同一规则使用同一 API Group</small></div><input type="search" class="rbac-resource-search" placeholder="搜索 Pod、Deployment 或 API Group" aria-label="搜索 Kubernetes 资源"><div class="rbac-resource-options" role="group" aria-label="可选 Kubernetes 资源">${options.map(option => `<label data-resource-search="${escape(`${option.label} ${option.value}`.toLowerCase())}"><input type="checkbox" value="${escape(option.value)}"><span>${escape(option.label)}</span><small>${escape(option.value)}</small></label>`).join('')}</div><small class="rbac-resource-custom-hint">其他资源可在下方“已选资源 / 自定义输入”填写。</small>`;
    resourceInput.closest('label')?.before(field);
    const search = field.querySelector('.rbac-resource-search');
    const checkboxes = [...field.querySelectorAll('.rbac-resource-options input')];
    const sync = () => {
      const group = groupInput.value.trim().split(',')[0] || '';
      const resources = new Set(resourceInput.value.split(',').map(value => value.trim()).filter(Boolean));
      checkboxes.forEach(input => {
        const item = splitIdentity(input.value);
        input.checked = group === item.group && resources.has(item.resource);
      });
    };
    search.oninput = () => {
      const term = search.value.trim().toLowerCase();
      field.querySelectorAll('.rbac-resource-options label').forEach(label => {
        label.hidden = Boolean(term && !label.dataset.resourceSearch.includes(term));
      });
    };
    field.querySelector('.rbac-resource-options').onchange = event => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement)) return;
      const item = splitIdentity(input.value);
      const resources = resourceInput.value.split(',').map(value => value.trim()).filter(Boolean);
      const currentGroup = groupInput.value.trim().split(',')[0] || '';
      if (input.checked && resources.length && currentGroup !== item.group) {
        input.checked = false;
        toast('不同 API Group 请添加另一条规则');
        return;
      }
      const next = input.checked ? [...new Set([...resources, item.resource])] : resources.filter(value => value !== item.resource);
      if (input.checked && !resources.length) groupInput.value = item.group;
      resourceInput.value = next.join(', ');
      groupInput.dispatchEvent(new Event('input', {bubbles: true}));
      resourceInput.dispatchEvent(new Event('input', {bubbles: true}));
      sync();
    };
    resourceInput.addEventListener('input', sync);
    groupInput.addEventListener('input', sync);
    sync();

    const verbGrid = row.querySelector('.rbac-verb-grid');
    if (verbGrid) {
      const custom = document.createElement('div');
      custom.className = 'rbac-custom-verb';
      custom.innerHTML = '<input placeholder="自定义动作，例如 approve" aria-label="自定义 RBAC 动作"><button type="button">＋ 添加</button>';
      verbGrid.after(custom);
      custom.querySelector('button').onclick = () => {
        const value = custom.querySelector('input').value.trim().toLowerCase();
        if (!value || !/^[a-z][a-z0-9-]*$/.test(value)) return toast('自定义动作格式无效');
        if ([...verbGrid.querySelectorAll('input')].some(input => input.value === value)) return toast('该动作已存在');
        const label = document.createElement('label');
        label.className = 'custom';
        label.innerHTML = `<input type="checkbox" data-rule-verb="${index}" value="${escape(value)}" checked> ${escape(value)}`;
        verbGrid.append(label);
        label.querySelector('input')?.dispatchEvent(new Event('change', {bubbles: true}));
        custom.querySelector('input').value = '';
      };
    }
    row.dataset.multiResourceReady = 'true';
  }

  function enhance(root = document) { root.querySelectorAll?.('.rbac-rule-edit').forEach(enhanceRule); }
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; enhance(); });
  }).observe(document.body, {childList: true, subtree: true});
  enhance();
})();
