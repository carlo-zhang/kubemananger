/* Keep name-click details and row-level management as two distinct workflows. */
(() => {
  const controllerKinds = new Set(['deployments', 'statefulsets', 'daemonsets']);
  const apiKinds = {deployments:'deployment', statefulsets:'statefulset', daemonsets:'daemonset', 'jobs.batch':'job', 'cronjobs.batch':'cronjob', replicasets:'replicaset', 'replicasets.apps':'replicaset'};
  const titles = {deployments:'Deployment', statefulsets:'StatefulSet', daemonsets:'DaemonSet', 'jobs.batch':'Job', 'cronjobs.batch':'CronJob', replicasets:'ReplicaSet', 'replicasets.apps':'ReplicaSet'};

  const getResource = (key, namespace, name) => (it(key) || []).find(item => ns(item) === namespace && item.metadata?.name === name);
  const escapeValue = value => e(String(value ?? ''));
  const closeThen = (overlay, callback) => {
    // Management is a persistent context, not a disposable launcher.  Child
    // editors/confirmations are layered above it and reveal it again on close.
    overlay.classList.add('operation-context-parent');
    setTimeout(callback, 0);
  };

  function actionButton(action) {
    return `<button type="button" data-quick-action="${escapeValue(action.id)}" class="${action.tone || ''}"><span>${escapeValue(action.label)}</span>${action.note ? `<small>${escapeValue(action.note)}</small>` : ''}</button>`;
  }

  function openQuickPanel(options) {
    const overlay = document.createElement('div');
    const dangerGroups = options.groups.filter(group => group.title === '危险操作');
    const visibleGroups = options.groups.filter(group => group.title !== '危险操作');
    const dangerActions = dangerGroups.flatMap(group => group.actions);
    overlay.className = 'manage-modal workload-quick-overlay';
    overlay.innerHTML = `<div class="manage-card workload-quick-card"><div class="manage-head"><div><h2>管理 ${escapeValue(options.title)} · ${escapeValue(options.name)}</h2><p>${escapeValue(options.namespace)}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="workload-quick-status">${options.metrics.map(([label, value]) => `<div><span>${escapeValue(label)}</span><b title="${escapeValue(value)}">${escapeValue(value)}</b></div>`).join('')}</div><div class="workload-quick-groups">${visibleGroups.filter(group => group.actions.length).map(group => `<section class="workload-quick-group"><h4>${escapeValue(group.title)}</h4><div class="workload-quick-actions">${group.actions.map(actionButton).join('')}</div></section>`).join('')}</div><div class="form-footer workload-quick-footer"><div>${dangerActions.map(actionButton).join('')}</div></div></div>`;
    document.body.append(overlay);
    overlay.querySelectorAll('.close').forEach(button => { button.onclick = () => overlay.remove(); });
    overlay.addEventListener('mousedown', event => { if (event.target === overlay) overlay.remove(); });
    const actions = options.groups.flatMap(group => group.actions);
    overlay.querySelectorAll('[data-quick-action]').forEach(button => {
      button.onclick = () => {
        const action = actions.find(item => item.id === button.dataset.quickAction);
        if (action) closeThen(overlay, action.run);
      };
    });
    return overlay;
  }

  window.workloadManage = function(key, namespace, name) {
    if (!controllerKinds.has(key)) return window.batchWorkloadManage?.(key, namespace, name);
    const resource = getResource(key, namespace, name);
    if (!resource) return toast('工作负载已不存在');
    const desired = key === 'daemonsets' ? Number(resource.status?.desiredNumberScheduled || 0) : Number(resource.spec?.replicas || 0);
    const ready = key === 'daemonsets' ? Number(resource.status?.numberReady || 0) : Number(resource.status?.readyReplicas || 0);
    const running = desired > 0;
    const paused = resource.spec?.paused === true;
    const containers = resource.spec?.template?.spec?.containers || [];
    const apiKind = apiKinds[key];
    const configuration = [
      {id:'update', label:'更新配置', note:'表单', run:() => workloadFormEditV9(key, namespace, name)},
      {id:'runtime', label:'命令与环境', note:'容器', run:() => workloadRuntimeEdit(key, namespace, name)},
      {id:'image', label:'修改镜像', note:`${containers.length} 容器`, run:() => workloadImageEdit(key, namespace, name)},
      ...(key === 'daemonsets' ? [] : [{id:'scale', label:'副本伸缩', note:String(desired), run:() => workloadScaleEdit(key, namespace, name, desired)}]),
      {id:'yaml', label:'高级 YAML', note:'编辑', run:() => yaml(apiKind, namespace, name)},
      {id:'diagnose', label:'资源诊断', note:'Describe', run:() => resourceDescribe(apiKind, namespace, name)}
    ];
    const schedulingAndRelease = [
      {id:'release-strategy', label:'发布策略', note:resource.spec?.strategy?.type || resource.spec?.updateStrategy?.type || '默认', run:() => workloadUnifiedEditor(key, namespace, name, {initialTab:'basic'})},
      {id:'scheduling', label:'节点调度', note:schedulingNote(resource.spec?.template?.spec), run:() => workloadUnifiedEditor(key, namespace, name, {initialTab:'scheduling'})}
    ];
    const lifecycle = [
      ...(key === 'daemonsets' ? [] : [{id:'run-state', label:running ? '停止运行' : '启动运行', note:running ? '副本归零' : '恢复副本', tone:running ? 'danger' : 'primary', run:() => workloadRunState(key, namespace, name, running ? 'stop' : 'start')}]),
      ...(key === 'deployments' ? [{id:'release-state', label:paused ? '恢复发布' : '暂停发布', note:'Deployment', run:() => rolloutState(key, namespace, name, paused ? 'resume' : 'pause', desired)}] : []),
      {id:'restart', label:'滚动重启', note:'Rolling', run:() => restartWorkload(key, namespace, name)},
      {id:'history', label:'发布历史 / 回滚', note:'Revision', run:() => workloadRolloutHistory(key, namespace, name)}
    ];
    return openQuickPanel({
      key, namespace, name, title:titles[key],
      metrics:[['状态', key !== 'daemonsets' && !running ? '已停止' : ready === desired ? 'Ready' : '更新中'], ['就绪 / 期望', `${ready} / ${desired}`], ['容器', containers.length], ['更新策略', resource.spec?.strategy?.type || resource.spec?.updateStrategy?.type || '—']],
      groups:[
        {title:'配置', actions:configuration},
        {title:'调度与发布管理', actions:schedulingAndRelease},
        {title:'运行与发布', actions:lifecycle},
        {title:'危险操作', actions:[{id:'delete', label:`删除 ${titles[key]}`, tone:'danger', run:() => del(apiKind, namespace, name)}]}
      ]
    });
  };

  function schedulingNote(spec = {}) {
    if (spec.nodeName) return `节点 ${spec.nodeName}`;
    const selectors = Object.keys(spec.nodeSelector || {}).length;
    const tolerations = (spec.tolerations || []).length;
    if (selectors || tolerations || spec.affinity) return `${selectors} 标签 · ${tolerations} 容忍`;
    return '未指定';
  }

  window.batchWorkloadManage = function(key, namespace, name) {
    const resource = getResource(key, namespace, name);
    if (!resource) return toast('工作负载已不存在');
    const apiKind = apiKinds[key];
    const containers = key === 'cronjobs.batch' ? resource.spec?.jobTemplate?.spec?.template?.spec?.containers || [] : resource.spec?.template?.spec?.containers || [];
    const actions = [];
    let state = '运行中';
    let progress = '—';
    if (key === 'jobs.batch') {
      const finished = (resource.status?.conditions || []).some(condition => ['Complete', 'Failed'].includes(condition.type) && condition.status === 'True');
      state = resource.spec?.suspend ? '已暂停' : finished ? (Number(resource.status?.succeeded || 0) ? '已完成' : '执行失败') : '执行中';
      progress = `${Number(resource.status?.succeeded || 0)} / ${Number(resource.spec?.completions ?? 1)}`;
      if (!finished) actions.push({id:'suspend', label:resource.spec?.suspend ? '恢复任务' : '暂停任务', note:'Job', run:() => setJobSuspend(namespace, name, !resource.spec?.suspend)});
      actions.push({id:'rerun', label:'重新执行', note:'创建新 Job', tone:'primary', run:() => rerunJob(namespace, name)});
    } else if (key === 'cronjobs.batch') {
      state = resource.spec?.suspend ? '调度已暂停' : '调度中';
      progress = resource.spec?.schedule || '—';
      actions.push(
        {id:'schedule', label:resource.spec?.suspend ? '恢复调度' : '暂停调度', note:'CronJob', run:() => setCronJobSuspend(namespace, name, !resource.spec?.suspend)},
        {id:'run-now', label:'立即运行', note:'创建 Job', tone:'primary', run:() => runCronJobNow(namespace, name)}
      );
    } else {
      const desired = Number(resource.spec?.replicas || 0);
      const ready = Number(resource.status?.readyReplicas || 0);
      state = desired === 0 ? '已停止' : ready === desired ? 'Ready' : '更新中';
      progress = `${ready} / ${desired}`;
      actions.push({id:'scale', label:'副本伸缩', note:String(desired), tone:'primary', run:() => scaleReplicaSet(namespace, name)});
    }
    actions.push(
      {id:'yaml', label:'高级 YAML', note:'编辑', run:() => yaml(apiKind, namespace, name)},
      {id:'diagnose', label:'资源诊断', note:'Describe', run:() => resourceDescribe(apiKind, namespace, name)}
    );
    return openQuickPanel({
      key, namespace, name, title:titles[key] || '工作负载',
      metrics:[['状态', state], [key === 'cronjobs.batch' ? '计划' : '进度', progress], ['容器', containers.length], ['类型', titles[key] || key]],
      groups:[
        {title:'运行与配置', actions},
        {title:'危险操作', actions:[{id:'delete', label:`删除 ${titles[key] || '工作负载'}`, tone:'danger', run:() => del(apiKind, namespace, name)}]}
      ]
    });
  };

  workloadActions = function(key, resource) {
    const namespace = escapeValue(ns(resource));
    const name = escapeValue(resource.metadata.name);
    return `<div class="row-actions workload-ops"><button class="primary-row-action" onclick="workloadManage('${key}','${namespace}','${name}')">管理</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','logs')">日志</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','terminal')">终端</button></div>`;
  };
})();
