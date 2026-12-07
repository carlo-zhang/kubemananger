/* Job, CronJob and ReplicaSet are controllers with different lifecycle semantics.
 * Keep them out of the Deployment rollout/update path. */
(() => {
  const definitions = {
    'jobs.batch': {title: 'Job', apiKind: 'job'},
    'cronjobs.batch': {title: 'CronJob', apiKind: 'cronjob'},
    replicasets: {title: 'ReplicaSet', apiKind: 'replicaset'},
    'replicasets.apps': {title: 'ReplicaSet', apiKind: 'replicaset'}
  };
  const specialKinds = new Set(Object.keys(definitions));
  Object.assign(workloadKinds, {
    'jobs.batch': 'Job',
    'cronjobs.batch': 'CronJob',
    replicasets: 'ReplicaSet',
    'replicasets.apps': 'ReplicaSet'
  });

  const previousRenderWorkloadTable = renderWorkloadTable;
  const previousWorkloadsView = workloadsView;
  const previousAppWizard = appWizard2;
  const copy = value => typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value));
  const keyForReplicaSets = () => data.replicasets ? 'replicasets' : 'replicasets.apps';
  const resourceFor = (key, namespace, name) => it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
  const conditionTrue = (resource, type) => (resource.status?.conditions || []).some(item => item.type === type && item.status === 'True');
  const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
  const formatTime = value => value ? new Date(value).toLocaleString() : '—';
  const templateContainers = resource => resource.spec?.jobTemplate?.spec?.template?.spec?.containers || resource.spec?.template?.spec?.containers || [];
  const imagesFor = resource => templateContainers(resource).map(item => item.image).filter(Boolean).join(', ') || '—';
  const namespacedItems = (key, namespace) => it(key).filter(item => ns(item) === namespace);
  const controllerOwner = resource => (resource.metadata?.ownerReferences || []).find(owner => owner.controller === true) || (resource.metadata?.ownerReferences || [])[0];

  function ownerMatches(child, kind, owner) {
    const refs = child.metadata?.ownerReferences || [];
    return refs.some(ref => ref.kind === kind && (
      (owner.metadata?.uid && ref.uid && ref.uid === owner.metadata.uid) ||
      (!owner.metadata?.uid && ref.name === owner.metadata?.name) ||
      (!ref.uid && ref.name === owner.metadata?.name)
    ));
  }

  function selectorMatches(resource, pod) {
    const labels = resource.spec?.selector?.matchLabels || {};
    const entries = Object.entries(labels);
    return entries.length > 0 && entries.every(([key, value]) => pod.metadata?.labels?.[key] === value);
  }

  function directlyOwnedPods(kind, resource) {
    const pods = namespacedItems('pods', ns(resource));
    const owned = pods.filter(pod => ownerMatches(pod, kind, resource));
    if (resource.metadata?.uid) return owned;
    return owned.length ? owned : pods.filter(pod => selectorMatches(resource, pod));
  }

  function cronJobs(resource) {
    return namespacedItems('jobs.batch', ns(resource)).filter(job => ownerMatches(job, 'CronJob', resource));
  }

  function relatedPods(key, resource) {
    if (key === 'jobs.batch') return directlyOwnedPods('Job', resource);
    if (key === 'cronjobs.batch') {
      const seen = new Set();
      return cronJobs(resource).flatMap(job => directlyOwnedPods('Job', job)).filter(pod => {
        const id = pod.metadata?.uid || `${ns(pod)}/${pod.metadata?.name}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });
    }
    return directlyOwnedPods('ReplicaSet', resource);
  }

  function jobState(resource) {
    const succeeded = number(resource.status?.succeeded);
    const active = number(resource.status?.active);
    const failedAttempts = number(resource.status?.failed);
    const target = number(resource.spec?.completions ?? 1);
    if (conditionTrue(resource, 'Complete') || (target > 0 && succeeded >= target && active === 0)) return {code: 'Healthy', label: '已完成', tone: 'success'};
    if (conditionTrue(resource, 'Failed')) return {code: 'Progressing', label: '执行失败', tone: 'danger'};
    if (resource.spec?.suspend === true) return {code: 'Stopped', label: '已暂停', tone: 'stopped'};
    if (active > 0) return {code: 'Progressing', label: failedAttempts ? `运行中 · 已重试 ${failedAttempts}` : '运行中', tone: 'active'};
    if (succeeded > 0) return {code: 'Progressing', label: `已完成 ${succeeded}/${target}`, tone: 'pending'};
    return {code: 'Progressing', label: '等待调度', tone: 'pending'};
  }

  function cronState(resource) {
    const active = resource.status?.active?.length || 0;
    if (resource.spec?.suspend === true) return {code: 'Stopped', label: '已暂停', tone: 'stopped'};
    if (active > 0) return {code: 'Progressing', label: `正在执行 · ${active}`, tone: 'active'};
    const latest = cronJobs(resource).sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || '')))[0];
    if (latest && conditionTrue(latest, 'Failed')) return {code: 'Progressing', label: '最近执行失败', tone: 'danger'};
    if (resource.status?.lastScheduleTime) return {code: 'Healthy', label: '等待下次调度', tone: 'success'};
    return {code: 'Progressing', label: '尚未调度', tone: 'pending'};
  }

  function replicaSetState(resource) {
    const desired = number(resource.spec?.replicas);
    const ready = number(resource.status?.readyReplicas);
    if (desired === 0) return {code: 'Stopped', label: '已停止', tone: 'stopped'};
    if (conditionTrue(resource, 'ReplicaFailure')) return {code: 'Progressing', label: '副本失败', tone: 'danger'};
    if (ready === desired) return {code: 'Healthy', label: 'Ready', tone: 'success'};
    return {code: 'Progressing', label: `更新中 · ${ready}/${desired}`, tone: 'active'};
  }

  const stateFor = (key, resource) => key === 'jobs.batch'
    ? jobState(resource)
    : key === 'cronjobs.batch'
      ? cronState(resource)
      : replicaSetState(resource);
  const stateBadge = state => `<span class="batch-state ${state.tone}"><i></i>${e(state.label)}</span>`;

  function replicaSetDeployment(resource) {
    return (resource.metadata?.ownerReferences || []).find(owner => owner.kind === 'Deployment');
  }

  function rowActions(key, resource) {
    const namespace = e(ns(resource));
    const name = e(resource.metadata.name);
    const pods = relatedPods(key, resource);
    const pod = pods.find(item => item.status?.phase === 'Running') || pods[0];
    const podActions = pod ? `<button onclick="batchPodAction('${key}','${namespace}','${name}','logs')">日志</button><button onclick="batchPodAction('${key}','${namespace}','${name}','terminal')">终端</button>` : '';
    return `<div class="row-actions workload-ops batch-ops"><button class="primary-row-action" onclick="batchWorkloadManage('${key}','${namespace}','${name}')">管理</button>${podActions}</div>`;
  }

  function rowFor(key, resource) {
    const namespace = ns(resource);
    const name = resource.metadata.name;
    const state = stateFor(key, resource);
    const pods = relatedPods(key, resource);
    let progress = '';
    let secondary = '';
    if (key === 'jobs.batch') {
      progress = `${number(resource.status?.succeeded)} / ${number(resource.spec?.completions ?? 1)}`;
      secondary = `并行度 ${number(resource.spec?.parallelism ?? 1)} · ${pods.length} Pods`;
    } else if (key === 'cronjobs.batch') {
      const jobs = cronJobs(resource);
      progress = `<code>${e(resource.spec?.schedule || '—')}</code>`;
      secondary = `${resource.status?.active?.length || 0} 活动 · ${jobs.length} 历史 Job`;
    } else {
      progress = `${number(resource.status?.readyReplicas)} / ${number(resource.spec?.replicas)}`;
      secondary = `${number(resource.status?.availableReplicas)} 可用 · ${pods.length} Pods`;
    }
    const deployment = key.startsWith('replicasets') ? replicaSetDeployment(resource) : null;
    const owner = deployment
      ? `<span class="controller-warning" title="此 ReplicaSet 的副本数和模板由 Deployment 控制">由 Deployment/${e(deployment.name)} 管理</span>`
      : '';
    const selectionID = `${key}/${namespace}/${name}`;
    const checked = window.workloadBatchSelection?.has(selectionID);
    return `<tr><td class="select-column"><input type="checkbox" data-workload-id="${e(selectionID)}" ${checked ? 'checked' : ''} onchange="toggleWorkloadBatch(this)" aria-label="选择 ${e(name)}"></td><td class="resource-name clickable-name" onclick="batchWorkloadDetail('${key}','${e(namespace)}','${e(name)}')"><b>${e(name)}</b><span>${definitions[key].title} · 点击查看 Pods</span>${owner}</td><td><span class="badge info">${e(namespace)}</span></td><td>${stateBadge(state)}</td><td><b class="batch-progress">${progress}</b><small class="batch-secondary">${e(secondary)}</small></td><td><span class="batch-image" title="${e(imagesFor(resource))}">${e(imagesFor(resource))}</span></td><td>${rowActions(key, resource)}</td></tr>`;
  }

  function renderSpecialWorkloads() {
    const body = document.querySelector('#workloadBody');
    if (!body) return;
    const key = workloadKind;
    const table = body.closest('table');
    const labels = key === 'jobs.batch'
      ? ['名称', '命名空间', '状态', '完成数 / 目标', '镜像', '操作']
      : key === 'cronjobs.batch'
        ? ['名称', '命名空间', '状态', '调度计划 / 执行', '任务镜像', '操作']
        : ['名称', '命名空间', '状态', '就绪 / 期望', '镜像', '操作'];
    table?.classList.add('batch-workload-table');
    const header = table?.querySelector('thead tr');
    if (header) header.innerHTML = `<th class="select-column"><input type="checkbox" aria-label="全选当前列表" onchange="toggleAllWorkloads(this)"></th>${labels.map(label => `<th>${label}</th>`).join('')}`;
    const panel = table?.closest('.panel');
    document.querySelectorAll('#workloadBatchBar').forEach(node => node.remove());
    const search = typeof workloadSearch === 'string' ? workloadSearch.trim().toLowerCase() : '';
    const status = typeof workloadStatus === 'string' ? workloadStatus : 'all';
    const rows = it(key).filter(resource => {
      if (workloadNamespace !== 'all' && ns(resource) !== workloadNamespace) return false;
      if (search && !String(resource.metadata?.name || '').toLowerCase().includes(search)) return false;
      return status === 'all' || stateFor(key, resource).code === status;
    });
    body.innerHTML = rows.map(resource => rowFor(key, resource)).join('') || `<tr><td colspan="7" class="empty-state">当前条件下没有 ${definitions[key].title}</td></tr>`;
    if (panel) {
      const bar = document.createElement('div');
      bar.id = 'workloadBatchBar';
      bar.className = 'batch-actionbar';
      bar.innerHTML = `<div><b>已选择 0 项</b><span>批量操作仅作用于当前类型</span></div><div></div>`;
      panel.insertBefore(bar, panel.firstChild);
      window.syncWorkloadBatchBar?.();
    }
  }

  renderWorkloadTable = function () {
    if (!specialKinds.has(workloadKind)) return previousRenderWorkloadTable();
    renderSpecialWorkloads();
  };

  workloadsView = function () {
    if (!specialKinds.has(workloadKind)) return previousWorkloadsView();
    if (!['all', 'Healthy', 'Progressing', 'Stopped'].includes(workloadStatus)) workloadStatus = 'all';
    const resources = it(workloadKind);
    const namespaceCount = new Set(resources.map(resource => ns(resource))).size;
    let summary;
    let statusOptions;
    if (workloadKind === 'jobs.batch') {
      summary = [
        ['Jobs', resources.length],
        ['活动任务', resources.reduce((total, resource) => total + number(resource.status?.active), 0)],
        ['已完成', resources.filter(resource => jobState(resource).code === 'Healthy').length],
        ['执行失败', resources.filter(resource => jobState(resource).tone === 'danger').length]
      ];
      statusOptions = [['all', '全部状态'], ['Healthy', '已完成'], ['Progressing', '执行中 / 等待 / 失败'], ['Stopped', '已暂停']];
    } else if (workloadKind === 'cronjobs.batch') {
      summary = [
        ['CronJobs', resources.length],
        ['活动 Job', resources.reduce((total, resource) => total + (resource.status?.active?.length || 0), 0)],
        ['暂停调度', resources.filter(resource => resource.spec?.suspend === true).length],
        ['命名空间', namespaceCount]
      ];
      statusOptions = [['all', '全部状态'], ['Healthy', '等待下次调度'], ['Progressing', '执行中 / 未调度 / 失败'], ['Stopped', '已暂停']];
    } else {
      summary = [
        ['ReplicaSets', resources.length],
        ['期望副本', resources.reduce((total, resource) => total + number(resource.spec?.replicas), 0)],
        ['就绪副本', resources.reduce((total, resource) => total + number(resource.status?.readyReplicas), 0)],
        ['Deployment 管理', resources.filter(resource => replicaSetDeployment(resource)).length]
      ];
      statusOptions = [['all', '全部状态'], ['Healthy', 'Ready'], ['Progressing', '更新中 / 异常'], ['Stopped', '已停止']];
    }
    setTimeout(renderWorkloadTable, 0);
    return cards(summary) + filterBar([
      searchInput(workloadSearch, "workloadSearch=this.value;persistWorkloadFilters();renderWorkloadTable()"),
      `<label class="resource-filter"><span>命名空间</span><select onchange="workloadNamespace=this.value;persistWorkloadFilters();renderWorkloadTable()">${namespaceOptions(workloadNamespace)}</select></label>`,
      selectFilter('运行状态', workloadStatus, "workloadStatus=this.value;persistWorkloadFilters();renderWorkloadTable()", statusOptions)
    ]) + '<article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>命名空间</th><th>状态</th><th>进度</th><th>镜像</th><th>操作</th></tr></thead><tbody id="workloadBody"></tbody></table></div></article>';
  };

  function scrubServerFields(resource) {
    const cleaned = copy(resource);
    delete cleaned.status;
    const metadata = cleaned.metadata || (cleaned.metadata = {});
    ['managedFields', 'resourceVersion', 'uid', 'generation', 'creationTimestamp', 'deletionTimestamp', 'deletionGracePeriodSeconds', 'selfLink'].forEach(key => delete metadata[key]);
    return cleaned;
  }

  function scrubGeneratedJobLabels(job) {
    const generated = ['batch.kubernetes.io/controller-uid', 'controller-uid', 'batch.kubernetes.io/job-name', 'job-name'];
    const metadataLabels = job.metadata?.labels;
    if (metadataLabels) {
      generated.forEach(key => delete metadataLabels[key]);
      if (!Object.keys(metadataLabels).length) delete job.metadata.labels;
    }
    const templateLabels = job.spec?.template?.metadata?.labels;
    if (templateLabels) {
      generated.forEach(key => delete templateLabels[key]);
      if (!Object.keys(templateLabels).length) delete job.spec.template.metadata.labels;
    }
    if (job.spec?.template?.metadata) delete job.spec.template.metadata.ownerReferences;
  }

  async function applyResource(resource, success, options = {}) {
    await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body: JSON.stringify(resource)});
    if (options.reload !== false) await load(false);
    if (!options.silent) toast(success);
    return resource;
  }

  async function setSuspend(key, namespace, name, suspend, options = {}) {
    const source = resourceFor(key, namespace, name);
    if (!source) {
      const error = new Error('资源已不存在');
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
    const resource = scrubServerFields(source);
    resource.spec = resource.spec || {};
    resource.spec.suspend = suspend;
    try {
      await applyResource(resource, suspend ? '已暂停' : '已恢复', options);
      return true;
    } catch (error) {
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
  }

  window.setJobSuspend = (namespace, name, suspend) => setSuspend('jobs.batch', namespace, name, suspend);
  window.setCronJobSuspend = (namespace, name, suspend) => setSuspend('cronjobs.batch', namespace, name, suspend);
  window.setBatchWorkloadSuspend = setSuspend;

  function uniqueJobName(prefix) {
    const stamp = Date.now().toString(36).slice(-8);
    const base = String(prefix).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 54) || 'job';
    return `${base}-${stamp}`.slice(0, 63).replace(/-+$/g, '');
  }

  window.rerunJob = async function (namespace, name, options = {}) {
    const source = resourceFor('jobs.batch', namespace, name);
    if (!source) {
      const error = new Error('Job 已不存在');
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
    if (options.confirm !== false && !confirm(`从 ${name} 的任务模板创建一次新的执行？`)) return false;
    const job = scrubServerFields(source);
    job.metadata.name = uniqueJobName(`${name}-rerun`);
    delete job.metadata.generateName;
    delete job.metadata.ownerReferences;
    delete job.metadata.finalizers;
    job.metadata.annotations = {...(job.metadata.annotations || {}), 'kubemanager.io/source-job': name};
    delete job.spec.selector;
    delete job.spec.manualSelector;
    job.spec.suspend = false;
    scrubGeneratedJobLabels(job);
    try {
      await applyResource(job, `已创建新 Job：${job.metadata.name}`, options);
      return job.metadata.name;
    } catch (error) {
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
  };

  window.runCronJobNow = async function (namespace, name, options = {}) {
    const cron = resourceFor('cronjobs.batch', namespace, name);
    if (!cron) {
      const error = new Error('CronJob 已不存在');
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
    if (options.confirm !== false && !confirm(`立即从 CronJob ${name} 创建一次 Job？`)) return false;
    const job = {
      apiVersion: 'batch/v1',
      kind: 'Job',
      metadata: {
        name: uniqueJobName(`${name}-manual`),
        namespace,
        labels: copy(cron.spec?.jobTemplate?.metadata?.labels || {}),
        annotations: {
          ...(copy(cron.spec?.jobTemplate?.metadata?.annotations || {})),
          'kubemanager.io/source-cronjob': name
        }
      },
      spec: copy(cron.spec?.jobTemplate?.spec || {})
    };
    if (cron.metadata?.uid) job.metadata.ownerReferences = [{
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      name,
      uid: cron.metadata.uid,
      controller: true,
      blockOwnerDeletion: true
    }];
    delete job.spec.selector;
    delete job.spec.manualSelector;
    job.spec.suspend = false;
    scrubGeneratedJobLabels(job);
    try {
      await applyResource(job, `已创建 Job：${job.metadata.name}`, options);
      return job.metadata.name;
    } catch (error) {
      if (options.throwOnError) throw error;
      toast(error.message);
      return false;
    }
  };

  window.scaleReplicaSet = function (namespace, name) {
    const key = keyForReplicaSets();
    const resource = resourceFor(key, namespace, name);
    if (!resource) return toast('ReplicaSet 已不存在');
    const owner = replicaSetDeployment(resource);
    if (owner && !confirm(`此 ReplicaSet 由 Deployment/${owner.name} 管理，Deployment 可能覆盖副本数。仍要继续？`)) return;
    modal('调整 ReplicaSet 副本', `<div class="form-grid"><label class="full">副本数<input id="replicaSetCount" type="number" min="0" max="1000" value="${number(resource.spec?.replicas)}"></label></div>`, modalElement => api('/api/scale', {
      method: 'PATCH',
      body: JSON.stringify({namespace, kind: 'replicaset', name, replicas: number(modalElement.querySelector('#replicaSetCount').value)})
    }), '更新副本');
  };

  window.deleteReplicaSet = async function (namespace, name) {
    const resource = resourceFor(keyForReplicaSets(), namespace, name);
    if (!resource) return toast('ReplicaSet 已不存在');
    const owner = replicaSetDeployment(resource);
    if (owner && !confirm(`此 ReplicaSet 由 Deployment/${owner.name} 管理，删除后 Deployment 可能重新创建。仍要继续？`)) return;
    return del('replicaset', namespace, name);
  };

  window.batchPodAction = function (key, namespace, name, action) {
    const resource = resourceFor(key, namespace, name);
    const pods = resource ? relatedPods(key, resource) : [];
    const pod = pods.find(item => item.status?.phase === 'Running') || pods[0];
    if (!pod) return toast('当前工作负载没有关联 Pod');
    if (action === 'logs') podLogsV3(namespace, pod.metadata.name);
    if (action === 'terminal') {
      if (pod.status?.phase !== 'Running') return toast('仅运行中的 Pod 可以打开终端');
      podTerminal(namespace, pod.metadata.name);
    }
  };

  function podRows(pods, namespace) {
    return pods.map(pod => {
      const statuses = pod.status?.containerStatuses || [];
      const ready = statuses.filter(item => item.ready).length;
      return `<tr><td><button class="pod-name-link" onclick="podDetail('${e(namespace)}','${e(pod.metadata.name)}')">${e(pod.metadata.name)}</button></td><td><span class="pod-phase ${String(pod.status?.phase || '').toLowerCase()}">${e(pod.status?.phase || 'Unknown')}</span></td><td>${ready} / ${(pod.spec?.containers || []).length}</td><td>${e(pod.spec?.nodeName || 'Pending')}</td><td><div class="row-actions"><button onclick="podLogsV3('${e(namespace)}','${e(pod.metadata.name)}')">日志</button>${pod.status?.phase === 'Running' ? `<button onclick="podTerminal('${e(namespace)}','${e(pod.metadata.name)}')">终端</button>` : ''}<button onclick="yaml('pod','${e(namespace)}','${e(pod.metadata.name)}')">YAML</button></div></td></tr>`;
    }).join('') || '<tr><td colspan="5" class="empty-state">暂无关联 Pod</td></tr>';
  }

  function jobRows(jobs, namespace) {
    return jobs.sort((a, b) => String(b.metadata?.creationTimestamp || '').localeCompare(String(a.metadata?.creationTimestamp || ''))).map(job => {
      const state = jobState(job);
      return `<tr><td class="resource-name clickable-name" onclick="batchWorkloadDetail('jobs.batch','${e(namespace)}','${e(job.metadata.name)}')"><b>${e(job.metadata.name)}</b><span>${formatTime(job.metadata?.creationTimestamp)}</span></td><td>${stateBadge(state)}</td><td>${number(job.status?.succeeded)} / ${number(job.spec?.completions ?? 1)}</td><td>${number(job.status?.active)}</td></tr>`;
    }).join('') || '<tr><td colspan="4" class="empty-state">尚未生成 Job</td></tr>';
  }

  function overviewHtml(key, resource, pods) {
    const namespace = ns(resource);
    if (key === 'jobs.batch') return `<div class="detail-grid"><section class="section-box"><h4>执行策略</h4><div class="detail-lines"><div><span>并行度</span><b>${number(resource.spec?.parallelism ?? 1)}</b></div><div><span>目标完成数</span><b>${number(resource.spec?.completions ?? 1)}</b></div><div><span>失败重试上限</span><b>${number(resource.spec?.backoffLimit ?? 6)}</b></div><div><span>最长运行时间</span><b>${resource.spec?.activeDeadlineSeconds ? `${e(resource.spec.activeDeadlineSeconds)} 秒` : '不限制'}</b></div><div><span>完成后清理</span><b>${resource.spec?.ttlSecondsAfterFinished ? `${e(resource.spec.ttlSecondsAfterFinished)} 秒` : '保留'}</b></div></div></section><section class="section-box"><h4>时间</h4><div class="detail-lines"><div><span>创建时间</span><b>${e(formatTime(resource.metadata?.creationTimestamp))}</b></div><div><span>开始时间</span><b>${e(formatTime(resource.status?.startTime))}</b></div><div><span>完成时间</span><b>${e(formatTime(resource.status?.completionTime))}</b></div></div></section></div>`;
    if (key === 'cronjobs.batch') {
      const jobs = cronJobs(resource);
      return `<div class="detail-grid"><section class="section-box"><h4>调度策略</h4><div class="detail-lines"><div><span>Cron 表达式</span><b>${e(resource.spec?.schedule || '—')}</b></div><div><span>时区</span><b>${e(resource.spec?.timeZone || '控制面默认时区')}</b></div><div><span>并发策略</span><b>${e(resource.spec?.concurrencyPolicy || 'Allow')}</b></div><div><span>启动截止时间</span><b>${resource.spec?.startingDeadlineSeconds ? `${e(resource.spec.startingDeadlineSeconds)} 秒` : '不限制'}</b></div><div><span>成功 / 失败历史</span><b>${number(resource.spec?.successfulJobsHistoryLimit ?? 3)} / ${number(resource.spec?.failedJobsHistoryLimit ?? 1)}</b></div></div></section><section class="section-box"><h4>最近调度</h4><div class="detail-lines"><div><span>上次调度</span><b>${e(formatTime(resource.status?.lastScheduleTime))}</b></div><div><span>上次成功</span><b>${e(formatTime(resource.status?.lastSuccessfulTime))}</b></div><div><span>活动 Job</span><b>${resource.status?.active?.length || 0}</b></div><div><span>关联 Pod</span><b>${pods.length}</b></div></div></section></div><section class="section-box"><h4>生成的 Jobs</h4><div class="table-wrap"><table class="resource-table compact-table"><thead><tr><th>Job</th><th>状态</th><th>完成</th><th>活动 Pod</th></tr></thead><tbody>${jobRows(jobs, namespace)}</tbody></table></div></section>`;
    }
    const deployment = replicaSetDeployment(resource);
    return `${deployment ? `<div class="controller-owner-note"><b>由 Deployment/${e(deployment.name)} 管理</b><span>副本数和 Pod 模板可能被 Deployment 控制器覆盖。通常应在所属 Deployment 上变更配置。</span></div>` : ''}<div class="detail-grid"><section class="section-box"><h4>副本状态</h4><div class="detail-lines"><div><span>期望副本</span><b>${number(resource.spec?.replicas)}</b></div><div><span>当前副本</span><b>${number(resource.status?.replicas)}</b></div><div><span>就绪副本</span><b>${number(resource.status?.readyReplicas)}</b></div><div><span>可用副本</span><b>${number(resource.status?.availableReplicas)}</b></div></div></section><section class="section-box"><h4>控制信息</h4><div class="detail-lines"><div><span>所有者</span><b>${deployment ? `Deployment/${e(deployment.name)}` : '独立 ReplicaSet'}</b></div><div><span>Selector</span><b>${e(Object.entries(resource.spec?.selector?.matchLabels || {}).map(([k, v]) => `${k}=${v}`).join(', ') || '—')}</b></div><div><span>创建时间</span><b>${e(formatTime(resource.metadata?.creationTimestamp))}</b></div></div></section></div>`;
  }

  window.batchWorkloadDetail = function (key, namespace, name) {
    const resource = resourceFor(key, namespace, name);
    if (!resource) return toast('资源已不存在');
    const def = definitions[key];
    const pods = relatedPods(key, resource);
    const state = stateFor(key, resource);
    const containers = templateContainers(resource);
    const metrics = key === 'jobs.batch'
      ? [
          ['状态', state.label],
          ['成功', number(resource.status?.succeeded)],
          ['活动', number(resource.status?.active)],
          ['失败', number(resource.status?.failed)]
        ]
      : key === 'cronjobs.batch'
        ? [
            ['状态', state.label],
            ['活动 Job', resource.status?.active?.length || 0],
            ['生成 Job', cronJobs(resource).length],
            ['关联 Pod', pods.length]
          ]
        : [
            ['状态', state.label],
            ['期望', number(resource.spec?.replicas)],
            ['就绪', number(resource.status?.readyReplicas)],
            ['关联 Pod', pods.length]
          ];
    const modalElement = document.createElement('div');
    modalElement.className = 'manage-modal';
    modalElement.innerHTML = `<div class="manage-card workload-detail-card batch-detail-card"><div class="manage-head"><div><h2>${e(name)}</h2><p>${e(namespace)} · ${def.title}</p></div><button class="close" type="button">×</button></div><div class="detail-metrics">${metrics.map(([label, value]) => `<div><span>${e(label)}</span><b>${e(value)}</b></div>`).join('')}</div><div class="detail-tabs"><button class="on" data-batch-tab="overview">概览</button><button data-batch-tab="pods">Pods (${pods.length})</button><button data-batch-tab="events">事件</button></div><div class="detail-pane" data-batch-pane="overview">${overviewHtml(key, resource, pods)}<section class="section-box"><h4>容器与镜像</h4><div class="detail-lines">${containers.map(container => `<div><span>${e(container.name)}</span><b>${e(container.image)}</b><small>${e(container.imagePullPolicy || 'IfNotPresent')}</small></div>`).join('') || '<div><span>容器</span><b>无</b></div>'}</div></section></div><div class="detail-pane hidden" data-batch-pane="pods"><div class="table-wrap"><table class="resource-table"><thead><tr><th>Pod</th><th>状态</th><th>就绪</th><th>节点</th><th>操作</th></tr></thead><tbody>${podRows(pods, namespace)}</tbody></table></div></div><div class="detail-pane hidden" data-batch-pane="events"><div class="batch-events">正在读取事件…</div></div><div class="form-footer"><button class="action-btn" id="batchDetailYaml">YAML</button>${key === 'jobs.batch' ? '<button class="action-btn" id="batchDetailRun">重新执行</button>' : ''}${key === 'cronjobs.batch' ? '<button class="action-btn" id="batchDetailRun">立即运行</button>' : ''}${key.startsWith('replicasets') ? '<button class="action-btn" id="batchDetailScale">伸缩</button>' : ''}<button class="action-btn primary-action close">关闭</button></div></div>`;
    document.body.append(modalElement);
    modalElement.querySelectorAll('.close').forEach(button => button.onclick = () => modalElement.remove());
    modalElement.querySelectorAll('[data-batch-tab]').forEach(button => button.onclick = () => {
      modalElement.querySelectorAll('[data-batch-tab]').forEach(item => item.classList.toggle('on', item === button));
      modalElement.querySelectorAll('[data-batch-pane]').forEach(item => item.classList.toggle('hidden', item.dataset.batchPane !== button.dataset.batchTab));
      if (button.dataset.batchTab === 'events' && typeof loadResourceEvents === 'function') loadResourceEvents(modalElement.querySelector('.batch-events'), namespace, name);
    });
    modalElement.querySelector('#batchDetailYaml').onclick = () => yaml(def.apiKind, namespace, name);
    const run = modalElement.querySelector('#batchDetailRun');
    if (run) run.onclick = () => {
      modalElement.remove();
      key === 'jobs.batch' ? rerunJob(namespace, name) : runCronJobNow(namespace, name);
    };
    modalElement.querySelector('#batchDetailScale')?.addEventListener('click', () => {
      modalElement.remove();
      scaleReplicaSet(namespace, name);
    });
  };

  function specialYamlSample(kind) {
    if (kind === 'Job') return `apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: batch-job\n  namespace: default\nspec:\n  backoffLimit: 3\n  template:\n    spec:\n      restartPolicy: Never\n      containers:\n      - name: task\n        image: busybox:1.36\n        command: [\"/bin/sh\"]\n        args: [\"-c\", \"date; echo job completed\"]\n`;
    if (kind === 'CronJob') return `apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  name: scheduled-job\n  namespace: default\nspec:\n  schedule: \"*/5 * * * *\"\n  concurrencyPolicy: Forbid\n  successfulJobsHistoryLimit: 3\n  failedJobsHistoryLimit: 1\n  jobTemplate:\n    spec:\n      backoffLimit: 3\n      template:\n        spec:\n          restartPolicy: Never\n          containers:\n          - name: task\n            image: busybox:1.36\n            command: [\"/bin/sh\"]\n            args: [\"-c\", \"date; echo scheduled job completed\"]\n`;
    return `apiVersion: apps/v1\nkind: ReplicaSet\nmetadata:\n  name: example-replicaset\n  namespace: default\nspec:\n  replicas: 2\n  selector:\n    matchLabels:\n      app.kubernetes.io/name: example-replicaset\n  template:\n    metadata:\n      labels:\n        app.kubernetes.io/name: example-replicaset\n    spec:\n      containers:\n      - name: app\n        image: nginx:1.27-alpine\n`;
  }

  function openSpecialYamlCreate(kind, onBack) {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card special-yaml-card"><div class="manage-head"><div><h2>YAML 创建 ${e(kind)}</h2><p>支持使用 --- 分隔多个 Kubernetes 对象</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button data-back-form type="button">表单创建</button><button class="on" type="button">YAML 创建</button></div><textarea id="specialWorkloadYaml" class="yaml-editor yaml-mode" spellcheck="false" placeholder="${e(specialYamlSample(kind))}"></textarea><div id="specialYamlError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="specialYamlApply" type="button">校验并创建</button></div></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.querySelector('[data-back-form]').onclick = () => {
      overlay.remove();
      onBack();
    };
    overlay.querySelector('#specialYamlApply').onclick = async () => {
      const button = overlay.querySelector('#specialYamlApply');
      const error = overlay.querySelector('#specialYamlError');
      button.disabled = true;
      button.textContent = '校验中…';
      error.classList.add('hidden');
      try {
        const body = overlay.querySelector('#specialWorkloadYaml').value;
        if (!body.trim()) throw Error('请输入 YAML');
        await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body});
        overlay.remove();
        await load(false);
        toast(`${kind} 已创建`);
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '校验并创建';
      }
    };
  }

  function launchTaskFlow(kind) {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = '<div class="manage-card workload-launcher"></div>';
    document.body.append(overlay);
    renderWorkloadFlow(overlay, kind);
    const head = overlay.querySelector('.manage-head');
    const close = head?.querySelector('.close');
    if (head && close) {
      const yamlButton = document.createElement('button');
      yamlButton.className = 'action-btn task-yaml-switch';
      yamlButton.type = 'button';
      yamlButton.textContent = 'YAML 创建';
      yamlButton.onclick = () => {
        overlay.remove();
        openSpecialYamlCreate(kind, () => launchTaskFlow(kind));
      };
      close.before(yamlButton);
    }
  }

  const dnsLabel = value => /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(value) && value.length <= 63;
  const pairMap = text => String(text || '').split('\n').map(line => line.trim()).filter(Boolean).reduce((result, line) => {
    const at = line.indexOf('=');
    if (at > 0) result[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    return result;
  }, {});

  function replicaSetManifest(card) {
    const value = id => card.querySelector(id).value.trim();
    const name = value('#rsName');
    const labels = {'app.kubernetes.io/name': name, ...pairMap(value('#rsLabels'))};
    const annotations = pairMap(value('#rsAnnotations'));
    const command = value('#rsCommand');
    const args = value('#rsArgs').split('\n').map(item => item.trim()).filter(Boolean);
    const ports = value('#rsPorts').split('\n').map(line => line.trim()).filter(Boolean).map((line, index) => {
      const [portName, port, protocol = 'TCP'] = line.split(',').map(item => item.trim());
      return {name: portName || `port-${index + 1}`, containerPort: number(port), protocol: protocol || 'TCP'};
    }).filter(port => port.containerPort > 0);
    const requests = {};
    const limits = {};
    if (value('#rsCpuRequest')) requests.cpu = value('#rsCpuRequest');
    if (value('#rsMemoryRequest')) requests.memory = value('#rsMemoryRequest');
    if (value('#rsCpuLimit')) limits.cpu = value('#rsCpuLimit');
    if (value('#rsMemoryLimit')) limits.memory = value('#rsMemoryLimit');
    const container = {
      name: value('#rsContainer'),
      image: value('#rsImage'),
      imagePullPolicy: value('#rsPull')
    };
    if (ports.length) container.ports = ports;
    if (command) container.command = [command];
    if (args.length) container.args = args;
    if (Object.keys(requests).length || Object.keys(limits).length) container.resources = {requests, limits};
    const podSpec = {containers: [container]};
    const serviceAccount = value('#rsServiceAccount');
    const nodeSelector = pairMap(value('#rsNodeSelector'));
    if (serviceAccount) podSpec.serviceAccountName = serviceAccount;
    if (Object.keys(nodeSelector).length) podSpec.nodeSelector = nodeSelector;
    return {
      apiVersion: 'apps/v1',
      kind: 'ReplicaSet',
      metadata: {
        name,
        namespace: value('#rsNamespace'),
        labels,
        ...(Object.keys(annotations).length ? {annotations} : {})
      },
      spec: {
        replicas: number(value('#rsReplicas')),
        selector: {matchLabels: {'app.kubernetes.io/name': name}},
        template: {metadata: {labels, ...(Object.keys(annotations).length ? {annotations} : {})}, spec: podSpec}
      }
    };
  }

  function launchReplicaSetForm() {
    const namespaces = it('namespaces').map(item => item.metadata.name);
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card replicaset-create-card"><div class="manage-head"><div><h2>创建 ReplicaSet</h2><p>独立副本控制器；Deployment 管理的 ReplicaSet 不应在这里创建或更新</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button class="on" type="button">表单创建</button><button data-rs-yaml type="button">YAML 创建</button></div><div class="replicaset-form-scroll"><section class="section-box"><h4>基本信息</h4><div class="form-grid"><label>名称<input id="rsName"></label><label>命名空间<select id="rsNamespace">${namespaces.map(namespace => `<option value="${e(namespace)}" ${namespace === 'default' ? 'selected' : ''}>${e(namespace)}</option>`).join('') || '<option value="default">default</option>'}</select></label><label>副本数<input id="rsReplicas" type="number" min="0" max="1000" value="1"></label><label>拉取策略<select id="rsPull"><option>IfNotPresent</option><option>Always</option><option>Never</option></select></label><label>容器名称<input id="rsContainer"></label><label class="full">容器镜像<input id="rsImage"></label></div></section><section class="section-box"><h4>运行配置</h4><div class="form-grid"><label class="full">启动命令 Command（单项）<input id="rsCommand" placeholder="留空使用镜像默认命令"></label><label class="full">启动参数 Args（每行一项）<textarea id="rsArgs" class="mini-area" placeholder="每行一个参数"></textarea></label><label class="full">容器端口（每行：名称,端口,协议）<textarea id="rsPorts" class="mini-area" placeholder="按需填写"></textarea></label><label>ServiceAccount<input id="rsServiceAccount" placeholder="留空使用 default"></label><label class="full">节点选择器（每行 KEY=VALUE）<textarea id="rsNodeSelector" class="mini-area"></textarea></label></div></section><section class="section-box"><h4>资源限制</h4><div class="form-grid"><label>CPU Request<input id="rsCpuRequest" placeholder="例如 100m"></label><label>CPU Limit<input id="rsCpuLimit" placeholder="例如 1"></label><label>内存 Request<input id="rsMemoryRequest" placeholder="例如 128Mi"></label><label>内存 Limit<input id="rsMemoryLimit" placeholder="例如 512Mi"></label></div></section><section class="section-box"><h4>元数据</h4><div class="form-grid"><label class="full">标签（每行 KEY=VALUE）<textarea id="rsLabels" class="mini-area"></textarea></label><label class="full">注解（每行 KEY=VALUE）<textarea id="rsAnnotations" class="mini-area"></textarea></label></div></section></div><div id="replicaSetCreateError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="replicaSetCreate" type="button">校验并创建</button></div></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.querySelector('[data-rs-yaml]').onclick = () => {
      overlay.remove();
      openSpecialYamlCreate('ReplicaSet', launchReplicaSetForm);
    };
    overlay.querySelector('#replicaSetCreate').onclick = async () => {
      const button = overlay.querySelector('#replicaSetCreate');
      const error = overlay.querySelector('#replicaSetCreateError');
      const manifest = replicaSetManifest(overlay);
      const problems = [];
      if (!dnsLabel(manifest.metadata.name)) problems.push('名称必须是长度不超过 63 的 Kubernetes DNS 标签');
      if (!manifest.metadata.namespace) problems.push('请选择命名空间');
      if (!manifest.spec.template.spec.containers[0].name) problems.push('容器名称不能为空');
      if (!manifest.spec.template.spec.containers[0].image) problems.push('容器镜像不能为空');
      if (problems.length) {
        error.textContent = problems.join('\n');
        error.classList.remove('hidden');
        return;
      }
      button.disabled = true;
      button.textContent = '校验中…';
      error.classList.add('hidden');
      try {
        await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body: JSON.stringify(manifest)});
        overlay.remove();
        await load(false);
        toast('ReplicaSet 已创建');
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        button.disabled = false;
        button.textContent = '校验并创建';
      }
    };
  }

  appWizard2 = function () {
    if (workloadKind === 'jobs.batch') return launchTaskFlow('Job');
    if (workloadKind === 'cronjobs.batch') return launchTaskFlow('CronJob');
    if (workloadKind === 'replicasets' || workloadKind === 'replicasets.apps') return launchTaskFlow('ReplicaSet');
    return previousAppWizard();
  };
})();
