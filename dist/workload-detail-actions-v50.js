/* Unified workload details, contextual management and in-product deletion confirmation. */
(() => {
  const controllerKeys = new Set(['deployments', 'statefulsets', 'daemonsets']);
  const workloadAPIs = {
    deployments: 'deployment',
    statefulsets: 'statefulset',
    daemonsets: 'daemonset',
    'jobs.batch': 'job',
    'cronjobs.batch': 'cronjob',
    replicasets: 'replicaset',
    'replicasets.apps': 'replicaset',
    pods: 'pod'
  };
  const workloadDeleteKinds = new Set(Object.values(workloadAPIs));
  const titles = {
    deployment: 'Deployment',
    statefulset: 'StatefulSet',
    daemonset: 'DaemonSet',
    job: 'Job',
    cronjob: 'CronJob',
    replicaset: 'ReplicaSet',
    pod: 'Pod'
  };

  function dismissOnBackdrop(overlay) {
    if (!overlay || overlay.dataset.backdropDismiss === 'true') return;
    overlay.dataset.backdropDismiss = 'true';
    overlay.addEventListener('mousedown', event => {
      if (event.target === overlay) overlay.remove();
    });
  }

  function actionMenu(card, actions) {
    const head = card?.querySelector('.manage-head');
    const close = head?.querySelector('.close');
    if (!head || !close) return;
    head.querySelector('.detail-function-menu')?.remove();
    const menu = document.createElement('details');
    menu.className = 'detail-function-menu';
    menu.innerHTML = `<summary>管理 <i>⌄</i></summary><div role="menu">${actions.map(action => `<button type="button" role="menuitem" data-detail-action="${action.id}" class="${action.danger ? 'danger' : ''}"><span>${e(action.label)}</span>${action.note ? `<small>${e(action.note)}</small>` : ''}</button>`).join('')}</div>`;
    close.before(menu);
    menu.addEventListener('toggle', () => {
      if (!menu.open || matchMedia('(max-width: 640px)').matches) return;
      const available = window.innerHeight - menu.getBoundingClientRect().bottom - 20;
      menu.querySelector('[role="menu"]').style.maxHeight = `${Math.max(80, available)}px`;
    });
    menu.querySelectorAll('[data-detail-action]').forEach(button => {
      button.onclick = event => {
        event.stopPropagation();
        menu.open = false;
        const action = actions.find(item => item.id === button.dataset.detailAction);
        action?.run();
      };
    });
  }

  function prepareDetail(overlay, card) {
    if (!overlay || !card) return;
    card.querySelector('.form-footer')?.remove();
    if (card.querySelector('.detail-tabs')) card.classList.add('workload-tabbed-detail');
    dismissOnBackdrop(overlay);
  }

  function closeThen(overlay, callback) {
    // Keep the resource detail mounted below the child operation.  The child
    // modal is appended after it, so closing/cancelling naturally returns to
    // the exact tab and scroll position the operator came from.
    overlay?.classList.add('operation-context-parent');
    setTimeout(callback, 0);
  }

  const previousDelete = del;
  window.openTypedDelete = function(kind, namespace, name, options = {}) {
    const title = titles[kind] || kind;
    const warning = options.warning || (kind === 'pod'
      ? '删除 Pod 后，所属控制器可能立即创建新的 Pod。'
      : '删除后无法从平台恢复，请确认对象名称和命名空间。');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal destructive-confirm-overlay';
    overlay.innerHTML = `<div class="manage-card destructive-confirm-card"><div class="manage-head"><div><h2>删除 ${e(title)}</h2><p>${e(namespace)} / ${e(name)}</p></div><button class="close" type="button">×</button></div><div class="destructive-warning"><b>此操作不可撤销</b><span>${e(warning)}</span></div><label class="destructive-name-field">输入资源名称 <code>${e(name)}</code> 以确认<input id="deleteResourceName" autocomplete="off" spellcheck="false" placeholder="${e(name)}"></label><div id="deleteResourceError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger destructive-submit" id="deleteResourceSubmit" type="button" disabled>确认删除</button></div></div>`;
    document.body.append(overlay);
    dismissOnBackdrop(overlay);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    const input = overlay.querySelector('#deleteResourceName');
    const submit = overlay.querySelector('#deleteResourceSubmit');
    const error = overlay.querySelector('#deleteResourceError');
    input.oninput = () => { submit.disabled = input.value !== name; };
    input.onkeydown = event => { if (event.key === 'Enter' && !submit.disabled) submit.click(); };
    submit.onclick = async () => {
      submit.disabled = true;
      submit.textContent = '正在删除…';
      error.classList.add('hidden');
      try {
        await api(`/api/resource?kind=${encodeURIComponent(kind)}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`, {method: 'DELETE'});
        overlay.remove();
        document.querySelectorAll('.workload-detail-card,.workload-manage-card').forEach(card => card.closest('.manage-modal')?.remove());
        await load(false);
        toast(`${title} 已提交删除`);
        options.onSuccess?.();
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        submit.disabled = false;
        submit.textContent = '确认删除';
      }
    };
    requestAnimationFrame(() => input.focus());
    return overlay;
  };

  del = function(kind, namespace, name) {
    if (!workloadDeleteKinds.has(kind)) return previousDelete(kind, namespace, name);
    let warning = '';
    if (kind === 'replicaset') {
      const resource = it('replicasets').find(item => ns(item) === namespace && item.metadata?.name === name);
      const owner = (resource?.metadata?.ownerReferences || []).find(item => item.kind === 'Deployment');
      if (owner) warning = `此 ReplicaSet 由 Deployment/${owner.name} 管理，删除后可能被自动重建。`;
    }
    return openTypedDelete(kind, namespace, name, {warning});
  };

  window.deleteReplicaSet = (namespace, name) => del('replicaset', namespace, name);

  const previousWorkloadDetail = workloadDetail;
  workloadDetail = function(key, namespace, name) {
    previousWorkloadDetail(key, namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.workload-detail-card');
    const resource = it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!card || !resource) return;
    prepareDetail(overlay, card);
    const replicas = key === 'daemonsets' ? Number(resource.status?.desiredNumberScheduled || 0) : Number(resource.spec?.replicas || 0);
    const running = replicas > 0;
    const paused = resource.spec?.paused === true;
    const apiKind = workloadAPIs[key];
    const open = callback => closeThen(overlay, callback);
    const actions = [
      {id: 'update', label: '更新配置', run: () => open(() => workloadFormEditV9(key, namespace, name))},
      {id: 'runtime', label: '命令与环境', run: () => open(() => workloadRuntimeEdit(key, namespace, name))},
      {id: 'image', label: '修改镜像', run: () => open(() => workloadImageEdit(key, namespace, name))}
    ];
    if (key !== 'daemonsets') {
      actions.push(
        {id: 'scale', label: '副本伸缩', run: () => open(() => workloadScaleEdit(key, namespace, name, replicas))},
        {id: 'run-state', label: running ? '停止运行' : '启动运行', run: () => open(() => workloadRunState(key, namespace, name, running ? 'stop' : 'start'))}
      );
    }
    if (key === 'deployments') actions.push({id: 'release-state', label: paused ? '恢复发布' : '暂停发布', run: () => open(() => rolloutState(key, namespace, name, paused ? 'resume' : 'pause', replicas))});
    actions.push(
      {id: 'restart', label: '滚动重启', run: () => open(() => rolloutState(key, namespace, name, 'restart', replicas))},
      {id: 'history', label: '发布历史 / 回滚', run: () => open(() => workloadRolloutHistory(key, namespace, name))},
      {id: 'diagnose', label: '资源诊断', run: () => open(() => resourceDescribe(apiKind, namespace, name))}
    );
    if (key !== 'daemonsets' && typeof workloadAutoscale === 'function') actions.push({id: 'autoscale', label: '弹性伸缩 HPA', run: () => open(() => workloadAutoscale(key, namespace, name))});
    actions.push(
      {id: 'yaml', label: '高级 YAML', run: () => open(() => yaml(apiKind, namespace, name))},
      {id: 'delete', label: '删除工作负载', danger: true, run: () => open(() => del(apiKind, namespace, name))}
    );
    actionMenu(card, actions);
  };

  workloadManage = function(key, namespace, name) {
    workloadDetail(key, namespace, name);
  };

  workloadActions = function(key, resource) {
    const namespace = e(ns(resource));
    const name = e(resource.metadata.name);
    return `<div class="row-actions workload-ops"><button class="primary-row-action" onclick="workloadDetail('${key}','${namespace}','${name}')">详情</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','logs')">日志</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','terminal')">终端</button></div>`;
  };

  const previousBatchDetail = window.batchWorkloadDetail;
  if (typeof previousBatchDetail === 'function') {
    window.batchWorkloadDetail = function(key, namespace, name) {
      previousBatchDetail(key, namespace, name);
      const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
      const card = overlay?.querySelector('.batch-detail-card');
      const resource = it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
      if (!card || !resource) return;
      prepareDetail(overlay, card);
      const apiKind = workloadAPIs[key] || 'replicaset';
      const open = callback => closeThen(overlay, callback);
      const actions = [];
      if (key === 'jobs.batch') {
        const finished = (resource.status?.conditions || []).some(condition => ['Complete', 'Failed'].includes(condition.type) && condition.status === 'True');
        if (!finished) actions.push({id: 'suspend', label: resource.spec?.suspend ? '恢复任务' : '暂停任务', run: () => open(() => setJobSuspend(namespace, name, !resource.spec?.suspend))});
        actions.push({id: 'rerun', label: '重新执行（新 Job）', run: () => open(() => rerunJob(namespace, name))});
      } else if (key === 'cronjobs.batch') {
        actions.push(
          {id: 'schedule', label: resource.spec?.suspend ? '恢复调度' : '暂停调度', run: () => open(() => setCronJobSuspend(namespace, name, !resource.spec?.suspend))},
          {id: 'run-now', label: '立即运行', run: () => open(() => runCronJobNow(namespace, name))}
        );
      } else {
        actions.push({id: 'scale', label: '副本伸缩', run: () => open(() => scaleReplicaSet(namespace, name))});
      }
      actions.push(
        {id: 'diagnose', label: '资源诊断', run: () => open(() => resourceDescribe(apiKind, namespace, name))},
        {id: 'yaml', label: '高级 YAML', run: () => open(() => yaml(apiKind, namespace, name))},
        {id: 'delete', label: `删除 ${titles[apiKind] || apiKind}`, danger: true, run: () => open(() => del(apiKind, namespace, name))}
      );
      actionMenu(card, actions);
    };
  }

  const previousPodDetail = podDetail;
  podDetail = function(namespace, name) {
    previousPodDetail(namespace, name);
    const overlay = [...document.querySelectorAll('.manage-modal')].at(-1);
    const card = overlay?.querySelector('.workload-detail-card');
    if (!card) return;
    prepareDetail(overlay, card);
    const open = callback => closeThen(overlay, callback);
    actionMenu(card, [
      {id: 'logs', label: '查看日志', run: () => open(() => podLogsV3(namespace, name))},
      {id: 'terminal', label: '容器终端', run: () => open(() => podTerminal(namespace, name))},
      {id: 'files', label: '容器文件', run: () => open(() => podFiles(namespace, name))},
      {id: 'diagnose', label: '资源诊断', run: () => open(() => resourceDescribe('pod', namespace, name))},
      {id: 'yaml', label: '高级 YAML', run: () => open(() => yaml('pod', namespace, name))},
      {id: 'delete', label: '删除 Pod', danger: true, run: () => open(() => del('pod', namespace, name))}
    ]);
  };

  const previousBatchRun = window.runWorkloadBatch;
  window.runWorkloadBatch = function(action, button) {
    if (action !== 'delete') return previousBatchRun(action, button);
    const kinds = {deployments: 'deployment', statefulsets: 'statefulset', daemonsets: 'daemonset', 'jobs.batch': 'job', 'cronjobs.batch': 'cronjob', replicasets: 'replicaset', 'replicasets.apps': 'replicaset'};
    const selected = [...(window.workloadBatchSelection || [])].map(id => {
      const [key, namespace, ...parts] = id.split('/');
      return {key, namespace, name: parts.join('/'), kind: kinds[key]};
    }).filter(item => item.kind && item.key === workloadKind);
    if (!selected.length) return toast('请先选择工作负载');
    const phrase = selected[0].name;
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal destructive-confirm-overlay';
    overlay.innerHTML = `<div class="manage-card destructive-confirm-card batch-delete-card"><div class="manage-head"><div><h2>批量删除 ${selected.length} 个工作负载</h2><p>仅作用于当前 ${e(workloadKinds[workloadKind] || '工作负载')} 列表</p></div><button class="close" type="button">×</button></div><div class="destructive-warning"><b>此操作不可撤销</b><span>将删除：${selected.slice(0, 6).map(item => e(`${item.namespace}/${item.name}`)).join('、')}${selected.length > 6 ? ` 等 ${selected.length} 项` : ''}</span></div><label class="destructive-name-field">输入第一个资源名称 <code>${e(phrase)}</code> 以确认<input id="batchDeleteName" autocomplete="off" spellcheck="false" placeholder="${e(phrase)}"></label><div id="batchDeleteError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger destructive-submit" id="batchDeleteSubmit" type="button" disabled>删除 ${selected.length} 项</button></div></div>`;
    document.body.append(overlay);
    dismissOnBackdrop(overlay);
    overlay.querySelectorAll('.close').forEach(item => item.onclick = () => overlay.remove());
    const input = overlay.querySelector('#batchDeleteName');
    const submit = overlay.querySelector('#batchDeleteSubmit');
    const error = overlay.querySelector('#batchDeleteError');
    input.oninput = () => { submit.disabled = input.value !== phrase; };
    input.onkeydown = event => { if (event.key === 'Enter' && !submit.disabled) submit.click(); };
    let pending = [...selected];
    submit.onclick = async () => {
      submit.disabled = true;
      const failed = [];
      const failedItems = [];
      let complete = 0;
      for (const item of pending) {
        submit.textContent = `正在删除 ${complete}/${pending.length}`;
        try {
          await api(`/api/resource?kind=${encodeURIComponent(item.kind)}&namespace=${encodeURIComponent(item.namespace)}&name=${encodeURIComponent(item.name)}`, {method: 'DELETE'});
        } catch (cause) {
          failed.push(`${item.namespace}/${item.name}: ${cause.message}`);
          failedItems.push(item);
        }
        complete += 1;
      }
      if (failed.length) {
        pending = failedItems;
        error.textContent = failed.join('\n');
        error.classList.remove('hidden');
        submit.disabled = false;
        submit.textContent = `重试删除失败项（${pending.length}）`;
        return;
      }
      window.workloadBatchSelection.clear();
      overlay.remove();
      await load(false);
      toast(`已提交删除 ${selected.length} 个工作负载`);
    };
    requestAnimationFrame(() => input.focus());
  };
})();
