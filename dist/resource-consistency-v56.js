/* Configuration, storage and network resource details with safe mutable-field forms. */
(() => {
  const serverMetadata = new Set(['managedFields', 'resourceVersion', 'uid', 'generation', 'creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'selfLink']);
  const copyForApply = source => {
    const object = structuredClone(source);
    delete object.status;
    if (object.metadata) serverMetadata.forEach(key => delete object.metadata[key]);
    return object;
  };
  const applyObjects = objects => api('/api/apply', {
    method: 'POST', headers: {'Content-Type': 'text/yaml'},
    body: objects.map(object => JSON.stringify(object)).join('\n---\n')
  });
  const pairs = value => Object.entries(value || {});
  const displayTime = value => value ? new Date(value).toLocaleString() : '—';
  const closeThen = (overlay, callback) => {
    overlay?.classList.add('operation-context-parent');
    setTimeout(callback, 0);
  };

  function backdrop(overlay) {
    overlay.addEventListener('mousedown', event => { if (event.target === overlay) overlay.remove(); });
  }
  function hoverMenu(menu) {
    if (!window.matchMedia?.('(hover: hover)')?.matches) return;
    let timer = 0;
    menu.addEventListener('mouseenter', () => { clearTimeout(timer); menu.open = true; });
    menu.addEventListener('mouseleave', () => { timer = setTimeout(() => { menu.open = false; }, 150); });
    menu.querySelector(':scope > summary')?.addEventListener('click', event => { event.preventDefault(); menu.open = true; });
  }
  function actionMenu(actions) {
    return `<details class="platform-function-menu resource-v56-menu"><summary>功能 <i>⌄</i></summary><div>${actions.map((action, index) => `<button type="button" data-resource-v56-action="${index}" class="${action.danger ? 'danger' : ''}"><span>${e(action.label)}</span>${action.note ? `<small>${e(action.note)}</small>` : ''}</button>`).join('')}</div></details>`;
  }
  function detail({title, subtitle, className = '', actions, body}) {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal resource-detail-overlay-v56';
    overlay.innerHTML = `<div class="manage-card resource-detail-card-v56 ${className}"><div class="manage-head"><div><h2>${e(title)}</h2><p>${e(subtitle)}</p></div>${actionMenu(actions)}<button class="close" type="button" aria-label="关闭">×</button></div>${body}</div>`;
    document.body.append(overlay);
    backdrop(overlay);
    overlay.querySelector('.close').onclick = () => overlay.remove();
    const menu = overlay.querySelector('.resource-v56-menu');
    hoverMenu(menu);
    menu.querySelectorAll('[data-resource-v56-action]').forEach(button => button.onclick = event => {
      event.stopPropagation(); menu.open = false; actions[Number(button.dataset.resourceV56Action)]?.run(overlay);
    });
    return overlay;
  }

  function podsUsingConfig(kind, namespace, name) {
    const secret = kind === 'secrets';
    return it('pods').filter(pod => {
      if (ns(pod) !== namespace) return false;
      const spec = pod.spec || {};
      const volume = (spec.volumes || []).some(item => secret ? item.secret?.secretName === name : item.configMap?.name === name);
      const container = [...(spec.initContainers || []), ...(spec.containers || [])].some(item =>
        (item.envFrom || []).some(source => secret ? source.secretRef?.name === name : source.configMapRef?.name === name) ||
        (item.env || []).some(env => secret ? env.valueFrom?.secretKeyRef?.name === name : env.valueFrom?.configMapKeyRef?.name === name));
      const imagePull = secret && (spec.imagePullSecrets || []).some(item => item.name === name);
      return volume || container || imagePull;
    });
  }
  function configRows(resource, secret) {
    const values = {...(resource.data || {}), ...(resource.binaryData || {})};
    return Object.entries(values).map(([key, value]) => {
      if (!secret) return `<div class="resource-v56-data-row"><b>${e(key)}</b><code title="${e(value)}">${e(String(value).length > 240 ? `${String(value).slice(0, 240)}…` : value)}</code></div>`;
      // Secret values are base64 in the API payload. Keep them out of the DOM
      // until the eye button is clicked, then decode locally for display.
      return `<div class="resource-v56-data-row secret-row-v85"><b>${e(key)}</b><code class="secret-masked" data-secret-value="${e(String(value || ''))}" title="点击眼睛查看值">••••••••</code><span class="secret-actions-v56"><button type="button" class="secret-reveal-v56" aria-label="显示 ${e(key)} 的值" title="显示值">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"/><circle cx="12" cy="12" r="3"/></svg>'}</button><button type="button" class="secret-copy-v56" aria-label="复制 ${e(key)} 的值" title="复制值">${'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'}</button></span></div>`;
    }).join('') || '<div class="empty-state">没有数据项</div>';
  }

  function decodeSecretValue(value) {
    try {
      const bytes = Uint8Array.from(atob(value || ''), ch => ch.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch (_) { return ''; }
  }

  document.addEventListener('click', event => {
    const copy = event.target.closest?.('.secret-copy-v56');
    if (copy) {
      event.preventDefault();
      event.stopPropagation();
      const code = copy.closest('.resource-v56-data-row')?.querySelector('code');
      if (!code) return;
      const text = decodeSecretValue(code.dataset.secretValue || '');
      navigator.clipboard.writeText(text).then(() => toast('值已复制')).catch(() => toast('浏览器未允许写入剪贴板'));
      return;
    }
    const eye = event.target.closest?.('.secret-reveal-v56');
    if (!eye) return;
    event.preventDefault();
    event.stopPropagation();
    const code = eye.closest('.resource-v56-data-row')?.querySelector('code');
    if (!code?.classList.contains('secret-masked')) return;
    const revealed = code.dataset.revealed === 'true';
    if (revealed) {
      code.textContent = '••••••••';
      code.classList.remove('secret-visible');
      code.dataset.revealed = 'false';
      eye.setAttribute('aria-label', '显示值');
      eye.setAttribute('title', '显示值');
      eye.classList.remove('is-revealed');
    } else {
      const text = decodeSecretValue(code.dataset.secretValue || '');
      code.textContent = text.length > 400 ? `${text.slice(0, 400)}…` : text;
      code.classList.add('secret-visible');
      code.dataset.revealed = 'true';
      eye.classList.add('is-revealed');
      eye.setAttribute('aria-label', '隐藏值');
      eye.setAttribute('title', '隐藏值');
    }
  });
  window.configResourceDetail = async function(kind, namespace, name) {
    const inventory = it(kind).find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!inventory) return toast('配置资源已不存在');
    let resource;
    try { resource = await window.kubemanagerFetchConfigResource(kind, namespace, name); }
    catch (cause) { toast(`读取配置失败：${cause.message}`); return; }
    const secret = kind === 'secrets', apiKind = secret ? 'secret' : 'configmap';
    const pods = podsUsingConfig(kind, namespace, name);
    const metadata = [...pairs(resource.metadata?.labels), ...pairs(resource.metadata?.annotations)];
    const actions = [
      {label: '表单更新', run: overlay => closeThen(overlay, () => configFormEdit(kind, namespace, name))},
      {label: '查看 / 修改 YAML', run: overlay => closeThen(overlay, () => yaml(apiKind, namespace, name))},
      {label: '资源诊断', run: overlay => closeThen(overlay, () => resourceDescribe(apiKind, namespace, name))},
      {label: `删除 ${secret ? 'Secret' : 'ConfigMap'}`, danger: true, run: overlay => closeThen(overlay, () => del(apiKind, namespace, name))}
    ];
    const overlay = detail({title: name, subtitle: `${namespace} · ${secret ? 'Secret' : 'ConfigMap'}`, className: 'config-resource-detail-v56', actions,
      body: `<div class="detail-metrics"><div><span>类型</span><b>${e(secret ? resource.type || 'Opaque' : '键值配置')}</b></div><div><span>数据项</span><b>${Object.keys(resource.data || {}).length + Object.keys(resource.binaryData || {}).length}</b></div><div><span>引用 Pods</span><b>${pods.length}</b></div><div><span>不可变</span><b>${resource.immutable ? '是' : '否'}</b></div></div><div class="detail-tabs resource-v56-tabs"><button class="on" data-resource-v56-tab="data">数据</button><button data-resource-v56-tab="usage">引用关系</button><button data-resource-v56-tab="metadata">元数据</button></div><div class="detail-pane" data-resource-v56-pane="data"><section class="section-box"><div class="container-head"><div><h4>数据项</h4><small>${secret ? '出于安全考虑，仅展示键名' : '长内容自动截断，可在 YAML 中完整编辑'}</small></div></div><div class="resource-v56-data-list">${configRows(resource, secret)}</div></section></div><div class="detail-pane hidden" data-resource-v56-pane="usage"><section class="section-box"><h4>引用此资源的 Pod</h4><div class="table-wrap"><table class="resource-table compact-table"><thead><tr><th>Pod</th><th>状态</th><th>节点</th><th>操作</th></tr></thead><tbody>${pods.map(pod => `<tr><td><button class="pod-name-link" data-config-pod="${e(pod.metadata.name)}">${e(pod.metadata.name)}</button></td><td><span class="pod-phase ${String(pod.status?.phase || '').toLowerCase()}">${e(pod.status?.phase || 'Unknown')}</span></td><td>${e(pod.spec?.nodeName || 'Pending')}</td><td><button class="action-btn" data-config-pod-yaml="${e(pod.metadata.name)}">YAML</button></td></tr>`).join('') || '<tr><td colspan="4" class="empty-state">当前没有 Pod 引用</td></tr>'}</tbody></table></div></section></div><div class="detail-pane hidden" data-resource-v56-pane="metadata"><section class="section-box"><div class="detail-lines"><div><span>创建时间</span><b>${e(displayTime(resource.metadata?.creationTimestamp))}</b></div>${metadata.map(([key, value]) => `<div><span>${e(key)}</span><b>${e(value)}</b></div>`).join('') || '<div><span>标签与注解</span><b>无</b></div>'}</div></section></div>`});
    overlay.querySelectorAll('[data-resource-v56-tab]').forEach(button => button.onclick = () => {
      overlay.querySelectorAll('[data-resource-v56-tab]').forEach(item => item.classList.toggle('on', item === button));
      overlay.querySelectorAll('[data-resource-v56-pane]').forEach(pane => pane.classList.toggle('hidden', pane.dataset.resourceV56Pane !== button.dataset.resourceV56Tab));
    });
    overlay.querySelectorAll('[data-config-pod]').forEach(button => button.onclick = () => closeThen(overlay, () => podDetail(namespace, button.dataset.configPod)));
    overlay.querySelectorAll('[data-config-pod-yaml]').forEach(button => button.onclick = () => closeThen(overlay, () => yaml('pod', namespace, button.dataset.configPodYaml)));
  };
  function enhanceConfigRows() {
    document.querySelectorAll('#configRows tr').forEach(row => {
      if (row.dataset.resourceV56 === 'true') return;
      const cell = row.querySelector('.resource-name'), name = cell?.querySelector('b')?.textContent?.trim();
      const namespace = row.querySelector('.badge.info')?.textContent?.trim(), actions = row.querySelector('.row-actions');
      if (!name || !namespace || !actions) return;
      const kind = configKind;
      row.dataset.resourceV56 = 'true'; cell.classList.add('clickable-name'); cell.onclick = () => configResourceDetail(kind, namespace, name);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'resource-v56-detail'; button.textContent = '详情';
      button.onclick = () => configResourceDetail(kind, namespace, name); actions.prepend(button);
    });
  }
  const renderConfigRowsBeforeV56 = window.renderConfigRows;
  if (typeof renderConfigRowsBeforeV56 === 'function') window.renderConfigRows = function() {
    const result = renderConfigRowsBeforeV56(); enhanceConfigRows(); window.enhancePlatformRowMenus?.(document.querySelector('#configRows')); return result;
  };

  function storageInfo(kind, resource) {
    if (kind === 'pvc') return {title: 'PersistentVolumeClaim', apiKind: 'pvc', namespace: ns(resource), status: resource.status?.phase || 'Pending', capacity: resource.status?.capacity?.storage || resource.spec?.resources?.requests?.storage || '—', className: resource.spec?.storageClassName || '集群默认', access: (resource.spec?.accessModes || []).join(', ') || '—'};
    if (kind === 'pv') return {title: 'PersistentVolume', apiKind: 'pv', namespace: '', status: resource.status?.phase || 'Unknown', capacity: resource.spec?.capacity?.storage || '—', className: resource.spec?.storageClassName || '未指定', access: (resource.spec?.accessModes || []).join(', ') || '—'};
    return {title: 'StorageClass', apiKind: 'storageclass', namespace: '', status: resource.volumeBindingMode || 'Immediate', capacity: resource.allowVolumeExpansion ? '允许扩容' : '不允许扩容', className: resource.provisioner || '—', access: resource.reclaimPolicy || 'Delete'};
  }
  function storageRelations(kind, resource) {
    if (kind === 'pvc') {
      const namespace = ns(resource), name = resource.metadata.name;
      return it('pods').filter(pod => ns(pod) === namespace && (pod.spec?.volumes || []).some(volume => volume.persistentVolumeClaim?.claimName === name)).map(pod => ({type: 'Pod', namespace, name: pod.metadata.name, state: pod.status?.phase || 'Unknown'}));
    }
    if (kind === 'pv') { const ref = resource.spec?.claimRef; return ref?.name ? [{type: 'PVC', namespace: ref.namespace || 'default', name: ref.name, state: resource.status?.phase || 'Bound'}] : []; }
    const name = resource.metadata.name;
    return [...it('persistentvolumeclaims').filter(item => item.spec?.storageClassName === name).map(item => ({type: 'PVC', namespace: ns(item), name: item.metadata.name, state: item.status?.phase || 'Pending'})), ...it('persistentvolumes').filter(item => item.spec?.storageClassName === name).map(item => ({type: 'PV', namespace: '', name: item.metadata.name, state: item.status?.phase || 'Unknown'}))];
  }
  function storageSource(resource) {
    if (resource.spec?.nfs) return `NFS · ${resource.spec.nfs.server}:${resource.spec.nfs.path}`;
    if (resource.spec?.hostPath) return `HostPath · ${resource.spec.hostPath.path}`;
    if (resource.spec?.csi) return `CSI · ${resource.spec.csi.driver}`;
    return resource.spec?.volumeName ? `PV · ${resource.spec.volumeName}` : '动态供给 / 未绑定';
  }
  function resourceForm({title, subtitle, note = '', fields, saveLabel, save}) {
    const overlay = document.createElement('div'); overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card resource-form-v56"><div class="manage-head"><div><h2>${e(title)}</h2><p>${e(subtitle)}</p></div><button class="close" type="button">×</button></div>${note ? `<div class="immutable-note">${e(note)}</div>` : ''}<div class="form-grid">${fields}</div><div class="form-error hidden" id="resourceV56Error"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="resourceV56Save" type="button">${e(saveLabel)}</button></div></div>`;
    document.body.append(overlay); backdrop(overlay); overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.querySelector('#resourceV56Save').onclick = async () => {
      const button = overlay.querySelector('#resourceV56Save'), error = overlay.querySelector('#resourceV56Error');
      button.disabled = true; button.textContent = '校验中…'; error.classList.add('hidden');
      try { await save(overlay); overlay.remove(); await load(false); }
      catch (cause) { error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; button.textContent = saveLabel; }
    };
  }
  window.openPvcResizeV56 = function(namespace, name) {
    const source = it('persistentvolumeclaims').find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!source) return toast('PVC 已不存在');
    resourceForm({title: `扩容 PVC · ${name}`, subtitle: `${namespace} · 仅更新存储请求`, note: 'PVC 容量通常只能增大，且 StorageClass 必须允许卷扩容。实际规则由 API Server 校验。', fields: `<label class="full">申请容量<input id="resourceV56Size" value="${e(source.spec?.resources?.requests?.storage || source.status?.capacity?.storage || '')}" placeholder="例如 20Gi"></label>`, saveLabel: '校验并扩容', save: async overlay => { const value = overlay.querySelector('#resourceV56Size').value.trim(); if (!value) throw new Error('申请容量不能为空'); const object = copyForApply(source); object.spec.resources = object.spec.resources || {}; object.spec.resources.requests = {...(object.spec.resources.requests || {}), storage: value}; await applyObjects([object]); toast('PVC 扩容请求已提交'); }});
  };
  window.openPvPolicyV56 = function(name) {
    const source = it('persistentvolumes').find(item => item.metadata?.name === name); if (!source) return toast('PV 已不存在');
    resourceForm({title: '修改 PV 回收策略', subtitle: `${name} · 仅更新 persistentVolumeReclaimPolicy`, fields: `<label class="full">回收策略<select id="resourceV56Policy"><option ${source.spec?.persistentVolumeReclaimPolicy === 'Retain' ? 'selected' : ''}>Retain</option><option ${source.spec?.persistentVolumeReclaimPolicy === 'Delete' ? 'selected' : ''}>Delete</option></select></label>`, saveLabel: '校验并更新', save: async overlay => { const object = copyForApply(source); object.spec.persistentVolumeReclaimPolicy = overlay.querySelector('#resourceV56Policy').value; await applyObjects([object]); toast('PV 回收策略已更新'); }});
  };
  window.toggleDefaultStorageClassV56 = async function(name, makeDefault) {
    const classes = it('storageclasses.storage.k8s.io'), target = classes.find(item => item.metadata?.name === name); if (!target) return toast('StorageClass 已不存在');
    const affected = makeDefault ? classes.filter(item => item.metadata?.name === name || item.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true') : [target];
    try {
      await applyObjects(affected.map(source => { const object = copyForApply(source); object.metadata.annotations = {...(object.metadata.annotations || {}), 'storageclass.kubernetes.io/is-default-class': String(makeDefault && source.metadata.name === name)}; return object; }));
      await load(false); toast(makeDefault ? `${name} 已设为默认 StorageClass` : `${name} 已取消默认设置`);
    } catch (cause) { toast(cause.message); }
  };
  window.storageResourceDetailV56 = function(kind, namespace, name) {
    const key = kind === 'pvc' ? 'persistentvolumeclaims' : kind === 'pv' ? 'persistentvolumes' : 'storageclasses.storage.k8s.io';
    const resource = it(key).find(item => item.metadata?.name === name && (kind !== 'pvc' || ns(item) === namespace)); if (!resource) return toast('存储资源已不存在');
    const info = storageInfo(kind, resource), relations = storageRelations(kind, resource), isDefault = kind === 'sc' && resource.metadata?.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true';
    const actions = [];
    if (kind === 'pvc') actions.push({label: '扩容 PVC', note: '仅容量字段', run: overlay => closeThen(overlay, () => openPvcResizeV56(namespace, name))});
    if (kind === 'pv') actions.push({label: '修改回收策略', note: 'Retain / Delete', run: overlay => closeThen(overlay, () => openPvPolicyV56(name))});
    if (kind === 'sc') actions.push({label: isDefault ? '取消默认 StorageClass' : '设为默认 StorageClass', run: overlay => closeThen(overlay, () => toggleDefaultStorageClassV56(name, !isDefault))});
    actions.push({label: '查看 / 修改 YAML', run: overlay => closeThen(overlay, () => yaml(info.apiKind, info.namespace, name))}, {label: '资源诊断', run: overlay => closeThen(overlay, () => resourceDescribe(info.apiKind, info.namespace, name))}, {label: `删除 ${kind === 'pvc' ? 'PVC' : kind === 'pv' ? 'PV' : 'StorageClass'}`, danger: true, run: overlay => closeThen(overlay, () => del(info.apiKind, info.namespace, name))});
    const overlay = detail({title: name, subtitle: `${info.title}${info.namespace ? ` · ${info.namespace}` : ' · 集群级'}`, className: 'storage-resource-detail-v56', actions,
      body: `<div class="detail-metrics"><div><span>状态 / 模式</span><b>${e(info.status)}</b></div><div><span>容量 / 扩容</span><b>${e(info.capacity)}</b></div><div><span>StorageClass / Provisioner</span><b>${e(info.className)}</b></div><div><span>访问 / 回收策略</span><b>${e(info.access)}</b></div></div><div class="detail-grid"><section class="section-box"><h4>卷配置</h4><div class="detail-lines"><div><span>卷来源</span><b>${e(kind === 'sc' ? resource.provisioner || '—' : storageSource(resource))}</b></div><div><span>卷模式</span><b>${e(resource.spec?.volumeMode || resource.volumeBindingMode || 'Filesystem')}</b></div><div><span>挂载选项</span><b>${e((resource.spec?.mountOptions || resource.mountOptions || []).join(', ') || '默认')}</b></div><div><span>创建时间</span><b>${e(displayTime(resource.metadata?.creationTimestamp))}</b></div></div></section><section class="section-box"><h4>关联资源</h4><div class="resource-v56-relations">${relations.map(item => `<button type="button" data-storage-relation="${e(item.type)}|${e(item.namespace)}|${e(item.name)}"><span>${e(item.type)}${item.namespace ? ` · ${e(item.namespace)}` : ''}</span><b>${e(item.name)}</b><small>${e(item.state)}</small></button>`).join('') || '<div class="empty-state">暂无关联资源</div>'}</div></section></div><section class="section-box"><h4>标签与注解</h4><div class="detail-chips">${[...pairs(resource.metadata?.labels), ...pairs(resource.metadata?.annotations)].map(([keyName, value]) => `<span title="${e(`${keyName}=${value}`)}">${e(keyName)}=${e(value)}</span>`).join('') || '<span>无</span>'}</div></section>`});
    overlay.querySelectorAll('[data-storage-relation]').forEach(button => button.onclick = () => {
      const [type, targetNamespace, targetName] = button.dataset.storageRelation.split('|');
      closeThen(overlay, () => type === 'Pod' ? podDetail(targetNamespace, targetName) : storageResourceDetailV56(type === 'PVC' ? 'pvc' : 'pv', targetNamespace, targetName));
    });
  };
  function enhanceStorageRows() {
    if (view !== 'storage') return;
    document.querySelectorAll('#moduleView table.resource-table tbody tr').forEach(row => {
      if (row.dataset.resourceV56 === 'true' || row.querySelector('.empty-state')) return;
      const cell = row.cells?.[0], name = cell?.querySelector('b')?.textContent?.trim() || cell?.textContent?.trim(), actions = row.querySelector('.row-actions');
      const namespace = storageKind === 'pvc' ? row.cells?.[1]?.textContent?.trim() || 'default' : ''; if (!name || !actions) return;
      const kind = storageKind; row.dataset.resourceV56 = 'true'; cell.classList.add('resource-name', 'clickable-name'); cell.onclick = () => storageResourceDetailV56(kind, namespace, name);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'resource-v56-detail'; button.textContent = '详情'; button.onclick = () => storageResourceDetailV56(kind, namespace, name); actions.prepend(button);
    });
    window.enhancePlatformRowMenus?.(document.querySelector('#moduleView'));
  }

  const networkDefs = {
    ingress: {title: 'Ingress', resource: 'ingresses.networking.k8s.io', apiKind: 'ingress'},
    ingressclass: {title: 'IngressClass', resource: 'ingressclasses.networking.k8s.io', apiKind: 'ingressclass.networking.k8s.io'},
    gatewayclass: {title: 'GatewayClass', resource: 'gatewayclasses.gateway.networking.k8s.io', apiKind: 'gatewayclass.gateway.networking.k8s.io'}
  };
  async function fetchNetwork(kind, namespace, name) {
    const def = networkDefs[kind], result = await api(`/api/custom?resource=${encodeURIComponent(def.resource)}&namespace=${encodeURIComponent(namespace || '')}`);
    return (result.items || []).find(item => item.metadata?.name === name && (!namespace || ns(item) === namespace));
  }
  window.toggleDefaultIngressClassV56 = async function(name, makeDefault) {
    try {
      const result = await api('/api/custom?resource=ingressclasses.networking.k8s.io'), items = result.items || [], target = items.find(item => item.metadata?.name === name); if (!target) throw new Error('IngressClass 已不存在');
      const affected = makeDefault ? items.filter(item => item.metadata?.name === name || item.metadata?.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true') : [target];
      await applyObjects(affected.map(source => { const object = copyForApply(source); object.metadata.annotations = {...(object.metadata.annotations || {}), 'ingressclass.kubernetes.io/is-default-class': String(makeDefault && source.metadata.name === name)}; return object; }));
      await load(false); toast(makeDefault ? `${name} 已设为默认 IngressClass` : `${name} 已取消默认设置`);
    } catch (cause) { toast(cause.message); }
  };
  window.networkResourceDetailV56 = async function(kind, namespace, name) {
    const def = networkDefs[kind]; if (!def) return;
    try {
      const resource = await fetchNetwork(kind, namespace, name); if (!resource) return toast(`${def.title} 已不存在`);
      const clusterScoped = kind.endsWith('class'), isDefault = kind === 'ingressclass' && resource.metadata?.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true', actions = [];
      if (kind === 'ingressclass') actions.push({label: isDefault ? '取消默认 IngressClass' : '设为默认 IngressClass', run: overlay => closeThen(overlay, () => toggleDefaultIngressClassV56(name, !isDefault))});
      actions.push({label: '查看 / 修改 YAML', run: overlay => closeThen(overlay, () => yaml(def.apiKind, clusterScoped ? '' : namespace, name))}, {label: '资源诊断', run: overlay => closeThen(overlay, () => resourceDescribe(def.apiKind, clusterScoped ? '' : namespace, name))}, {label: `删除 ${def.title}`, danger: true, run: overlay => closeThen(overlay, () => del(def.apiKind, clusterScoped ? '' : namespace, name))});
      let body = '';
      if (kind === 'ingress') {
        const rules = (resource.spec?.rules || []).flatMap(rule => (rule.http?.paths || []).map(path => ({host: rule.host || '*', path: path.path || '/', type: path.pathType || 'Prefix', service: path.backend?.service?.name || '—', port: path.backend?.service?.port?.number || path.backend?.service?.port?.name || '—'})));
        const addresses = (resource.status?.loadBalancer?.ingress || []).map(item => item.ip || item.hostname).filter(Boolean);
        body = `<div class="detail-metrics"><div><span>IngressClass</span><b>${e(resource.spec?.ingressClassName || '默认')}</b></div><div><span>规则</span><b>${rules.length}</b></div><div><span>TLS</span><b>${(resource.spec?.tls || []).length}</b></div><div><span>地址</span><b>${e(addresses.join(', ') || 'Pending')}</b></div></div><section class="section-box"><h4>路由规则</h4><div class="table-wrap"><table class="resource-table compact-table"><thead><tr><th>Host</th><th>Path</th><th>PathType</th><th>后端 Service</th></tr></thead><tbody>${rules.map(rule => `<tr><td>${e(rule.host)}</td><td>${e(rule.path)}</td><td>${e(rule.type)}</td><td>${e(rule.service)}:${e(rule.port)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty-state">没有路由规则</td></tr>'}</tbody></table></div></section>`;
      } else {
        const accepted = (resource.status?.conditions || []).find(item => item.type === 'Accepted'), parameter = resource.spec?.parameters || resource.spec?.parametersRef;
        body = `<div class="detail-metrics"><div><span>作用域</span><b>集群</b></div><div><span>Controller</span><b>${e(resource.spec?.controller || resource.spec?.controllerName || '—')}</b></div><div><span>状态</span><b>${e(accepted ? `${accepted.reason || accepted.type} · ${accepted.status}` : kind === 'ingressclass' ? isDefault ? '默认类' : '可用' : '等待 Controller')}</b></div><div><span>创建时间</span><b>${e(displayTime(resource.metadata?.creationTimestamp))}</b></div></div><section class="section-box"><h4>参数引用</h4><div class="detail-lines"><div><span>API Group</span><b>${e(parameter?.apiGroup || parameter?.group || '—')}</b></div><div><span>Kind</span><b>${e(parameter?.kind || '—')}</b></div><div><span>Namespace</span><b>${e(parameter?.namespace || '集群级')}</b></div><div><span>Name</span><b>${e(parameter?.name || '—')}</b></div></div></section>`;
      }
      detail({title: name, subtitle: `${def.title}${namespace ? ` · ${namespace}` : ' · 集群级'}`, className: 'network-resource-detail-v56', actions, body});
    } catch (cause) { toast(cause.message); }
  };
  function enhanceNetworkRows() {
    const kind = localStorage.getItem('kubemanager.networkKind') || 'service'; if (!networkDefs[kind]) return;
    document.querySelectorAll('#networkRows tr').forEach(row => {
      if (row.dataset.resourceV56 === 'true' || row.querySelector('.empty-state')) return;
      const cell = row.querySelector('.resource-name') || row.cells?.[0], name = cell?.querySelector('b')?.textContent?.trim() || cell?.textContent?.trim(), actions = row.querySelector('.row-actions');
      const namespace = kind === 'ingress' ? row.cells?.[1]?.textContent?.trim() || 'default' : ''; if (!name || !actions) return;
      row.dataset.resourceV56 = 'true'; cell.classList.add('resource-name', 'clickable-name'); cell.onclick = () => networkResourceDetailV56(kind, namespace, name);
      const button = document.createElement('button'); button.type = 'button'; button.className = 'resource-v56-detail'; button.textContent = '详情'; button.onclick = () => networkResourceDetailV56(kind, namespace, name); actions.prepend(button);
    });
    window.enhancePlatformRowMenus?.(document.querySelector('#networkRows'));
  }
  const renderNetworkBeforeV56 = window.renderNetworkRows;
  if (typeof renderNetworkBeforeV56 === 'function') window.renderNetworkRows = function() { const result = renderNetworkBeforeV56(); enhanceNetworkRows(); return result; };
  const renderAdmissionBeforeV56 = window.renderAdmissionItems;
  if (typeof renderAdmissionBeforeV56 === 'function') window.renderAdmissionItems = function() {
    const result = renderAdmissionBeforeV56();
    document.querySelectorAll('#admissionRows tr').forEach(row => { const cell = row.querySelector('.resource-name'), name = cell?.querySelector('b')?.textContent?.trim(); if (cell && name) { cell.classList.add('clickable-name'); cell.onclick = () => admissionDetail(name); } });
    window.enhancePlatformRowMenus?.(document.querySelector('#admissionRows')); return result;
  };
  const moduleBeforeV56 = module;
  module = function(next) {
    const result = moduleBeforeV56(next);
    if (next === 'storage') enhanceStorageRows();
    if (next === 'configs') requestAnimationFrame(() => { enhanceConfigRows(); window.enhancePlatformRowMenus?.(document.querySelector('#moduleView')); });
    if (next === 'services') requestAnimationFrame(enhanceNetworkRows);
    return result;
  };
})();
