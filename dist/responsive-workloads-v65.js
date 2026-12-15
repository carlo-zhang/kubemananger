/* Dense, queryable workload inventory with Kubernetes-aware derived columns. */
(() => {
  const workloadKeys = new Set([
    'deployments', 'statefulsets', 'daemonsets', 'jobs.batch',
    'cronjobs.batch', 'replicasets', 'replicasets.apps', 'pods'
  ]);
  const specialKeys = new Set(['jobs.batch', 'cronjobs.batch', 'replicasets', 'replicasets.apps']);
  const filterModes = new Set(['all', 'name', 'status', 'node', 'podIP', 'image']);
  const optionalColumnKeys = ['resources', 'metrics', 'gpu', 'node', 'restarts', 'labels', 'annotations', 'affinity'];
  const defaultColumns = {
    resources: true,
    metrics: false,
    gpu: false,
    node: true,
    restarts: true,
    labels: false,
    annotations: false,
    affinity: false
  };
  const apiKinds = {
    deployments: 'Deployment', statefulsets: 'StatefulSet', daemonsets: 'DaemonSet',
    'jobs.batch': 'Job', 'cronjobs.batch': 'CronJob', replicasets: 'ReplicaSet',
    'replicasets.apps': 'ReplicaSet', pods: 'Pod'
  };
  const modeLabels = {all: '全部', name: '名称', status: '运行状态', node: '节点', podIP: 'Pod IP', image: '镜像'};
  const columnLabels = {
    resources: '请求 / 限制', metrics: '资源使用率', gpu: 'GPU', node: '运行节点',
    restarts: '重启次数', labels: '标签', annotations: '注解', affinity: '亲和性 / 调度'
  };

  const previousView = workloadsView;
  const previousRender = renderWorkloadTable;
  const previousModule = module;
  const previousClearFilters = clearCurrentFilters;
  const previousWorkloadDetail = workloadDetail;
  const previousEditor = window.workloadFormEditV9;

  let filterMode = localStorage.getItem('kubemanager.workloadFilterMode.v69') || 'all';
  if (!filterModes.has(filterMode)) filterMode = 'all';
  let filterValue = localStorage.getItem('kubemanager.workloadFilterValue.v69');
  if (filterValue === null) filterValue = workloadSearch || '';
  // Earlier versions stored the status code in the keyword field.
  let statusValue = localStorage.getItem('kubemanager.workloadStatusValue') ?? '';
  if (filterMode === 'status' && localStorage.getItem('kubemanager.workloadStatusValue') === null) {
    statusValue = filterValue;
    filterValue = '';
  }
  let visibleColumns = loadColumnSettings();
  let metricsSnapshot = null;
  let metricsCluster = '';
  let metricsRequest = null;
  let detailReturnTarget = null;
  let workloadPage = 1;
  let workloadPageKey = workloadKind;
  let workloadPageSize = [10,20,50,100].includes(Number(localStorage.getItem('kubemanager.workloadPageSize.v65'))) ? Number(localStorage.getItem('kubemanager.workloadPageSize.v65')) : 10;

  function loadColumnSettings() {
    try {
      const stored = JSON.parse(localStorage.getItem('kubemanager.workloadColumns.v65') || '{}');
      return Object.fromEntries(optionalColumnKeys.map(key => [key, typeof stored[key] === 'boolean' ? stored[key] : defaultColumns[key]]));
    } catch (_) {
      return {...defaultColumns};
    }
  }

  function saveFilter() {
    localStorage.setItem('kubemanager.workloadFilterMode.v69', filterMode);
    localStorage.setItem('kubemanager.workloadFilterValue.v69', filterValue);
    workloadSearch = filterMode === 'name' ? filterValue : '';
    localStorage.setItem('kubemanager.workloadStatusValue', statusValue);
    workloadStatus = filterMode === 'status' ? (statusValue || 'all') : 'all';
    persistWorkloadFilters?.();
  }

  function number(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function objectEntries(value) {
    return value && typeof value === 'object' ? Object.entries(value) : [];
  }

  function ownerMatches(child, kind, owner) {
    return (child.metadata?.ownerReferences || []).some(reference => reference.kind === kind && (
      (owner.metadata?.uid && reference.uid === owner.metadata.uid) ||
      reference.name === owner.metadata?.name
    ));
  }

  function selectorMatches(resource, pod) {
    const selector = resource.spec?.selector?.matchLabels || {};
    const entries = objectEntries(selector);
    return entries.length > 0 && entries.every(([key, value]) => pod.metadata?.labels?.[key] === value);
  }

  function directPods(resource, ownerKind) {
    const pods = it('pods').filter(pod => ns(pod) === ns(resource));
    const owned = pods.filter(pod => ownerMatches(pod, ownerKind, resource));
    return owned.length ? owned : pods.filter(pod => selectorMatches(resource, pod));
  }

  function relatedPods(key, resource) {
    if (!resource) return [];
    if (key === 'pods') return [resource];
    if (key === 'jobs.batch') return directPods(resource, 'Job');
    if (key === 'cronjobs.batch') {
      const jobs = it('jobs.batch').filter(job => ns(job) === ns(resource) && ownerMatches(job, 'CronJob', resource));
      const seen = new Set();
      return jobs.flatMap(job => directPods(job, 'Job')).filter(pod => {
        const id = pod.metadata?.uid || `${ns(pod)}/${pod.metadata?.name}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }
    if (key === 'replicasets' || key === 'replicasets.apps') return directPods(resource, 'ReplicaSet');
    return it('pods').filter(pod => ns(pod) === ns(resource) && selectorMatches(resource, pod));
  }

  function templateSpec(key, resource) {
    if (key === 'pods') return resource.spec || {};
    if (key === 'cronjobs.batch') return resource.spec?.jobTemplate?.spec?.template?.spec || {};
    return resource.spec?.template?.spec || {};
  }

  function templateMetadata(key, resource) {
    if (key === 'pods') return resource.metadata || {};
    if (key === 'cronjobs.batch') return resource.spec?.jobTemplate?.spec?.template?.metadata || {};
    return resource.spec?.template?.metadata || {};
  }

  function condition(resource, type) {
    return (resource.status?.conditions || []).find(item => item.type === type && item.status === 'True');
  }

  function stateFor(key, resource) {
    if (key === 'pods') {
      const phase = resource.status?.phase || 'Unknown';
      const waiting = (resource.status?.containerStatuses || []).find(item => item.state?.waiting)?.state?.waiting?.reason;
      const terminated = (resource.status?.containerStatuses || []).find(item => item.state?.terminated)?.state?.terminated?.reason;
      return {code: phase, label: waiting || terminated || phase, tone: phase === 'Running' || phase === 'Succeeded' ? 'success' : phase === 'Failed' ? 'danger' : 'pending'};
    }
    if (key === 'jobs.batch') {
      if (condition(resource, 'Failed')) return {code: 'Failed', label: '执行失败', tone: 'danger'};
      if (condition(resource, 'Complete')) return {code: 'Completed', label: '已完成', tone: 'success'};
      if (resource.spec?.suspend === true) return {code: 'Suspended', label: '已暂停', tone: 'stopped'};
      if (number(resource.status?.active) > 0) return {code: 'Running', label: '执行中', tone: 'active'};
      return {code: 'Pending', label: '等待调度', tone: 'pending'};
    }
    if (key === 'cronjobs.batch') {
      if (resource.spec?.suspend === true) return {code: 'Suspended', label: '调度已暂停', tone: 'stopped'};
      if ((resource.status?.active || []).length) return {code: 'Running', label: '正在执行', tone: 'active'};
      const jobs = it('jobs.batch').filter(job => ns(job) === ns(resource) && ownerMatches(job, 'CronJob', resource));
      const latest = jobs.sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')))[0];
      if (latest && condition(latest, 'Failed')) return {code: 'Failed', label: '最近执行失败', tone: 'danger'};
      return resource.status?.lastScheduleTime
        ? {code: 'Ready', label: '等待下次调度', tone: 'success'}
        : {code: 'Pending', label: '尚未调度', tone: 'pending'};
    }
    const desired = key === 'daemonsets' ? number(resource.status?.desiredNumberScheduled) : number(resource.spec?.replicas);
    const ready = key === 'daemonsets' ? number(resource.status?.numberReady) : number(resource.status?.readyReplicas);
    const failed = condition(resource, 'ReplicaFailure') || condition(resource, 'Failed');
    if (failed) return {code: 'Progressing', label: failed.reason || '副本异常', tone: 'danger'};
    if (key !== 'daemonsets' && desired === 0) return {code: 'Stopped', label: '已停止', tone: 'stopped'};
    if (desired > 0 && ready === desired) return {code: 'Healthy', label: 'Ready', tone: 'success'};
    return {code: 'Progressing', label: `${ready}/${desired} 就绪`, tone: 'active'};
  }

  function statusOptions() {
    if (workloadKind === 'pods') return [['', '全部状态'], ['Running', '运行中'], ['Pending', '等待中'], ['Succeeded', '已完成'], ['Failed', '失败'], ['Unknown', '未知']];
    if (workloadKind === 'jobs.batch') return [['', '全部状态'], ['Running', '执行中'], ['Pending', '等待调度'], ['Completed', '已完成'], ['Suspended', '已暂停'], ['Failed', '执行失败']];
    if (workloadKind === 'cronjobs.batch') return [['', '全部状态'], ['Ready', '等待调度'], ['Running', '正在执行'], ['Pending', '尚未调度'], ['Suspended', '已暂停'], ['Failed', '最近失败']];
    return [['', '全部状态'], ['Healthy', '运行中'], ['Progressing', '更新中 / 异常'], ['Stopped', '已停止']];
  }

  function imagesFor(key, resource) {
    return (templateSpec(key, resource).containers || []).map(container => container.image).filter(Boolean);
  }

  function progressFor(key, resource, pods) {
    if (key === 'pods') {
      const statuses = resource.status?.containerStatuses || [];
      return {main: `${statuses.filter(item => item.ready).length} / ${(resource.spec?.containers || []).length}`, note: '容器就绪'};
    }
    if (key === 'jobs.batch') return {main: `${number(resource.status?.succeeded)} / ${number(resource.spec?.completions ?? 1)}`, note: `${number(resource.status?.active)} 活动 · ${pods.length} Pods`};
    if (key === 'cronjobs.batch') return {main: resource.spec?.schedule || '—', note: `${(resource.status?.active || []).length} 活动 · ${pods.length} Pods`};
    if (key === 'daemonsets') return {main: `${number(resource.status?.numberReady)} / ${number(resource.status?.desiredNumberScheduled)}`, note: `${number(resource.status?.numberAvailable)} 可用`};
    return {main: `${number(resource.status?.readyReplicas)} / ${number(resource.spec?.replicas)}`, note: `${number(resource.status?.availableReplicas)} 可用 · ${pods.length} Pods`};
  }

  function parseCPU(value) {
    const text = String(value || '').trim();
    if (!text) return 0;
    if (text.endsWith('n')) return number(text.slice(0, -1)) / 1e6;
    if (text.endsWith('u')) return number(text.slice(0, -1)) / 1e3;
    if (text.endsWith('m')) return number(text.slice(0, -1));
    return number(text) * 1000;
  }

  function parseMemory(value) {
    const text = String(value || '').trim();
    if (!text) return 0;
    const match = text.match(/^([0-9.]+)(Ei|Pi|Ti|Gi|Mi|Ki|E|P|T|G|M|K|k|m)?$/);
    if (!match) return 0;
    const units = {m:.001, k:1e3, K:1e3, M:1e6, G:1e9, T:1e12, P:1e15, E:1e18, Ki:1024, Mi:1048576, Gi:1073741824, Ti:1099511627776, Pi:1125899906842624, Ei:1152921504606846976};
    return number(match[1]) * (units[match[2]] || 1);
  }

  function formatCPU(milli) {
    if (!milli) return '—';
    if (milli < 1000) return `${Math.round(milli * 10) / 10}m`;
    return `${Math.round(milli / 10) / 100}C`;
  }

  function formatMemory(bytes) {
    if (!bytes) return '—';
    const units = [['Ti', 1099511627776], ['Gi', 1073741824], ['Mi', 1048576], ['Ki', 1024]];
    const unit = units.find(([, size]) => bytes >= size) || ['B', 1];
    const value = bytes / unit[1];
    return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10}${unit[0]}`;
  }

  function aggregateResources(spec) {
    const regular = spec.containers || [];
    const init = spec.initContainers || [];
    const totals = {requestCPU: 0, limitCPU: 0, requestMemory: 0, limitMemory: 0};
    regular.forEach(container => {
      totals.requestCPU += parseCPU(container.resources?.requests?.cpu);
      totals.limitCPU += parseCPU(container.resources?.limits?.cpu);
      totals.requestMemory += parseMemory(container.resources?.requests?.memory);
      totals.limitMemory += parseMemory(container.resources?.limits?.memory);
    });
    const initMax = init.reduce((max, container) => ({
      requestCPU: Math.max(max.requestCPU, parseCPU(container.resources?.requests?.cpu)),
      limitCPU: Math.max(max.limitCPU, parseCPU(container.resources?.limits?.cpu)),
      requestMemory: Math.max(max.requestMemory, parseMemory(container.resources?.requests?.memory)),
      limitMemory: Math.max(max.limitMemory, parseMemory(container.resources?.limits?.memory))
    }), {requestCPU: 0, limitCPU: 0, requestMemory: 0, limitMemory: 0});
    Object.keys(totals).forEach(key => { totals[key] = Math.max(totals[key], initMax[key]); });
    totals.requestCPU += parseCPU(spec.overhead?.cpu);
    totals.requestMemory += parseMemory(spec.overhead?.memory);
    const detail = [...regular, ...init.map(container => ({...container, name: `init/${container.name}`}))].map(container => {
      const requests = container.resources?.requests || {};
      const limits = container.resources?.limits || {};
      return `${container.name}: request ${requests.cpu || '—'} / ${requests.memory || '—'}, limit ${limits.cpu || '—'} / ${limits.memory || '—'}`;
    }).join('\n');
    return {...totals, detail};
  }

  function metricForPods(pods) {
    if (!metricsSnapshot || metricsCluster !== currentClusterId) return null;
    return pods.reduce((total, pod) => {
      const row = metricsSnapshot.pods?.get(`${ns(pod)}/${pod.metadata?.name}`);
      if (row) {
        total.cpuMilli += number(row.cpuMilli);
        total.memoryBytes += number(row.memoryBytes);
        total.found += 1;
      }
      return total;
    }, {cpuMilli: 0, memoryBytes: 0, found: 0});
  }

  function metricPercent(usage, limitPerPod, requestPerPod, found) {
    if (!found) return null;
    const perPod = limitPerPod || requestPerPod;
    const capacity = perPod * found;
    if (!capacity) return null;
    return Math.max(0, usage / capacity * 100);
  }

  function percentText(value) {
    if (value === null || value === undefined || !Number.isFinite(value)) return '—';
    if (value > 0 && value < 1) return '<1%';
    return `${Math.round(value)}%`;
  }

  function gpuDisplayName(resourceKey) {
    const key = String(resourceKey || '').toLowerCase();
    if (key.includes('nvidia')) return 'NVIDIA GPU';
    if (key.includes('amd')) return 'AMD GPU';
    if (key.includes('intel')) return 'Intel GPU';
    if (key.includes('ascend') || key.includes('huawei')) return 'Ascend NPU';
    return resourceKey;
  }

  function gpuResources(spec) {
    const regular = spec.containers || [];
    const init = spec.initContainers || [];
    const isAccelerator = key => /gpu|nvidia|amd|intel|ascend|huawei/i.test(key) && !/memory|shared/i.test(key);
    const values = container => {
      const requests = container.resources?.requests || {};
      const limits = container.resources?.limits || {};
      return [...new Set([...Object.keys(requests), ...Object.keys(limits)])].reduce((result, key) => {
        if (!isAccelerator(key)) return result;
        result[key] = Math.max(number(requests[key]), number(limits[key]));
        return result;
      }, {});
    };
    const regularTotals = regular.reduce((result, container) => {
      objectEntries(values(container)).forEach(([key, value]) => { result[key] = number(result[key]) + number(value); });
      return result;
    }, {});
    const initMaximums = init.reduce((result, container) => {
      objectEntries(values(container)).forEach(([key, value]) => { result[key] = Math.max(number(result[key]), number(value)); });
      return result;
    }, {});
    const resources = [...new Set([...Object.keys(regularTotals), ...Object.keys(initMaximums)])]
      .map(key => ({key, type:gpuDisplayName(key), count:Math.max(number(regularTotals[key]), number(initMaximums[key]))}))
      .filter(item => item.count > 0);
    return {resources, detail:resources.map(item => `${item.type}: ${item.count} (${item.key})`).join('\n')};
  }

  function requestMetrics() {
    if (!visibleColumns.metrics || typeof window.loadMetricsSnapshot !== 'function') return;
    if (metricsRequest || (metricsSnapshot && metricsCluster === currentClusterId)) return;
    const requestedCluster = currentClusterId;
    metricsRequest = Promise.resolve(window.loadMetricsSnapshot()).then(snapshot => {
      if (requestedCluster !== currentClusterId) return;
      metricsSnapshot = snapshot;
      metricsCluster = requestedCluster;
      if (view === 'applications') renderDenseTable();
    }).catch(() => {}).finally(() => { metricsRequest = null; });
  }

  function kvTooltip(values) {
    const entries = objectEntries(values).sort(([a], [b]) => a.localeCompare(b));
    return entries.length ? entries.map(([key, value]) => `${key}=${value}`).join('\n') : '无';
  }

  function affinitySummary(key, resource) {
    const spec = templateSpec(key, resource);
    const selectors = objectEntries(spec.nodeSelector);
    const nodeAffinity = spec.affinity?.nodeAffinity ? 1 : 0;
    const podAffinity = spec.affinity?.podAffinity ? 1 : 0;
    const antiAffinity = spec.affinity?.podAntiAffinity ? 1 : 0;
    const tolerations = spec.tolerations || [];
    const total = selectors.length + nodeAffinity + podAffinity + antiAffinity + tolerations.length;
    const lines = [
      ...selectors.map(([label, value]) => `节点标签: ${label}=${value}`),
      ...(nodeAffinity ? ['节点亲和性: 已配置'] : []),
      ...(podAffinity ? ['Pod 亲和性: 已配置'] : []),
      ...(antiAffinity ? ['Pod 反亲和性: 已配置'] : []),
      ...tolerations.map(item => `容忍: ${item.key || '*'} ${item.operator || 'Equal'} ${item.value || ''} ${item.effect || ''}`.trim())
    ];
    return {total, detail: lines.join('\n') || '未配置调度约束'};
  }

  function resourcesForCurrentKind() {
    let resources = it(workloadKind);
    if (workloadKind === 'pods' && Array.isArray(managedPodNames)) {
      const selected = new Set(managedPodNames);
      resources = resources.filter(resource => selected.has(resource.metadata?.name));
    }
    return resources.filter(resource => {
      if (workloadNamespace !== 'all' && ns(resource) !== workloadNamespace) return false;
      if (filterMode === 'status' && statusValue && stateFor(workloadKind, resource).code !== statusValue) return false;
      const query = filterValue.trim().toLowerCase();
      if (!query) return true;
      const pods = relatedPods(workloadKind, resource);
      if (filterMode === 'all' || filterMode === 'status') {
        const state = stateFor(workloadKind, resource);
        const metadata = templateMetadata(workloadKind, resource);
        const values = [
          resource.metadata?.name, ns(resource), state.code, state.label,
          ...pods.flatMap(pod => [pod.metadata?.name, pod.spec?.nodeName, pod.status?.podIP]),
          ...imagesFor(workloadKind, resource),
          ...objectEntries(resource.metadata?.labels).flat(),
          ...objectEntries(metadata.labels).flat()
        ];
        return values.some(value => String(value || '').toLowerCase().includes(query));
      }
      if (filterMode === 'name') return String(resource.metadata?.name || '').toLowerCase().includes(query);
      if (filterMode === 'node') return pods.some(pod => String(pod.spec?.nodeName || '').toLowerCase().includes(query));
      if (filterMode === 'podIP') return pods.some(pod => String(pod.status?.podIP || '').toLowerCase().includes(query));
      if (filterMode === 'image') return imagesFor(workloadKind, resource).some(image => image.toLowerCase().includes(query));
      return true;
    });
  }

  function statusBadge(state) {
    return `<span class="workload-state-v65 ${e(state.tone)}"><i></i>${e(state.label)}</span>`;
  }

  function detailHandler(key, namespace, name) {
    if (key === 'pods') return `podDetail('${e(namespace)}','${e(name)}')`;
    if (specialKeys.has(key)) return `batchWorkloadDetail('${e(key)}','${e(namespace)}','${e(name)}')`;
    return `workloadDetail('${e(key)}','${e(namespace)}','${e(name)}')`;
  }

  function manageHandler(key, namespace, name) {
    if (key === 'pods') return `podDetail('${e(namespace)}','${e(name)}')`;
    if (specialKeys.has(key)) return `batchWorkloadManage('${e(key)}','${e(namespace)}','${e(name)}')`;
    return `workloadManage('${e(key)}','${e(namespace)}','${e(name)}')`;
  }

  function rowActions(key, resource, pods) {
    const namespace = ns(resource);
    const name = resource.metadata?.name;
    const hasPod = pods.length > 0;
    return `<div class="row-actions workload-dense-actions">
      <button type="button" class="workload-icon-action" title="查看容器日志" aria-label="查看容器日志" ${hasPod ? `onclick="workloadV65PodAction('${e(key)}','${e(namespace)}','${e(name)}','logs')"` : 'disabled'}>≡</button>
      <button type="button" class="workload-icon-action terminal" title="打开容器终端" aria-label="打开容器终端" ${hasPod ? `onclick="workloadV65PodAction('${e(key)}','${e(namespace)}','${e(name)}','terminal')"` : 'disabled'}>&gt;_</button>
      <button type="button" class="workload-icon-action manage" title="管理 ${e(apiKinds[key] || key)}" aria-label="管理 ${e(apiKinds[key] || key)}" onclick="${manageHandler(key, namespace, name)}">⋯</button>
    </div>`;
  }

  function workloadRow(resource) {
    const key = workloadKind;
    const namespace = ns(resource);
    const name = resource.metadata?.name || '';
    const pods = relatedPods(key, resource);
    const state = stateFor(key, resource);
    const progress = progressFor(key, resource, pods);
    const images = imagesFor(key, resource);
    const spec = templateSpec(key, resource);
    const metadata = templateMetadata(key, resource);
    const resources = aggregateResources(spec);
    const metric = metricForPods(pods);
    const gpu = gpuResources(spec);
    const nodes = [...new Set(pods.map(pod => pod.spec?.nodeName).filter(Boolean))];
    const podIPs = [...new Set(pods.map(pod => pod.status?.podIP).filter(Boolean))];
    const restarts = pods.reduce((sum, pod) => sum + (pod.status?.containerStatuses || []).reduce((row, status) => row + number(status.restartCount), 0), 0);
    const labels = resource.metadata?.labels || metadata.labels || {};
    const annotations = resource.metadata?.annotations || metadata.annotations || {};
    const affinity = affinitySummary(key, resource);
    const selectionID = `${key}/${namespace}/${name}`;
    const checked = window.workloadBatchSelection?.has(selectionID);
    const cells = [];
    cells.push(`<td class="select-column"><input type="checkbox" data-workload-id="${e(selectionID)}" ${checked ? 'checked' : ''} onchange="toggleWorkloadBatch(this)" aria-label="选择 ${e(name)}"></td>`);
    cells.push(`<td class="resource-name workload-name-cell"><button type="button" class="workload-name-button" onclick="${detailHandler(key, namespace, name)}" title="查看 ${e(apiKinds[key] || key)} 详情"><b class="workload-truncated-v77" title="${e(name)}">${e(name)}</b><span>${e(apiKinds[key] || key)}</span></button></td>`);
    cells.push(`<td class="workload-namespace-cell"><span class="badge info" title="命名空间 ${e(namespace)}">${e(namespace)}</span></td>`);
    cells.push(`<td>${statusBadge(state)}</td>`);
    const progressDetail = `${progress.main}${progress.note ? `\n${progress.note}` : ''}`;
    const imageDetail = images.join('\n') || '未声明镜像';
    const resourceDetail = resources.detail || '未配置容器资源';
    cells.push(`<td class="workload-progress" title="${e(progressDetail)}"><b class="workload-truncated-v77" title="${e(progressDetail)}">${e(progress.main)}</b><small class="workload-truncated-v77" title="${e(progressDetail)}">${e(progress.note)}</small></td>`);
    cells.push(`<td class="workload-image-cell" title="${e(imageDetail)}"><span class="workload-truncated-v77" title="${e(imageDetail)}" tabindex="0">${e(images[0] || '—')}</span>${images.length > 1 ? `<small class="workload-truncated-v77" title="${e(imageDetail)}">另有 ${images.length - 1} 个镜像</small>` : ''}</td>`);
    if (visibleColumns.resources) cells.push(`<td class="workload-resource-cell" title="${e(resourceDetail)}"><span class="workload-truncated-v77" title="${e(resourceDetail)}" tabindex="0">请求 ${e(formatCPU(resources.requestCPU))} · ${e(formatMemory(resources.requestMemory))}</span><small class="workload-truncated-v77" title="${e(resourceDetail)}">限制 ${e(formatCPU(resources.limitCPU))} · ${e(formatMemory(resources.limitMemory))}</small></td>`);
    if (visibleColumns.metrics) {
      const cpuPercent = metric?.found ? metricPercent(metric.cpuMilli, resources.limitCPU, resources.requestCPU, metric.found) : null;
      const memoryPercent = metric?.found ? metricPercent(metric.memoryBytes, resources.limitMemory, resources.requestMemory, metric.found) : null;
      const cpuBase = resources.limitCPU ? 'Limit' : resources.requestCPU ? 'Request' : '未配置基准';
      const memoryBase = resources.limitMemory ? 'Limit' : resources.requestMemory ? 'Request' : '未配置基准';
      const title = metric?.found
        ? `metrics-server · ${metric.found} 个 Pod\nCPU ${formatCPU(metric.cpuMilli)} / ${cpuBase}\n内存 ${formatMemory(metric.memoryBytes)} / ${memoryBase}`
        : 'metrics-server 暂无数据';
      cells.push(`<td data-metrics-column="usage" class="workload-usage-cell" title="${e(title)}"><div><span>CPU</span><b>${e(percentText(cpuPercent))}</b><i><em style="--usage:${Math.min(100, cpuPercent || 0)}%"></em></i></div><div><span>内存</span><b>${e(percentText(memoryPercent))}</b><i><em style="--usage:${Math.min(100, memoryPercent || 0)}%"></em></i></div></td>`);
    }
    if (visibleColumns.gpu) cells.push(`<td class="workload-gpu-cell" title="${e(gpu.detail || '未使用 GPU')}" aria-label="${e(gpu.detail || '未使用 GPU')}">${gpu.resources.length ? gpu.resources.map(item => `<span>${e(item.type)} <b>× ${e(item.count)}</b></span>`).join('') : ''}</td>`);
    if (visibleColumns.node) {
      const nodeDetail = `${nodes.join('\n') || '尚未调度'}${podIPs.length ? `\nPod IP: ${podIPs.join(', ')}` : ''}`;
      cells.push(`<td class="workload-node-cell" title="${e(nodeDetail)}"><span class="workload-truncated-v77" title="${e(nodeDetail)}" tabindex="0">${e(nodes[0] || 'Pending')}</span>${nodes.length > 1 ? `<small class="workload-truncated-v77" title="${e(nodeDetail)}">另有 ${nodes.length - 1} 个节点</small>` : ''}</td>`);
    }
    if (visibleColumns.restarts) cells.push(`<td class="workload-restart-cell" title="关联 ${pods.length} 个 Pod，共重启 ${restarts} 次">${restarts}</td>`);
    if (visibleColumns.labels) cells.push(`<td class="workload-meta-cell" title="${e(kvTooltip(labels))}"><span>${objectEntries(labels).length} 个</span></td>`);
    if (visibleColumns.annotations) cells.push(`<td class="workload-meta-cell" title="${e(kvTooltip(annotations))}"><span>${objectEntries(annotations).length} 个</span></td>`);
    if (visibleColumns.affinity) cells.push(`<td class="workload-meta-cell" title="${e(affinity.detail)}"><span>${affinity.total ? `${affinity.total} 项` : '未配置'}</span></td>`);
    cells.push(`<td class="workload-actions-cell">${rowActions(key, resource, pods)}</td>`);
    return `<tr>${cells.join('')}</tr>`;
  }

  function tableHeaders() {
    const headers = [];
    headers.push('<th class="select-column"><input type="checkbox" aria-label="全选当前列表" onchange="toggleAllWorkloads(this)"></th>');
    headers.push('<th class="workload-name-column">名称</th>', '<th class="workload-namespace-column">命名空间</th>', '<th>状态</th>', '<th>就绪 / 进度</th>', '<th>镜像</th>');
    if (visibleColumns.resources) headers.push('<th>请求 / 限制</th>');
    if (visibleColumns.metrics) headers.push('<th data-metrics-column="usage">资源使用率</th>');
    if (visibleColumns.gpu) headers.push('<th>GPU</th>');
    if (visibleColumns.node) headers.push('<th>节点</th>');
    if (visibleColumns.restarts) headers.push('<th>重启</th>');
    if (visibleColumns.labels) headers.push('<th>标签</th>');
    if (visibleColumns.annotations) headers.push('<th>注解</th>');
    if (visibleColumns.affinity) headers.push('<th>亲和性 / 调度</th>');
    /* metrics-snapshot-v45 checks this marker before injecting legacy Pod columns. */
    headers.push('<th class="workload-actions-column" data-metrics-column="managed">操作</th>');
    return headers;
  }

  function renderDenseTable() {
    const body = document.querySelector('#workloadBody');
    if (!body || !workloadKeys.has(workloadKind)) return;
    const table = body.closest('table');
    const header = table?.querySelector('thead tr');
    if (!table || !header) return;
    table.classList.remove('batch-workload-table');
    table.classList.add('workload-dense-table');
    header.innerHTML = tableHeaders().join('');
    const rows = resourcesForCurrentKind();
    if (workloadPageKey !== workloadKind) {
      workloadPageKey = workloadKind;
      workloadPage = 1;
    }
    const pages = Math.max(1, Math.ceil(rows.length / workloadPageSize));
    workloadPage = Math.min(workloadPage, pages);
    const visibleRows = rows.slice((workloadPage - 1) * workloadPageSize, workloadPage * workloadPageSize);
    body.innerHTML = visibleRows.map(workloadRow).join('') || `<tr><td colspan="${tableHeaders().length}" class="empty-state">当前检索条件下没有 ${e(apiKinds[workloadKind] || '工作负载')}</td></tr>`;
    let batchBar = document.querySelector('#workloadBatchBar');
    if (!batchBar) {
      const panel = table.closest('.panel');
      if (panel) {
        batchBar = document.createElement('div');
        batchBar.id = 'workloadBatchBar';
        batchBar.className = 'batch-actionbar';
        batchBar.innerHTML = '<div><b>已选择 0 项</b><span>批量操作仅作用于当前类型</span></div><div></div>';
        panel.insertBefore(batchBar, panel.firstChild);
      }
    }
    window.installWorkloadBatchMenuV47?.();
    const pager = document.querySelector('#workloadPagerV65');
    if (pager) renderListPager(pager, {
      total: rows.length, page: workloadPage, size: workloadPageSize, id: 'workloadPageSize',
      change: workloadPageChangeV65, resize: workloadPageSizeV65
    });
    window.syncWorkloadBatchBar?.();
    requestMetrics();
  }

  function filterControl() {
    const status = filterMode === 'status';
    const valueControl = status
      ? `<select id="workloadStatusValue" aria-label="运行状态" onchange="setWorkloadStatusV65(this.value)">${statusOptions().map(([value, label]) => `<option value="${e(value)}" ${statusValue === value ? 'selected' : ''}>${e(label)}</option>`).join('')}</select><i></i>`
      : '';
    const keyword = `<input aria-label="检索关键词" id="workloadUnifiedValue" value="${e(filterValue)}" oninput="setWorkloadFilterValueV65(this.value)" placeholder="${e(status ? '继续输入关键词检索' : filterMode === 'all' ? '名称、状态、节点、IP 或镜像' : filterMode === 'podIP' ? '例如 10.1.0.' : `按${modeLabels[filterMode]}模糊匹配`)}" autocomplete="off">`;
    return `<label class="workload-combined-search"><span>检索</span><div><select aria-label="检索范围" title="选择检索范围" onchange="setWorkloadFilterModeV65(this.value)">${[...filterModes].map(mode => `<option value="${mode}" ${filterMode === mode ? 'selected' : ''}>${modeLabels[mode]}</option>`).join('')}</select><i></i>${valueControl}${keyword}</div></label>`;
  }

  function columnSettings() {
    return `<details class="workload-column-settings"><summary class="clear-filters" title="设置显示列" aria-label="设置显示列"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 5v14M15 5v14"/></svg><span>列设置</span></summary><div class="workload-column-popover"><div class="workload-column-popover-head"><div><b>显示列</b><small>选择列表中需要展示的信息</small></div><i aria-hidden="true">▦</i></div>${optionalColumnKeys.map(key => `<label><input type="checkbox" ${visibleColumns[key] ? 'checked' : ''} onchange="toggleWorkloadColumnV65('${key}',this.checked)"><span>${columnLabels[key]}</span></label>`).join('')}</div></details>`;
  }

  function compactSummary(resources) {
    const states = resources.map(resource => stateFor(workloadKind, resource));
    const ready = states.filter(state => ['Healthy', 'Ready', 'Running', 'Completed', 'Succeeded'].includes(state.code)).length;
    const attention = Math.max(0, resources.length - ready);
    const podCount = workloadKind === 'pods' ? resources.length : resources.reduce((count, resource) => count + relatedPods(workloadKind, resource).length, 0);
    return `<div class="workload-compact-summary"><div><span>当前类型</span><b>${resources.length}</b></div><div><span>就绪 / 活动</span><b>${ready}</b></div><div><span>需要关注</span><b>${attention}</b></div><div><span>关联 Pods</span><b>${podCount}</b></div></div>`;
  }

  workloadsView = function() {
    if (!workloadKeys.has(workloadKind)) workloadKind = 'deployments';
    if (Array.isArray(managedPodNames) && workloadKind === 'pods' && workloadSearch) {
      filterMode = 'name';
      filterValue = workloadSearch;
    }
    if (filterMode === 'status' && !statusOptions().some(([value]) => value === statusValue)) { statusValue = ''; saveFilter(); }
    saveFilter();
    const resources = it(workloadKind);
    setTimeout(renderWorkloadTable, 0);
    return `${compactSummary(resources)}<div class="resource-filterbar workload-filterbar-v65"><label class="resource-filter workload-namespace-filter"><span>命名空间</span><select onchange="setWorkloadNamespaceV65(this.value)">${namespaceOptions(workloadNamespace)}</select></label>${filterControl()}<button class="clear-filters" type="button" onclick="clearCurrentFilters()">清空</button>${columnSettings()}</div><article class="panel workload-list-panel"><div class="table-wrap"><table class="resource-table workload-dense-table"><thead><tr>${tableHeaders().join('')}</tr></thead><tbody id="workloadBody"></tbody></table></div><div class="resource-pager-v65" id="workloadPagerV65"></div></article>`;
  };

  renderWorkloadTable = function() {
    previousRender?.();
    renderDenseTable();
  };

  window.setWorkloadFilterModeV65 = function(value) {
    filterMode = filterModes.has(value) ? value : 'all';
    statusValue = '';
    workloadPage = 1;
    managedPodNames = null;
    localStorage.removeItem('kubemanager.managedPodNames');
    saveFilter();
    module('applications');
  };

  window.setWorkloadStatusV65 = function(value) {
    statusValue = value;
    setWorkloadFilterValueV65(filterValue);
    document.getElementById('workloadUnifiedValue')?.focus();
  };

  window.setWorkloadFilterValueV65 = function(value) {
    filterValue = String(value || '');
    workloadPage = 1;
    managedPodNames = null;
    localStorage.removeItem('kubemanager.managedPodNames');
    saveFilter();
    renderWorkloadTable();
  };

  window.setWorkloadNamespaceV65 = function(value) {
    workloadNamespace = value || 'all';
    workloadPage = 1;
    persistWorkloadFilters?.();
    renderWorkloadTable();
  };

  window.toggleWorkloadColumnV65 = function(key, checked) {
    if (!optionalColumnKeys.includes(key)) return;
    visibleColumns[key] = Boolean(checked);
    localStorage.setItem('kubemanager.workloadColumns.v65', JSON.stringify(visibleColumns));
    renderDenseTable();
    window.kubemanagerReflowTables?.();
  };

  window.workloadPageChangeV65 = function(delta) {
    workloadPage = Math.max(1, workloadPage + Number(delta));
    renderDenseTable();
  };

  window.workloadPageSizeV65 = function(value) {
    workloadPageSize = [10,20,50,100].includes(Number(value)) ? Number(value) : 10;
    workloadPage = 1;
    localStorage.setItem('kubemanager.workloadPageSize.v65', workloadPageSize);
    renderDenseTable();
  };

  window.workloadV65PodAction = function(key, namespace, name, action) {
    const resource = it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
    const pods = relatedPods(key, resource);
    const pod = pods.find(item => item.status?.phase === 'Running') || pods[0];
    if (!pod) return toast('当前工作负载没有可操作的 Pod');
    if (action === 'logs') podLogsV3(namespace, pod.metadata.name);
    if (action === 'terminal') podTerminal(namespace, pod.metadata.name);
  };

  clearCurrentFilters = function() {
    if (view !== 'applications') return previousClearFilters?.();
    filterMode = 'all';
    statusValue = '';
    filterValue = '';
    workloadSearch = '';
    workloadStatus = 'all';
    workloadNamespace = 'all';
    workloadPage = 1;
    managedPodNames = null;
    localStorage.removeItem('kubemanager.managedPodNames');
    saveFilter();
    module('applications');
  };

  function compactWorkloadShell() {
    const root = document.querySelector('#moduleView');
    if (!root || view !== 'applications') return;
    root.classList.add('workload-dense-active');
    const title = root.querySelector('.module-toolbar h1');
    if (title) title.textContent = apiKinds[workloadKind] || workloadKinds[workloadKind] || '工作负载';
    const create = root.querySelector('#createBtn');
    if (create) create.textContent = `＋ 创建 ${apiKinds[workloadKind] || workloadKinds[workloadKind] || '工作负载'}`;
  }

  module = function(next) {
    previousModule(next);
    const root = document.querySelector('#moduleView');
    if (next !== 'applications') root?.classList.remove('workload-dense-active');
    else requestAnimationFrame(compactWorkloadShell);
  };

  workloadDetail = function(key, namespace, name) {
    previousWorkloadDetail(key, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    if (overlay?.querySelector('.workload-detail-card')) {
      overlay.dataset.workloadDetailKey = key;
      overlay.dataset.workloadDetailNamespace = namespace;
      overlay.dataset.workloadDetailName = name;
    }
  };

  document.addEventListener('click', event => {
    const update = event.target.closest('[data-detail-action="update"]');
    const overlay = update?.closest('.manage-modal[data-workload-detail-key]');
    if (!overlay) return;
    detailReturnTarget = {
      key: overlay.dataset.workloadDetailKey,
      namespace: overlay.dataset.workloadDetailNamespace,
      name: overlay.dataset.workloadDetailName
    };
  }, true);

  function reopenDetail(target) {
    setTimeout(() => {
      const retained = [...document.querySelectorAll('.manage-modal[data-workload-detail-key]')].some(overlay =>
        overlay.dataset.workloadDetailKey === target.key &&
        overlay.dataset.workloadDetailNamespace === target.namespace &&
        overlay.dataset.workloadDetailName === target.name
      );
      if (retained) return;
      const exists = it(target.key).some(item => ns(item) === target.namespace && item.metadata?.name === target.name);
      if (exists) workloadDetail(target.key, target.namespace, target.name);
    }, 0);
  }

  if (typeof previousEditor === 'function') {
    window.workloadFormEditV9 = window.workloadUnifiedEditor = function(key, namespace, name, options = {}) {
      const target = detailReturnTarget && detailReturnTarget.key === key && detailReturnTarget.namespace === namespace && detailReturnTarget.name === name
        ? detailReturnTarget
        : null;
      detailReturnTarget = null;
      previousEditor(key, namespace, name, options);
      if (!target) return;
      const overlay = [...document.querySelectorAll('.manage-modal')].reverse().find(item => item.querySelector('.workload-editor-v43'));
      if (!overlay) return;
      overlay.querySelectorAll('.close').forEach(button => {
        button.onclick = () => {
          overlay.remove();
          reopenDetail(target);
        };
      });
      const save = overlay.querySelector('#editorSave');
      const previousSave = save?.onclick;
      if (save && previousSave) {
        save.onclick = async event => {
          await previousSave.call(save, event);
          if (!overlay.isConnected) reopenDetail(target);
        };
      }
    };
  }

  window.addEventListener('kubemanager:background-refresh', () => {
    if (view === 'applications') renderDenseTable();
  });
})();
