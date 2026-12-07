/* Platform-wide destructive confirmation, detail actions and compact row menus. */
(() => {
  const clusterScopedKinds = new Set([
    'namespace', 'namespaces', 'node', 'nodes', 'pv', 'persistentvolume', 'persistentvolumes',
    'storageclass', 'storageclasses', 'storageclass.storage.k8s.io', 'storageclasses.storage.k8s.io',
    'crd', 'customresourcedefinition', 'customresourcedefinitions',
    'customresourcedefinition.apiextensions.k8s.io', 'customresourcedefinitions.apiextensions.k8s.io',
    'ingressclass.networking.k8s.io', 'ingressclasses.networking.k8s.io',
    'gatewayclass.gateway.networking.k8s.io', 'gatewayclasses.gateway.networking.k8s.io',
    'validatingwebhookconfiguration.admissionregistration.k8s.io',
    'validatingwebhookconfigurations.admissionregistration.k8s.io',
    'mutatingwebhookconfiguration.admissionregistration.k8s.io',
    'mutatingwebhookconfigurations.admissionregistration.k8s.io',
    'clusterrole', 'clusterroles', 'clusterrolebinding', 'clusterrolebindings',
    'priorityclass', 'priorityclasses', 'runtimeclass', 'runtimeclasses',
    'volumeattachment', 'volumeattachments', 'csidriver', 'csidrivers', 'csinode', 'csinodes',
    'apiservice', 'apiservices'
  ]);
  const protectedNamespaces = new Set(['default', 'kube-system', 'kube-public', 'kube-node-lease', 'kubemanager-system']);
  const kindTitles = {
    deployment: 'Deployment', statefulset: 'StatefulSet', daemonset: 'DaemonSet', replicaset: 'ReplicaSet',
    job: 'Job', cronjob: 'CronJob', pod: 'Pod', service: 'Service', ingress: 'Ingress',
    'gateway.gateway.networking.k8s.io': 'Gateway', 'httproute.gateway.networking.k8s.io': 'HTTPRoute',
    'gatewayclass.gateway.networking.k8s.io': 'GatewayClass', 'ingressclass.networking.k8s.io': 'IngressClass',
    configmap: 'ConfigMap', secret: 'Secret', pvc: 'PVC', pv: 'PV', storageclass: 'StorageClass',
    namespace: 'Namespace', crd: 'CustomResourceDefinition', hpa: 'HorizontalPodAutoscaler',
    'validatingwebhookconfiguration.admissionregistration.k8s.io': 'ValidatingWebhookConfiguration',
    'mutatingwebhookconfiguration.admissionregistration.k8s.io': 'MutatingWebhookConfiguration'
  };

  const isClusterScoped = kind => clusterScopedKinds.has(String(kind || '').toLowerCase());
  const isClusterScopedCR = kind => {
    try {
      const normalized = String(kind || '').toLowerCase();
      return it('customresourcedefinitions.apiextensions.k8s.io').some(crd => {
        const resource = `${crd.spec?.names?.plural || ''}.${crd.spec?.group || ''}`.toLowerCase();
        return crd.spec?.scope === 'Cluster' && (normalized === resource || normalized === String(crd.metadata?.name || '').toLowerCase());
      });
    } catch (_) {
      return false;
    }
  };
  const resourceTitle = kind => kindTitles[String(kind || '').toLowerCase()] || kind || 'Kubernetes 资源';
  const removeOverlay = overlay => overlay?.remove();

  function dismissOnBackdrop(overlay) {
    if (!overlay || overlay.dataset.platformBackdrop === 'true') return;
    overlay.dataset.platformBackdrop = 'true';
    overlay.addEventListener('mousedown', event => {
      if (event.target === overlay) overlay.remove();
    });
  }

  function warningFor(kind) {
    const normalized = String(kind || '').toLowerCase();
    if (normalized === 'namespace') return '删除命名空间会级联删除其中的工作负载、服务、配置和存储声明。';
    if (normalized === 'crd' || normalized.includes('customresourcedefinition')) return '删除 CRD 会同时删除该类型的全部自定义资源，请先确认数据已备份。';
    if (normalized === 'pv' || normalized === 'persistentvolume') return '删除 PV 可能影响绑定的 PVC 和后端数据，请确认回收策略。';
    if (normalized === 'secret') return '删除 Secret 可能导致引用它的 Pod、TLS 或镜像拉取立即失败。';
    return '删除后无法从平台恢复，请确认名称、作用域和依赖关系。';
  }

  window.openPlatformTypedConfirm = function(options) {
    const name = String(options.name || '');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal platform-confirm-overlay';
    overlay.innerHTML = `<div class="manage-card platform-confirm-card"><div class="manage-head"><div><h2>${e(options.title || '确认删除')}</h2><p>${e(options.context || name)}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="platform-destructive-warning"><b>${e(options.heading || '此操作不可撤销')}</b><span>${e(options.warning || '请确认操作对象。')}</span></div><label class="platform-confirm-name">输入 <code>${e(name)}</code> 以确认<input id="platformConfirmName" autocomplete="off" spellcheck="false" placeholder="${e(name)}"></label><div id="platformConfirmError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger platform-confirm-submit" type="button" disabled>${e(options.submitLabel || '确认删除')}</button></div></div>`;
    document.body.append(overlay);
    dismissOnBackdrop(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    const input = overlay.querySelector('#platformConfirmName');
    const submit = overlay.querySelector('.platform-confirm-submit');
    const error = overlay.querySelector('#platformConfirmError');
    input.oninput = () => { submit.disabled = input.value !== name; };
    input.onkeydown = event => { if (event.key === 'Enter' && !submit.disabled) submit.click(); };
    submit.onclick = async () => {
      submit.disabled = true;
      submit.textContent = options.busyLabel || '正在删除…';
      error.classList.add('hidden');
      try {
        await options.execute();
        try {
          await options.onSuccess?.();
        } catch (refreshError) {
          overlay.remove();
          toast(`操作已完成，但页面刷新失败：${refreshError.message || refreshError}`);
          return;
        }
        overlay.remove();
        if (options.successText) toast(options.successText);
      } catch (cause) {
        error.textContent = cause.message || String(cause);
        error.classList.remove('hidden');
        submit.disabled = false;
        submit.textContent = options.submitLabel || '确认删除';
      }
    };
    requestAnimationFrame(() => input.focus());
    return overlay;
  };

  function typedResourceDelete(kind, namespace, name, options = {}) {
    if (String(kind).toLowerCase() === 'namespace' && protectedNamespaces.has(name)) {
      toast(`系统命名空间 ${name} 不允许从平台删除`);
      return null;
    }
    const clusterScoped = isClusterScoped(kind) || isClusterScopedCR(kind) || namespace === '';
    const requestNamespace = clusterScoped ? '' : (namespace || 'default');
    const scope = clusterScoped ? '集群级资源' : (namespace || 'default');
    const contextParent = document.activeElement?.closest?.('.manage-modal')
      || [...document.querySelectorAll('.manage-modal.operation-context-parent')].at(-1)
      || null;
    return openPlatformTypedConfirm({
      title: `删除 ${resourceTitle(kind)}`,
      context: `${scope} / ${name}`,
      name,
      warning: options.warning || warningFor(kind),
      execute: () => api(`/api/resource?kind=${encodeURIComponent(kind)}&namespace=${encodeURIComponent(requestNamespace)}&name=${encodeURIComponent(name)}`, {method: 'DELETE'}),
      onSuccess: async () => {
        // The resource no longer exists, so this is the one child operation
        // that must also close the detail/management context underneath it.
        contextParent?.remove();
        if (options.reload !== false) await load(false);
        await options.onSuccess?.();
      },
      successText: options.successText === undefined ? `${resourceTitle(kind)} 删除请求已提交` : options.successText
    });
  }

  window.openTypedDelete = typedResourceDelete;
  del = function(kind, namespace, name) { return typedResourceDelete(kind, namespace, name); };

  window.deleteReplicaSet = function(namespace, name) {
    const resource = [...it('replicasets'), ...it('replicasets.apps')].find(item => ns(item) === namespace && item.metadata?.name === name);
    const owner = (resource?.metadata?.ownerReferences || []).find(item => item.kind === 'Deployment');
    return typedResourceDelete('replicaset', namespace, name, {
      warning: owner
        ? `此 ReplicaSet 由 Deployment/${owner.name} 管理，删除后可能被自动重建。`
        : '删除 ReplicaSet 后无法从平台恢复。'
    });
  };

  const previousRunWorkloadBatch = window.runWorkloadBatch;
  if (typeof previousRunWorkloadBatch === 'function') window.runWorkloadBatch = function(action, button) {
    if (action !== 'delete') return previousRunWorkloadBatch(action, button);
    const apiKinds = {
      deployments: 'deployment', statefulsets: 'statefulset', daemonsets: 'daemonset',
      'jobs.batch': 'job', 'cronjobs.batch': 'cronjob', replicasets: 'replicaset',
      'replicasets.apps': 'replicaset'
    };
    const selected = [...(window.workloadBatchSelection || [])].map(id => {
      const [key, namespace, ...parts] = id.split('/');
      return {id, kind: apiKinds[key], namespace, name: parts.join('/')};
    }).filter(item => item.kind && item.namespace && item.name);
    if (!selected.length) return toast('请先选择工作负载');
    const qualifiedNames = selected.map(item => `${item.namespace}/${item.name}`).join('、');
    const managedReplicaSets = selected.filter(item => item.kind === 'replicaset').filter(item => {
      const resource = [...it('replicasets'), ...it('replicasets.apps')].find(value => ns(value) === item.namespace && value.metadata?.name === item.name);
      return (resource?.metadata?.ownerReferences || []).some(owner => owner.kind === 'Deployment');
    }).length;
    let failed = [];
    return openPlatformTypedConfirm({
      title: `批量删除 ${selected.length} 个工作负载`,
      context: '仅删除当前已选对象',
      name: qualifiedNames,
      warning: `请按显示顺序输入全部“命名空间/名称”。${managedReplicaSets ? `其中 ${managedReplicaSets} 个 ReplicaSet 由 Deployment 管理，删除后可能被重建。` : ''}`,
      execute: async () => {
        const results = await Promise.allSettled(selected.map(item => api(`/api/resource?kind=${encodeURIComponent(item.kind)}&namespace=${encodeURIComponent(item.namespace)}&name=${encodeURIComponent(item.name)}`, {method: 'DELETE'})));
        failed = results.map((result, index) => ({result, item: selected[index]})).filter(entry => entry.result.status === 'rejected');
        if (failed.length === selected.length) throw new Error(`全部 ${failed.length} 项删除失败：${failed.map(entry => `${entry.item.namespace}/${entry.item.name}`).join('、')}`);
      },
      onSuccess: async () => {
        window.workloadBatchSelection?.clear();
        await load(false);
        toast(failed.length
          ? `已删除 ${selected.length - failed.length} 项，${failed.length} 项失败：${failed.map(entry => `${entry.item.namespace}/${entry.item.name}`).join('、')}`
          : `已提交删除 ${selected.length} 个工作负载`);
      },
      successText: ''
    });
  };

  helmDel = function(release, namespace) {
    return openPlatformTypedConfirm({
      title: '卸载 Helm Release', context: `${namespace} / ${release}`, name: release,
      warning: '卸载会删除该 Release 管理的 Kubernetes 资源，但不会删除 Chart 仓库。',
      submitLabel: '确认卸载', busyLabel: '正在卸载…',
      execute: () => api(`/api/helm?release=${encodeURIComponent(release)}&namespace=${encodeURIComponent(namespace)}`, {method: 'DELETE'}),
      onSuccess: async () => {
        document.querySelector('.helm-release-card')?.closest('.manage-modal')?.remove();
        if (typeof helmLoad === 'function') await helmLoad(); else module('helm');
      },
      successText: 'Helm Release 已卸载'
    });
  };

  window.removeHelmRepository = function(name) {
    return openPlatformTypedConfirm({
      title: '删除 Helm 仓库', context: `Chart Repository / ${name}`, name,
      warning: '只会移除平台中的仓库配置，不会卸载已部署的 Release。',
      execute: () => api(`/api/helm-repos?name=${encodeURIComponent(name)}`, {method: 'DELETE'}),
      onSuccess: () => window.loadHelmRepos?.(), successText: 'Helm 仓库已删除'
    });
  };

  window.deleteManagedCluster = function(id) {
    const cluster = (window.kubemanagerClusters?.() || []).find(item => item.id === id);
    if (!cluster || id === 'in-cluster') return toast('内置管理集群不能移除');
    return openPlatformTypedConfirm({
      title: '移除集群连接', context: `${cluster.environment || '未分组'} / ${cluster.id}`, name: cluster.name,
      warning: '只会删除 kubemanager 保存的连接凭据，不会删除目标集群中的任何资源。',
      submitLabel: '确认移除', busyLabel: '正在移除…',
      execute: () => api(`/api/clusters?id=${encodeURIComponent(id)}`, {method: 'DELETE'}),
      onSuccess: async () => {
        if (currentClusterId === id) await window.kubemanagerSelectCluster?.('in-cluster');
        await window.kubemanagerRefreshClusters?.();
        module('clusters');
      },
      successText: '集群连接已移除'
    });
  };

  window.deleteNamespace = name => typedResourceDelete('namespace', '', name, {
    warning: '删除命名空间会级联删除其中全部工作负载、Service、配置、Secret、PVC 及其他命名空间级资源。',
    successText: '命名空间删除请求已提交'
  });

  deleteCR = function(resource, namespace, name, button) {
    return typedResourceDelete(resource, namespace, name, {
      reload: false,
      onSuccess: () => button?.closest('tr')?.remove(),
      successText: '自定义资源删除请求已提交'
    });
  };

  window.deleteInlineCR = function(resource, namespace, name) {
    return typedResourceDelete(resource, namespace, name, {
      reload: false,
      onSuccess: async () => {
        const activeCRD = document.querySelector('#moduleView')?.dataset.platformCrdName;
        if (activeCRD && typeof openCRD === 'function') return openCRD(activeCRD);
        const row = [...document.querySelectorAll('#inlineCRRows tbody tr')].find(item => item.querySelector('td b')?.textContent === name);
        row?.remove();
      },
      successText: '自定义资源删除请求已提交'
    });
  };

  if (typeof removeNodeMeta === 'function') {
    removeNodeMeta = function(button, node, action, key) {
      return openPlatformTypedConfirm({
        title: action === 'label' ? '删除节点标签' : '删除节点注解', context: `${node} / ${key}`, name: key,
        warning: action === 'label' ? '删除标签可能影响节点选择器、亲和性与运维策略。' : '删除注解可能影响控制器或外部系统行为。',
        execute: () => runNode({name: node, action: action === 'label' ? 'remove-label' : 'remove-annotate', key}, action === 'label' ? '标签已删除' : '注解已删除'),
        onSuccess: () => button?.closest('.manage-modal')?.remove(), successText: ''
      });
    };
  }
  if (typeof removeNodeTaint === 'function') {
    removeNodeTaint = function(button, node, key, effect) {
      return openPlatformTypedConfirm({
        title: '删除节点污点', context: `${node} / ${key}:${effect}`, name: key,
        warning: '删除污点后，不具备对应容忍的工作负载也可能调度到此节点。',
        execute: () => runNode({name: node, action: 'remove-taint', key, effect}, '节点污点已删除'),
        onSuccess: () => button?.closest('.manage-modal')?.remove(), successText: ''
      });
    };
  }

  const previousPodFiles = typeof podFiles === 'function' ? podFiles : null;
  if (previousPodFiles) podFiles = function(namespace, pod) {
    const result = previousPodFiles(namespace, pod);
    const overlay = [...document.querySelectorAll('.manage-modal')].filter(item => item.querySelector('.file-manager-v24')).at(-1);
    const card = overlay?.querySelector('.file-manager-v24');
    const deleteButton = card?.querySelector('#deleteSelected');
    if (!deleteButton) return result;
    deleteButton.onclick = () => {
      const path = card.querySelector('#selectedFile')?.textContent?.trim();
      const container = card.querySelector('#fileContainer')?.value;
      if (!path || path === '请选择文件' || !container) return;
      openPlatformTypedConfirm({
        title: '删除容器文件', context: `${namespace} / ${pod} / ${container}`, name: path,
        warning: '删除后无法从平台恢复；如果容器重建，文件也可能由镜像或挂载卷重新生成。',
        execute: () => api('/api/files', {method: 'DELETE', body: JSON.stringify({namespace, pod, container, path})}),
        onSuccess: () => card.querySelector('#fileRefresh')?.click(),
        successText: '容器文件已删除'
      });
    };
    return result;
  };

  function detailMenu(card, actions) {
    const head = card?.querySelector(':scope > .manage-head');
    const close = head?.querySelector(':scope > .close');
    if (!head || !close) return;
    head.querySelector('.platform-function-menu')?.remove();
    const menu = document.createElement('details');
    menu.className = 'platform-function-menu';
    menu.innerHTML = `<summary>管理 <i>⌄</i></summary><div>${actions.map(action => `<button type="button" data-platform-action="${e(action.id)}" class="${action.danger ? 'danger' : ''}"><span>${e(action.label)}</span>${action.note ? `<small>${e(action.note)}</small>` : ''}</button>`).join('')}</div>`;
    close.before(menu);
    installHoverMenu(menu);
    menu.querySelectorAll('[data-platform-action]').forEach(button => button.onclick = event => {
      event.stopPropagation();
      menu.open = false;
      actions.find(action => action.id === button.dataset.platformAction)?.run();
    });
  }

  function prepareDetail(overlay, card, actions) {
    if (!overlay || !card) return;
    dismissOnBackdrop(overlay);
    card.querySelectorAll('.form-footer').forEach(footer => footer.remove());
    detailMenu(card, actions);
    card.dataset.platformUnified = 'true';
  }

  const closeThen = (overlay, callback) => {
    overlay?.classList.add('operation-context-parent');
    setTimeout(callback, 0);
  };

  const previousServiceDetail = window.serviceDetail;
  if (typeof previousServiceDetail === 'function') window.serviceDetail = function(namespace, name) {
    previousServiceDetail(namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.service-detail-card');
    if (!card || card.classList.contains('node-detail-card')) return;
    prepareDetail(overlay, card, [
      {id: 'forward', label: '端口转发', run: () => closeThen(overlay, () => servicePortForward(namespace, name))},
      {id: 'update', label: '表单更新', run: () => closeThen(overlay, () => serviceUpdateForm(namespace, name))},
      {id: 'yaml', label: '查看 / 修改 YAML', run: () => closeThen(overlay, () => yaml('service', namespace, name))},
      {id: 'diagnose', label: '资源诊断', run: () => closeThen(overlay, () => resourceDescribe('service', namespace, name))},
      {id: 'delete', label: '删除 Service', danger: true, run: () => closeThen(overlay, () => del('service', namespace, name))}
    ]);
  };

  const previousGatewayDetail = window.gatewayRouteDetail;
  if (typeof previousGatewayDetail === 'function') window.gatewayRouteDetail = function(kind, namespace, name) {
    previousGatewayDetail(kind, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.gateway-api-detail');
    if (!card) return;
    const apiKind = kind === 'gateway' ? 'gateway.gateway.networking.k8s.io' : 'httproute.gateway.networking.k8s.io';
    prepareDetail(overlay, card, [
      {id: 'update', label: '表单更新', run: () => closeThen(overlay, () => gatewayRouteForm(kind, namespace, name))},
      {id: 'yaml', label: '高级 YAML', run: () => closeThen(overlay, () => yaml(apiKind, namespace, name))},
      {id: 'diagnose', label: '资源诊断', run: () => closeThen(overlay, () => resourceDescribe(apiKind, namespace, name))},
      {id: 'delete', label: `删除 ${kind === 'gateway' ? 'Gateway' : 'HTTPRoute'}`, danger: true, run: () => closeThen(overlay, () => del(apiKind, namespace, name))}
    ]);
  };

  const previousNamespaceDetail = window.namespaceDetail;
  if (typeof previousNamespaceDetail === 'function') window.namespaceDetail = function(name) {
    const result = previousNamespaceDetail(name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.namespace-detail-card');
    if (card) {
      const actions = [
        {id: 'yaml', label: '修改 YAML', run: () => closeThen(overlay, () => yaml('namespace', '', name))},
        {id: 'diagnose', label: '资源诊断', run: () => closeThen(overlay, () => resourceDescribe('namespace', '', name))}
      ];
      if (!protectedNamespaces.has(name)) actions.push({id: 'delete', label: '删除命名空间', note: '级联删除资源', danger: true, run: () => closeThen(overlay, () => deleteNamespace(name))});
      prepareDetail(overlay, card, actions);
    }
    return result;
  };

  const previousAdmissionDetail = window.admissionDetail;
  if (typeof previousAdmissionDetail === 'function') window.admissionDetail = function(name) {
    previousAdmissionDetail(name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.admission-detail-card');
    const kind = configKind === 'validatingwebhooks'
      ? 'validatingwebhookconfiguration.admissionregistration.k8s.io'
      : 'mutatingwebhookconfiguration.admissionregistration.k8s.io';
    if (card) prepareDetail(overlay, card, [
      {id: 'yaml', label: '查看 / 修改 YAML', run: () => closeThen(overlay, () => yaml(kind, '', name))},
      {id: 'diagnose', label: '资源诊断', run: () => closeThen(overlay, () => resourceDescribe(kind, '', name))},
      {id: 'delete', label: '删除 Webhook 配置', danger: true, run: () => closeThen(overlay, () => del(kind, '', name))}
    ]);
  };

  const previousHelmDetail = window.helmReleaseDetail;
  if (typeof previousHelmDetail === 'function') window.helmReleaseDetail = async function(release, namespace, chart = '') {
    await previousHelmDetail(release, namespace, chart);
    const overlay = [...document.querySelectorAll('.manage-modal')].filter(item => item.querySelector('.helm-release-card')).at(-1);
    const card = overlay?.querySelector('.helm-release-card');
    if (!card) return;
    prepareDetail(overlay, card, [
      {id: 'refresh', label: '刷新详情', run: () => { overlay.remove(); helmReleaseDetail(release, namespace, chart); }},
      {id: 'upgrade', label: '升级 Release', run: () => closeThen(overlay, () => helmUpgrade(release, namespace, chart))},
      {id: 'delete', label: '卸载 Release', danger: true, run: () => closeThen(overlay, () => helmDel(release, namespace))}
    ]);
  };

  const previousOpenCRD = openCRD;
  openCRD = async function(name) {
    await previousOpenCRD(name);
    const moduleView = document.querySelector('#moduleView');
    if (moduleView) moduleView.dataset.platformCrdName = name;
    const crd = it('customresourcedefinitions.apiextensions.k8s.io').find(item => item.metadata.name === name);
    const actions = document.querySelector('#moduleView .module-toolbar .toolbar-actions');
    if (!crd || !actions || actions.querySelector('.platform-crd-menu')) return;
    const menu = createToolbarMenu([
      {label: '查看 / 修改 CRD YAML', run: () => yaml('crd', '', name)},
      {label: '资源诊断', run: () => resourceDescribe('crd', '', name)},
      {label: '删除 CRD', danger: true, run: () => del('crd', '', name)}
    ]);
    menu.classList.add('platform-crd-menu');
    actions.prepend(menu);
    enhanceRowMenus(document.querySelector('#moduleView'));
  };

  function createToolbarMenu(actions) {
    const details = document.createElement('details');
    details.className = 'platform-toolbar-menu';
    details.innerHTML = `<summary>管理 <i>⌄</i></summary><div>${actions.map((action, index) => `<button type="button" data-toolbar-action="${index}" class="${action.danger ? 'danger' : ''}">${e(action.label)}</button>`).join('')}</div>`;
    details.querySelectorAll('[data-toolbar-action]').forEach(button => button.onclick = () => {
      details.open = false;
      actions[Number(button.dataset.toolbarAction)].run();
    });
    installHoverMenu(details);
    return details;
  }

  function installHoverMenu(details) {
    const supportsHover = window.matchMedia?.('(hover: hover)')?.matches;
    if (!supportsHover) return;
    let closeTimer = 0;
    details.addEventListener('mouseenter', () => {
      clearTimeout(closeTimer);
      details.open = true;
    });
    details.addEventListener('mouseleave', () => {
      closeTimer = setTimeout(() => { details.open = false; }, 150);
    });
    details.querySelector(':scope > summary')?.addEventListener('click', event => {
      event.preventDefault();
      details.open = true;
    });
  }

  function eligibleRowActions(actions) {
    if (!actions || actions.dataset.platformMenu === 'true') return false;
    if (!actions.closest('#moduleView')) return false;
    if (actions.closest('#workloadBody,[data-cluster-panel],.managed-pods')) return false;
    return actions.querySelectorAll(':scope > button').length > 1;
  }

  function positionRowMenu(details) {
    const panel = details.querySelector('.platform-row-menu-panel');
    const rect = details.querySelector('summary').getBoundingClientRect();
    const width = 210;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, rect.right - width));
    const estimated = Math.min(360, Math.max(80, panel.scrollHeight || 120));
    const below = window.innerHeight - rect.bottom > estimated + 12;
    panel.style.left = `${left}px`;
    panel.style.top = below ? `${rect.bottom + 6}px` : `${Math.max(8, rect.top - estimated - 6)}px`;
  }

  function convertRowActions(actions) {
    if (!eligibleRowActions(actions)) return;
    actions.dataset.platformMenu = 'true';
    const details = document.createElement('details');
    details.className = 'platform-row-menu';
    const summary = document.createElement('summary');
    summary.textContent = '管理';
    const panel = document.createElement('div');
    panel.className = 'platform-row-menu-panel';
    [...actions.querySelectorAll(':scope > button')].forEach(button => {
      button.classList.remove('action-btn', 'primary-action');
      button.addEventListener('click', () => { details.open = false; });
      panel.append(button);
    });
    details.append(summary, panel);
    let closeTimer = 0;
    const supportsHover = window.matchMedia?.('(hover: hover)')?.matches;
    if (supportsHover) {
      details.addEventListener('mouseenter', () => { clearTimeout(closeTimer); details.open = true; positionRowMenu(details); });
      details.addEventListener('mouseleave', () => { closeTimer = setTimeout(() => { details.open = false; }, 140); });
      summary.addEventListener('click', event => { event.preventDefault(); details.open = true; });
    }
    details.addEventListener('toggle', () => { if (details.open) requestAnimationFrame(() => positionRowMenu(details)); });
    actions.replaceWith(details);
  }

  function enhanceRowMenus(root = document) {
    if (root.matches?.('.row-actions')) convertRowActions(root);
    root.querySelectorAll?.('.row-actions').forEach(convertRowActions);
  }
  window.enhancePlatformRowMenus = enhanceRowMenus;

  function unifyUnknownDetail(overlay) {
    if (!overlay?.classList?.contains('manage-modal')) return;
    const card = overlay.querySelector('.manage-card');
    if (!card || card.dataset.platformUnified === 'true') return;
    const isDetail = [...card.classList].some(name => name.includes('detail')) || card.classList.contains('helm-release-card');
    if (!isDetail) return;
    dismissOnBackdrop(overlay);
    const footer = card.querySelector('.form-footer');
    if (!footer) return;
    const actionButtons = [...footer.querySelectorAll(':scope > button:not(.close)')];
    footer.querySelectorAll(':scope > .close').forEach(button => button.remove());
    if (actionButtons.length) {
      const actions = actionButtons.map((button, index) => ({
        id: `existing-${index}`,
        label: button.textContent.trim(),
        danger: button.classList.contains('danger'),
        run: () => button.click()
      }));
      detailMenu(card, actions);
    }
    footer.remove();
    card.dataset.platformUnified = 'true';
  }

  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      if (node.matches?.('.manage-modal')) unifyUnknownDetail(node);
      const ownerOverlay = node.closest?.('.manage-modal');
      if (ownerOverlay) unifyUnknownDetail(ownerOverlay);
      node.querySelectorAll?.('.manage-modal').forEach(unifyUnknownDetail);
      enhanceRowMenus(node);
    }
  });
  observer.observe(document.body, {childList: true, subtree: true});

  const previousModule = module;
  module = function(next) {
    const result = previousModule(next);
    const moduleView = document.querySelector('#moduleView');
    if (moduleView) delete moduleView.dataset.platformCrdName;
    requestAnimationFrame(() => enhanceRowMenus(document.querySelector('#moduleView')));
    return result;
  };
  document.addEventListener('scroll', () => document.querySelectorAll('.platform-row-menu[open]').forEach(menu => { menu.open = false; }), true);
  document.addEventListener('click', event => {
    document.querySelectorAll('.platform-row-menu[open],.platform-toolbar-menu[open],.platform-function-menu[open]').forEach(menu => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('.platform-row-menu[open],.platform-toolbar-menu[open],.platform-function-menu[open]').forEach(menu => { menu.open = false; });
  });
  enhanceRowMenus(document);
})();
