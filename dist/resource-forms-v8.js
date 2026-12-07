// Resource-specific create/update forms. Only Kubernetes mutable workload fields
// are exposed by the update form; immutable identity and selector fields stay out.
(() => {
  const storageDefinitions = {
    pvc: {label: '持久卷声明 PVC', short: 'PVC', create: '创建 PVC'},
    pv: {label: '持久卷 PV', short: 'PV', create: '创建 PV'},
    sc: {label: '存储类 StorageClass', short: 'StorageClass', create: '创建 StorageClass'}
  };
  const currentStorageDefinition = () => storageDefinitions[storageKind] || storageDefinitions.pvc;
  const previousModule = module;
  module = function(name) {
    if (name === 'storage') {
      const current = currentStorageDefinition();
      cfg.storage = [current.label, '', current.create];
    }
    previousModule(name);
    if (name === 'storage') {
      const current = currentStorageDefinition();
      const heading = document.querySelector('#moduleView .module-toolbar h1');
      const button = document.querySelector('#createBtn');
      if (heading) heading.textContent = current.label;
      if (button) {
        button.textContent = `＋ ${current.create}`;
        button.onclick = storageCreate;
      }
      document.querySelector('#storageYamlBtn')?.remove();
    }
  };

  const optionList = (values, selected = '') => values.map(value => `<option value="${e(value)}" ${value === selected ? 'selected' : ''}>${e(value)}</option>`).join('');
  const quote = value => JSON.stringify(String(value));
  const capacities = ['1Gi', '5Gi', '10Gi', '20Gi', '50Gi', '100Gi', '500Gi', '1Ti'];
  const accessModes = ['ReadWriteOnce', 'ReadWriteMany', 'ReadOnlyMany', 'ReadWriteOncePod'];

  storageCreate = function() {
    const type = storageKind;
    const title = currentStorageDefinition().short;
    const namespaces = it('namespaces').map(x => x.metadata.name);
    const classes = it('storageclasses.storage.k8s.io').map(x => x.metadata.name);
    const availablePVs = it('persistentvolumes').filter(x => x.status?.phase === 'Available').map(x => x.metadata.name);
    const provisioners = [...new Set([...it('storageclasses.storage.k8s.io').map(x => x.provisioner), 'nfs.csi.k8s.io', 'hostpath.csi.k8s.io'].filter(Boolean))];
    const labelKeys = [...new Set(it('nodes').flatMap(x => Object.keys(x.metadata.labels || {})))];
    const m = document.createElement('div');
    m.className = 'manage-modal';
    const yamlSamples = {
      pvc: `apiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: app-storage\n  namespace: default\nspec:\n  accessModes: [ReadWriteOnce]\n  resources:\n    requests:\n      storage: 10Gi\n`,
      pv: `apiVersion: v1\nkind: PersistentVolume\nmetadata:\n  name: app-pv\nspec:\n  capacity:\n    storage: 10Gi\n  accessModes: [ReadWriteOnce]\n  persistentVolumeReclaimPolicy: Retain\n  nfs:\n    server: 10.0.0.10\n    path: /exports/app\n`,
      sc: `apiVersion: storage.k8s.io/v1\nkind: StorageClass\nmetadata:\n  name: custom-storage\nprovisioner: nfs.csi.k8s.io\nreclaimPolicy: Delete\nvolumeBindingMode: WaitForFirstConsumer\nallowVolumeExpansion: true\n`
    };
    m.innerHTML = `<div class="manage-card storage-create-card"><div class="manage-head"><div><h2>创建 ${title}</h2></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="create-modes"><button class="on" data-storage-mode="form" type="button">表单创建</button><button data-storage-mode="yaml" type="button">YAML 创建</button></div><div id="storageFormMode"><div id="storageFields"></div></div><div id="storageYamlMode" class="hidden"><textarea id="storageCreateYaml" class="yaml-editor yaml-mode" spellcheck="false" placeholder="${e(yamlSamples[type])}"></textarea></div><div id="storageCreateError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="saveStorage">校验并创建 ${title}</button></div></div>`;
    document.body.appendChild(m);
    const value = id => m.querySelector(id)?.value || '';
    const modes = optionList(accessModes, 'ReadWriteOnce');
    const sizes = optionList(capacities, '10Gi');
    let createMode = 'form';
    m.querySelectorAll('[data-storage-mode]').forEach(button => button.onclick = () => {
      createMode = button.dataset.storageMode;
      m.querySelectorAll('[data-storage-mode]').forEach(item => item.classList.toggle('on', item === button));
      m.querySelector('#storageFormMode').classList.toggle('hidden', createMode !== 'form');
      m.querySelector('#storageYamlMode').classList.toggle('hidden', createMode !== 'yaml');
    });

    if (type === 'pvc') m.querySelector('#storageFields').innerHTML = `<div class="form-grid"><label>名称<input id="storageName" placeholder="输入 PVC 名称"></label><label>命名空间<select id="storageNs">${optionList(namespaces, 'default')}</select></label><label>申请容量<select id="storageSize">${sizes}</select></label><label>访问模式<select id="storageMode">${modes}</select></label><label>StorageClass<select id="storageClass"><option value="">集群默认</option>${optionList(classes)}</select></label><label>卷模式<select id="volumeMode"><option>Filesystem</option><option>Block</option></select></label><label>绑定方式<select id="bindMode"><option value="auto">自动供给 / 绑定</option><option value="pv">绑定已有 PV</option><option value="clone">克隆已有 PVC</option><option value="snapshot">从 VolumeSnapshot 恢复</option></select></label><label id="bindTargetWrap" class="hidden">目标资源<input id="bindTarget" placeholder="资源名称"></label></div>`;
    if (type === 'pv') m.querySelector('#storageFields').innerHTML = `<div class="form-grid"><label>名称<input id="storageName" placeholder="输入 PV 名称"></label><label>容量<select id="storageSize">${sizes}</select></label><label>访问模式<select id="storageMode">${modes}</select></label><label>回收策略<select id="reclaim"><option>Retain</option><option>Delete</option></select></label><label>StorageClass<select id="storageClass"><option value="">不指定</option>${optionList(classes)}</select></label><label>卷模式<select id="volumeMode"><option>Filesystem</option><option>Block</option></select></label><label>卷来源<select id="pvSource"><option value="nfs">NFS</option><option value="hostPath">HostPath</option><option value="local">Local</option></select></label><label id="mountPresetWrap">NFS 挂载选项<select id="mountPreset"><option value="">默认</option><option value="hard,nfsvers=4.1">NFS 4.1 hard</option><option value="soft,timeo=30">NFS soft</option></select></label><label>节点亲和标签<select id="affinityKey"><option value="">不限制节点</option><option value="kubernetes.io/hostname">kubernetes.io/hostname</option>${optionList(labelKeys)}</select></label><label>节点亲和值<input id="affinityValue" placeholder="可选"></label><div id="pvSourceFields" class="full"></div></div>`;
    if (type === 'sc') m.querySelector('#storageFields').innerHTML = `<div class="form-grid"><label>名称<input id="storageName" placeholder="输入 StorageClass 名称"></label><label>Provisioner<select id="provisioner"><option value="">请选择</option>${optionList(provisioners)}</select></label><label>回收策略<select id="reclaim"><option>Delete</option><option>Retain</option></select></label><label>卷绑定模式<select id="binding"><option>WaitForFirstConsumer</option><option>Immediate</option></select></label><label>允许卷扩容<select id="expansion"><option value="true">是</option><option value="false">否</option></select></label><label>设为默认类<select id="defaultClass"><option value="false">否</option><option value="true">是</option></select></label><label class="full">高级参数（可选）<textarea id="parameters" class="mini-area" placeholder="每行 KEY=VALUE"></textarea></label><label class="full">挂载选项（可选）<textarea id="mountOptions" class="mini-area" placeholder="每行一项"></textarea></label></div>`;

    const drawPVSource = () => {
      const box = m.querySelector('#pvSourceFields');
      if (!box) return;
      const source = value('#pvSource');
      const mountPresetWrap = m.querySelector('#mountPresetWrap');
      mountPresetWrap?.classList.toggle('hidden', source !== 'nfs');
      if (source !== 'nfs') m.querySelector('#mountPreset').value = '';
      box.innerHTML = source === 'hostPath'
        ? `<div class="form-grid"><label>节点路径<input id="sourcePath" placeholder="例如 /data/local"></label><label>路径类型<select id="pathType"><option>DirectoryOrCreate</option><option>Directory</option><option>FileOrCreate</option><option>File</option><option>Socket</option></select></label></div>`
        : source === 'local'
          ? `<div class="form-grid"><label class="full">本地路径<input id="sourcePath" placeholder="例如 /mnt/disks/data"></label></div>`
          : `<div class="form-grid"><label>NFS Server<input id="nfsServer" placeholder="10.0.0.10"></label><label>NFS 导出路径<input id="sourcePath" placeholder="例如 /exports/app"></label></div>`;
    };
    if (type === 'pv') { drawPVSource(); m.querySelector('#pvSource').onchange = drawPVSource; }
    if (type === 'pvc') m.querySelector('#bindMode').onchange = event => {
      const wrap = m.querySelector('#bindTargetWrap'), target = m.querySelector('#bindTarget');
      wrap.classList.toggle('hidden', event.target.value === 'auto');
      if (event.target.value === 'pv') { target.outerHTML = `<select id="bindTarget"><option value="">请选择可用 PV</option>${optionList(availablePVs)}</select>`; }
      else if (target.tagName === 'SELECT') target.outerHTML = '<input id="bindTarget" placeholder="资源名称">';
    };
    m.querySelectorAll('.close').forEach(x => x.onclick = () => m.remove());
    m.querySelector('#saveStorage').onclick = async () => {
      const button = m.querySelector('#saveStorage'), errorBox = m.querySelector('#storageCreateError');
      let yaml = createMode === 'yaml' ? value('#storageCreateYaml') : '';
      errorBox.classList.add('hidden');
      if (createMode === 'form' && type === 'pvc') {
        const bind = value('#bindMode'), target = value('#bindTarget');
        const source = bind === 'clone' && target ? `  dataSource:\n    apiGroup: ""\n    kind: PersistentVolumeClaim\n    name: ${quote(target)}\n` : bind === 'snapshot' && target ? `  dataSource:\n    apiGroup: snapshot.storage.k8s.io\n    kind: VolumeSnapshot\n    name: ${quote(target)}\n` : '';
        yaml = `apiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: ${quote(value('#storageName'))}\n  namespace: ${quote(value('#storageNs'))}\nspec:\n  accessModes: [${quote(value('#storageMode'))}]\n  volumeMode: ${quote(value('#volumeMode'))}\n  resources:\n    requests:\n      storage: ${quote(value('#storageSize'))}\n${value('#storageClass') ? `  storageClassName: ${quote(value('#storageClass'))}\n` : bind === 'pv' ? '  storageClassName: ""\n' : ''}${bind === 'pv' && target ? `  volumeName: ${quote(target)}\n` : ''}${source}`;
      }
      if (createMode === 'form' && type === 'pv') {
        const source = value('#pvSource'), sourcePath = value('#sourcePath').trim(), affinityKey = value('#affinityKey'), affinityValue = value('#affinityValue').trim();
        if (source === 'local' && (!sourcePath || !affinityKey || !affinityValue)) {
          errorBox.textContent = 'Local PV 必须填写本地路径，并配置节点亲和标签和标签值';
          errorBox.classList.remove('hidden');
          return;
        }
        const mounts = value('#mountPreset').split(',').filter(Boolean), affinity = affinityKey && affinityValue ? `  nodeAffinity:\n    required:\n      nodeSelectorTerms:\n      - matchExpressions:\n        - key: ${quote(affinityKey)}\n          operator: In\n          values: [${quote(affinityValue)}]\n` : '';
        const volumeSource = source === 'nfs'
          ? `  nfs:\n    server: ${quote(value('#nfsServer'))}\n    path: ${quote(sourcePath)}\n`
          : source === 'local'
            ? `  local:\n    path: ${quote(sourcePath)}\n`
            : `  hostPath:\n    path: ${quote(sourcePath)}\n    type: ${quote(value('#pathType'))}\n`;
        yaml = `apiVersion: v1\nkind: PersistentVolume\nmetadata:\n  name: ${quote(value('#storageName'))}\nspec:\n  capacity:\n    storage: ${quote(value('#storageSize'))}\n  accessModes: [${quote(value('#storageMode'))}]\n  volumeMode: ${quote(value('#volumeMode'))}\n  persistentVolumeReclaimPolicy: ${quote(value('#reclaim'))}\n${value('#storageClass') ? `  storageClassName: ${quote(value('#storageClass'))}\n` : ''}${mounts.length ? `  mountOptions: [${mounts.map(quote).join(', ')}]\n` : ''}${affinity}${volumeSource}`;
      }
      if (createMode === 'form' && type === 'sc') {
        const params = value('#parameters').split('\n').map(x => x.trim()).filter(Boolean).map(x => { const at = x.indexOf('='); return at > 0 ? `  ${quote(x.slice(0, at).trim())}: ${quote(x.slice(at + 1).trim())}` : ''; }).filter(Boolean).join('\n');
        const mounts = value('#mountOptions').split('\n').map(x => x.trim()).filter(Boolean).map(x => `  - ${quote(x)}`).join('\n');
        yaml = `apiVersion: storage.k8s.io/v1\nkind: StorageClass\nmetadata:\n  name: ${quote(value('#storageName'))}${value('#defaultClass') === 'true' ? '\n  annotations:\n    storageclass.kubernetes.io/is-default-class: "true"' : ''}\nprovisioner: ${quote(value('#provisioner'))}\nreclaimPolicy: ${quote(value('#reclaim'))}\nvolumeBindingMode: ${quote(value('#binding'))}\nallowVolumeExpansion: ${value('#expansion')}\n${params ? `parameters:\n${params}\n` : ''}${mounts ? `mountOptions:\n${mounts}\n` : ''}`;
      }
      if (!yaml.trim()) {
        errorBox.textContent = '请输入 YAML 内容';
        errorBox.classList.remove('hidden');
        return;
      }
      button.disabled = true;
      button.textContent = '校验中…';
      try {
        await api('/api/apply', { method: 'POST', headers: { 'Content-Type': 'text/yaml' }, body: yaml });
        m.remove();
        await load(false);
        module('storage');
        toast(`${title} 已创建`);
      } catch (error) {
        errorBox.textContent = error.message;
        errorBox.classList.remove('hidden');
        button.disabled = false;
        button.textContent = `校验并创建 ${title}`;
      }
    };
  };

  window.workloadFormEdit = function(key, namespace, name) {
    const resource = it(key).find(x => ns(x) === namespace && x.metadata.name === name);
    if (!resource) return toast('资源已不存在');
    const pod = resource.spec?.template?.spec || {}, containers = pod.containers || [], first = containers[0] || {}, resources = first.resources || {};
    const strategy = resource.spec?.strategy?.type || resource.spec?.updateStrategy?.type || 'RollingUpdate';
    const nodes = it('nodes').map(x => x.metadata.name), accounts = [...new Set(['default', ...it('pods').filter(x => ns(x) === namespace).map(x => x.spec?.serviceAccountName).filter(Boolean)])];
    const resourceOptions = (values, selected) => values.map(x => `<option value="${x}" ${x === (selected || '') ? 'selected' : ''}>${x || '不设置'}</option>`).join('');
    modal(`更新 ${workloadKinds[key]} · ${name}`, `<div class="immutable-note">名称、命名空间、Selector 等不可变字段不在此表单中。</div><div class="form-grid">${key === 'daemonsets' ? '' : `<label>副本数<input id="editReplicas" type="number" min="0" max="1000" value="${resource.spec?.replicas ?? 1}"></label>`}<label>更新策略<select id="editStrategy"><option ${strategy === 'RollingUpdate' ? 'selected' : ''}>RollingUpdate</option>${key === 'deployments' ? `<option ${strategy === 'Recreate' ? 'selected' : ''}>Recreate</option>` : ''}${key === 'statefulsets' ? `<option ${strategy === 'OnDelete' ? 'selected' : ''}>OnDelete</option>` : ''}</select></label><label>ServiceAccount<select id="editServiceAccount">${optionList(accounts, pod.serviceAccountName || 'default')}</select></label><label>指定节点<select id="editNode"><option value="">不指定</option>${optionList(nodes, pod.nodeSelector?.['kubernetes.io/hostname'] || '')}</select></label><label>容器<select id="editContainer">${containers.map((c, i) => `<option value="${i}">${e(c.name)}</option>`).join('')}</select></label><label>镜像拉取策略<select id="editPull"><option ${first.imagePullPolicy === 'IfNotPresent' ? 'selected' : ''}>IfNotPresent</option><option ${first.imagePullPolicy === 'Always' ? 'selected' : ''}>Always</option><option ${first.imagePullPolicy === 'Never' ? 'selected' : ''}>Never</option></select></label><label>CPU Request<select id="editCpuReq">${resourceOptions(['','50m','100m','250m','500m','1','2','4'], resources.requests?.cpu)}</select></label><label>CPU Limit<select id="editCpuLim">${resourceOptions(['','100m','250m','500m','1','2','4','8'], resources.limits?.cpu)}</select></label><label>内存 Request<select id="editMemReq">${resourceOptions(['','64Mi','128Mi','256Mi','512Mi','1Gi','2Gi','4Gi'], resources.requests?.memory)}</select></label><label>内存 Limit<select id="editMemLim">${resourceOptions(['','128Mi','256Mi','512Mi','1Gi','2Gi','4Gi','8Gi'], resources.limits?.memory)}</select></label></div>`, async form => {
      const updated = structuredClone(resource), template = updated.spec.template.spec, index = +form.querySelector('#editContainer').value, container = template.containers[index];
      delete updated.status; ['managedFields','resourceVersion','uid','generation','creationTimestamp'].forEach(field => delete updated.metadata[field]);
      if (key !== 'daemonsets') updated.spec.replicas = +form.querySelector('#editReplicas').value;
      if (key === 'deployments') updated.spec.strategy = { ...(updated.spec.strategy || {}), type: form.querySelector('#editStrategy').value };
      else updated.spec.updateStrategy = { ...(updated.spec.updateStrategy || {}), type: form.querySelector('#editStrategy').value };
      template.serviceAccountName = form.querySelector('#editServiceAccount').value;
      template.nodeSelector = { ...(template.nodeSelector || {}) }; const node = form.querySelector('#editNode').value;
      if (node) template.nodeSelector['kubernetes.io/hostname'] = node; else delete template.nodeSelector['kubernetes.io/hostname'];
      if (!Object.keys(template.nodeSelector).length) delete template.nodeSelector;
      container.imagePullPolicy = form.querySelector('#editPull').value;
      const requests = {}, limits = {}; [['cpu','#editCpuReq',requests],['cpu','#editCpuLim',limits],['memory','#editMemReq',requests],['memory','#editMemLim',limits]].forEach(([keyName, selector, target]) => { const v = form.querySelector(selector).value; if (v) target[keyName] = v; });
      container.resources = {}; if (Object.keys(requests).length) container.resources.requests = requests; if (Object.keys(limits).length) container.resources.limits = limits;
      await api('/api/apply', { method: 'POST', headers: { 'Content-Type': 'text/yaml' }, body: JSON.stringify(updated) }); await load(false);
    }, '保存更新');
  };

  const previousActions = workloadActions;
  workloadActions = function(key, resource, replicas) {
    const namespace = e(ns(resource)), name = e(resource.metadata.name);
    return previousActions(key, resource, replicas).replace('<button onclick="workloadDetail', `<button onclick="workloadFormEdit('${key}','${namespace}','${name}')">更新</button><button onclick="workloadDetail`);
  };
})();
