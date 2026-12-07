(() => {
  const managedKinds = new Set(['Deployment','StatefulSet','DaemonSet','ReplicaSet','Job','CronJob','Pod','Service']);
	const cascadeKinds = new Set(['deployment','statefulset','daemonset','replicaset','job','cronjob','pod']);

  function metadataBounds(lines) {
    const start = lines.findIndex(line => line === 'metadata:');
    if (start < 0) return null;
    let end = lines.length;
    for (let index = start + 1; index < lines.length; index += 1) {
      if (/^[A-Za-z][^:]*:/.test(lines[index])) { end = index; break; }
    }
    return {start, end};
  }

  function addMetadataMap(lines, bounds, key, values) {
    let mapLine = -1;
    for (let index = bounds.start + 1; index < bounds.end; index += 1) {
      if (lines[index] === `  ${key}:`) { mapLine = index; break; }
    }
    const section = lines.slice(bounds.start, bounds.end);
    const missing = values.filter(([name]) => !section.some(line => line.startsWith(`    ${name}:`)));
    if (!missing.length) return;
    const rows = missing.map(([name, value]) => `    ${name}: ${JSON.stringify(String(value))}`);
    if (mapLine >= 0) lines.splice(mapLine + 1, 0, ...rows);
    else {
      let anchor = bounds.start + 1;
      for (let index = bounds.start + 1; index < bounds.end; index += 1) {
        if (/^  (name|namespace):/.test(lines[index])) anchor = index + 1;
      }
      lines.splice(anchor, 0, `  ${key}:`, ...rows);
    }
  }

  function ownDocument(document, workloadName = '', workloadKind = '') {
    const kind = document.match(/^kind:\s*([^\s#]+)/m)?.[1] || '';
    if (!managedKinds.has(kind)) return document;
    const lines = document.split('\n');
    let bounds = metadataBounds(lines);
    if (!bounds) return document;
    addMetadataMap(lines, bounds, 'labels', [
	  ['kubemanager','carlo'],
      ['app.kubernetes.io/managed-by','kubemanager'],
      ['kubemanager.io/owner','carlo']
    ]);
    bounds = metadataBounds(lines);
    const annotations = [['kubemanager.io/created-by','carlo']];
    if (workloadName) annotations.push(['kubemanager.io/workload',workloadName]);
    if (workloadKind) annotations.push(['kubemanager.io/workload-kind',workloadKind]);
    addMetadataMap(lines, bounds, 'annotations', annotations);
    return lines.join('\n');
  }

  function markWorkloadManifest(value) {
    const documents = String(value || '').split(/^---\s*$/m);
    const mapBelow = (document, headerIndex) => {
      const lines = document.split('\n');
      if (headerIndex < 0) return {};
      const headerIndent = lines[headerIndex].match(/^\s*/)[0].length;
      const result = {};
      for (let index = headerIndex + 1; index < lines.length; index += 1) {
        if (!lines[index].trim() || lines[index].trimStart().startsWith('#')) continue;
        const indent = lines[index].match(/^\s*/)[0].length;
        if (indent <= headerIndent) break;
        if (indent !== headerIndent + 2) continue;
        const match = lines[index].trim().match(/^([^:#][^:]*):\s*(.+)$/);
        if (match) result[match[1].trim()] = scalar(match[2]);
      }
      return result;
    };
    const directMap = (document, key, deepest = false) => {
      const lines = document.split('\n');
      const matches = lines.map((line, index) => ({line,index,indent:line.match(/^\s*/)[0].length})).filter(item => item.line.trim() === `${key}:`);
      if (!matches.length) return {};
      const target = deepest ? matches.sort((left,right) => right.indent - left.indent)[0] : matches[0];
      return mapBelow(document, target.index);
    };
    const workloads = documents.map(document => {
      const kind = document.match(/^kind:\s*([^\s#]+)/m)?.[1] || '';
      if (!managedKinds.has(kind) || kind === 'Service') return null;
      return {
        document,
        kind,
        name: document.match(/^\s{2}name:\s*["']?([^\s"']+)/m)?.[1] || '',
        namespace: document.match(/^\s{2}namespace:\s*["']?([^\s"']+)/m)?.[1] || 'default',
        labels: directMap(document, 'labels', kind !== 'Pod')
      };
    }).filter(Boolean);
    return documents.map(document => {
      const kind = document.match(/^kind:\s*([^\s#]+)/m)?.[1] || '';
      const workload = workloads.find(item => item.document === document);
      if (workload) return ownDocument(document, workload.name, workload.kind);
      if (kind !== 'Service') return document;
      const namespace = document.match(/^\s{2}namespace:\s*["']?([^\s"']+)/m)?.[1] || 'default';
      const selector = directMap(document, 'selector');
      const matches = workloads.filter(workload => workload.namespace === namespace && Object.keys(selector).length && Object.entries(selector).every(([key,value]) => workload.labels[key] === value));
      return matches.length === 1 ? ownDocument(document, matches[0].name, matches[0].kind) : ownDocument(document);
    }).join('\n---\n');
  }

  function scalar(value) {
    const trimmed = String(value || '').trim();
    if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
      try { return JSON.parse(trimmed); } catch (_) { return trimmed.slice(1, -1); }
    }
    return trimmed;
  }

  function serviceReference(value) {
    const lines = String(value || '').split('\n');
    const namespace = scalar(lines.find(line => /^  namespace:/.test(line))?.split(':').slice(1).join(':')) || 'default';
    const selectorAt = lines.findIndex(line => line === '  selector:');
    if (selectorAt < 0) return null;
    const selector = {};
    for (let index = selectorAt + 1; index < lines.length; index += 1) {
      const match = lines[index].match(/^    ([^:#][^:]*):\s*(.+)$/);
      if (!match) break;
      selector[match[1].trim()] = scalar(match[2]);
    }
    if (!Object.keys(selector).length) return null;
    const candidates = [
      ...it('deployments').map(resource => ({kind:'Deployment', resource, labels:resource.spec?.template?.metadata?.labels || {}})),
      ...it('statefulsets').map(resource => ({kind:'StatefulSet', resource, labels:resource.spec?.template?.metadata?.labels || {}})),
      ...it('daemonsets').map(resource => ({kind:'DaemonSet', resource, labels:resource.spec?.template?.metadata?.labels || {}})),
      ...it('replicasets').map(resource => ({kind:'ReplicaSet', resource, labels:resource.spec?.template?.metadata?.labels || {}})),
      ...it('jobs.batch').map(resource => ({kind:'Job', resource, labels:resource.spec?.template?.metadata?.labels || {}})),
      ...it('cronjobs.batch').map(resource => ({kind:'CronJob', resource, labels:resource.spec?.jobTemplate?.spec?.template?.metadata?.labels || {}})),
      ...it('pods').map(resource => ({kind:'Pod', resource, labels:resource.metadata?.labels || {}}))
    ].filter(candidate => {
      if (ns(candidate.resource) !== namespace) return false;
      return Object.entries(selector).every(([key, value]) => candidate.labels[key] === value);
    });
    if (candidates.length !== 1) return null;
    return {name:candidates[0].resource.metadata.name, kind:candidates[0].kind};
  }

  document.addEventListener('click', event => {
    if (event.target.closest('#submitWorkload')) {
      const editor = document.querySelector('#reviewYaml');
      if (editor) editor.value = markWorkloadManifest(editor.value);
    }
    if (event.target.closest('#serviceSubmit')) {
      const editor = document.querySelector('#serviceYamlPreview');
	  if (editor) {
		const reference = serviceReference(editor.value);
		editor.value = ownDocument(editor.value, reference?.name || '', reference?.kind || '');
	  }
    }
  }, true);

  const previousDelete = del;
  del = function(kind, namespace, name) {
    const normalized = String(kind || '').toLowerCase();
    if (!cascadeKinds.has(normalized)) return previousDelete(kind, namespace, name);
    const linkedServices = it('services').filter(service =>
      ns(service) === namespace &&
	  service.metadata?.labels?.kubemanager === 'carlo' &&
      service.metadata?.labels?.['app.kubernetes.io/managed-by'] === 'kubemanager' &&
	  service.metadata?.labels?.['kubemanager.io/owner'] === 'carlo' &&
	  service.metadata?.annotations?.['kubemanager.io/workload'] === name &&
	  String(service.metadata?.annotations?.['kubemanager.io/workload-kind'] || '').toLowerCase() === normalized
    );
    if (!linkedServices.length) return previousDelete(kind, namespace, name);
    const contextParent = document.activeElement?.closest?.('.manage-modal')
      || [...document.querySelectorAll('.manage-modal.operation-context-parent')].at(-1)
      || null;
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal destructive-confirm-overlay';
    overlay.innerHTML = `<div class="manage-card destructive-confirm-card"><div class="manage-head"><div><h2>删除工作负载</h2><p>${e(namespace)} / ${e(name)}</p></div><button class="close" type="button">×</button></div><div class="destructive-warning"><b>发现 ${linkedServices.length} 个平台关联 Service</b><span>${linkedServices.map(service => e(service.metadata.name)).join('、')}</span></div><label class="inline-check cascade-service-choice"><input id="cascadeOwnedServices" type="checkbox" checked> 同时删除上述关联 Service</label><label class="destructive-name-field">输入资源名称 <code>${e(name)}</code> 以确认<input id="deleteOwnedWorkloadName" autocomplete="off" spellcheck="false" placeholder="${e(name)}"></label><div id="deleteOwnedWorkloadError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger destructive-submit" id="deleteOwnedWorkloadSubmit" type="button" disabled>确认删除</button></div></div>`;
    document.body.append(overlay);
    const close = () => overlay.remove();
    overlay.querySelectorAll('.close').forEach(button => button.onclick = close);
    overlay.onclick = event => { if (event.target === overlay) close(); };
    const input = overlay.querySelector('#deleteOwnedWorkloadName');
    const submit = overlay.querySelector('#deleteOwnedWorkloadSubmit');
    const error = overlay.querySelector('#deleteOwnedWorkloadError');
    input.oninput = () => { submit.disabled = input.value !== name; };
    submit.onclick = async () => {
      submit.disabled = true; error.classList.add('hidden'); submit.textContent = '正在删除…';
      try {
		const cascade = overlay.querySelector('#cascadeOwnedServices').checked;
		await api(`/api/resource?kind=${encodeURIComponent(normalized)}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}&cascadeServices=${cascade}`, {method:'DELETE'});
        close(); contextParent?.remove(); await load(false); toast('工作负载与所选关联服务已提交删除');
      } catch (cause) {
        error.textContent = cause.message; error.classList.remove('hidden'); submit.disabled = false; submit.textContent = '重试删除';
      }
    };
    requestAnimationFrame(() => input.focus());
    return overlay;
  };
})();
