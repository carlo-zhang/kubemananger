/* Consistent in-product confirmations for non-destructive workload operations. */
(() => {
  const escapeHTML = value => typeof window.e === 'function'
    ? window.e(String(value ?? ''))
    : String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

  // Treat every modal opened from another modal as a child operation.  A
  // detail or management card must remain mounted so cancelling YAML, logs,
  // terminal, diagnostics or an editor returns to the exact parent context
  // (including its tab and scroll position).  Individual modules still mark
  // known parents explicitly; this observer covers older and extension
  // dialogs that append a modal without doing so themselves.
  const modalParents = new WeakMap();
  const modalReturnFocus = new WeakMap();

  function connectedChildren(parent) {
    return [...document.querySelectorAll('.manage-modal')].filter(modal => modalParents.get(modal) === parent);
  }

  function restoreModalParent(child) {
    const parent = modalParents.get(child);
    if (!parent) return;
    modalParents.delete(child);
    if (!parent.isConnected || connectedChildren(parent).length) return;
    parent.classList.remove('operation-context-parent');
    parent.inert = false;
    parent.removeAttribute('aria-hidden');
    const returnFocus = modalReturnFocus.get(child);
    modalReturnFocus.delete(child);
    requestAnimationFrame(() => {
      if (!parent.isConnected) return;
      const target = returnFocus?.isConnected
        ? returnFocus
        : parent.querySelector('.manage-head .close,button,input,select,textarea,[tabindex]:not([tabindex="-1"])');
      target?.focus?.({preventScroll:true});
    });
  }

  function registerModalChild(child) {
    if (!(child instanceof HTMLElement) || !child.classList.contains('manage-modal') || modalParents.has(child)) return;
    const modals = [...document.querySelectorAll('.manage-modal')];
    const childIndex = modals.indexOf(child);
    if (childIndex <= 0) return;
    const parent = [...modals.slice(0, childIndex)].reverse().find(modal => modal.isConnected && !modal.hidden);
    if (!parent) return;
    const focused = document.activeElement instanceof HTMLElement && parent.contains(document.activeElement)
      ? document.activeElement
      : null;
    modalParents.set(child, parent);
    modalReturnFocus.set(child, focused);
    parent.classList.add('operation-context-parent');
    parent.inert = true;
    parent.setAttribute('aria-hidden', 'true');
    child.classList.add('operation-context-child');
    child.style.setProperty('--operation-modal-depth', String(modals.length));
  }

  new MutationObserver(records => {
    records.forEach(record => {
      record.addedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        if (node.classList.contains('manage-modal')) registerModalChild(node);
        node.querySelectorAll?.('.manage-modal').forEach(registerModalChild);
      });
      record.removedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        if (node.classList.contains('manage-modal')) restoreModalParent(node);
        node.querySelectorAll?.('.manage-modal').forEach(restoreModalParent);
      });
    });
  }).observe(document.body, {childList:true, subtree:true});

  function mountDialog(options, content, submitLabel) {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal operation-confirm-overlay';
    overlay.innerHTML = `<div class="manage-card operation-confirm-card"><div class="manage-head"><div><h2>${escapeHTML(options.title || '确认操作')}</h2><p>${escapeHTML(options.context || '')}</p></div><button class="close" type="button" aria-label="关闭">×</button></div>${content}<div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action operation-confirm-submit" type="button">${escapeHTML(submitLabel || '确认执行')}</button></div></div>`;
    document.body.append(overlay);
    return overlay;
  }

  window.platformConfirmAction = function(options = {}) {
    return new Promise(resolve => {
      const tone = options.warning ? ' warning' : '';
      const content = `<div class="operation-confirm-summary${tone}"><b>${escapeHTML(options.heading || '请确认本次操作')}</b><span>${escapeHTML(options.description || '该操作会立即提交到当前集群。')}</span></div>`;
      const overlay = mountDialog(options, content, options.submitLabel || '确认执行');
      let settled = false;
      const finish = value => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        resolve(value);
      };
      const onKeydown = event => {
        if (event.key === 'Escape') finish(false);
      };
      document.addEventListener('keydown', onKeydown, true);
      overlay.querySelectorAll('.close').forEach(button => { button.onclick = () => finish(false); });
      overlay.querySelector('.operation-confirm-submit').onclick = () => finish(true);
      overlay.addEventListener('mousedown', event => { if (event.target === overlay) finish(false); });
      requestAnimationFrame(() => overlay.querySelector('.operation-confirm-submit')?.focus({preventScroll:true}));
    });
  };

  window.platformNumberDialog = function(options = {}) {
    return new Promise(resolve => {
      const min = Number.isFinite(options.min) ? options.min : 0;
      const max = Number.isFinite(options.max) ? options.max : 1000;
      const initial = Math.min(max, Math.max(min, Number(options.value) || 0));
      const warning = options.warning ? `<div class="operation-confirm-summary warning"><b>${escapeHTML(options.warningTitle || '注意')}</b><span>${escapeHTML(options.warning)}</span></div>` : '';
      const content = `${warning}<label class="operation-number-field"><span>${escapeHTML(options.label || '数值')}</span><div class="operation-number-stepper"><button type="button" data-step="-1" aria-label="减少 1">−</button><input type="number" min="${min}" max="${max}" step="1" value="${initial}" inputmode="numeric"><button type="button" data-step="1" aria-label="增加 1">＋</button></div></label><div class="operation-dialog-error" aria-live="polite"></div>`;
      const overlay = mountDialog(options, content, options.submitLabel || '应用');
      const input = overlay.querySelector('input');
      const submit = overlay.querySelector('.operation-confirm-submit');
      const error = overlay.querySelector('.operation-dialog-error');
      let settled = false;
      const current = () => Number(input.value);
      const validate = () => {
        const value = current();
        const valid = Number.isInteger(value) && value >= min && value <= max;
        submit.disabled = !valid;
        error.textContent = valid ? '' : `请输入 ${min} 到 ${max} 的整数`;
        return valid;
      };
      const finish = value => {
        if (settled) return;
        settled = true;
        document.removeEventListener('keydown', onKeydown, true);
        overlay.remove();
        resolve(value);
      };
      const onKeydown = event => {
        if (event.key === 'Escape') finish(null);
        if (event.key === 'Enter' && validate()) finish(current());
      };
      document.addEventListener('keydown', onKeydown, true);
      overlay.querySelectorAll('.close').forEach(button => { button.onclick = () => finish(null); });
      overlay.addEventListener('mousedown', event => { if (event.target === overlay) finish(null); });
      overlay.querySelectorAll('[data-step]').forEach(button => {
        button.onclick = () => {
          input.value = String(Math.min(max, Math.max(min, current() + Number(button.dataset.step))));
          validate();
          input.focus({preventScroll:true});
        };
      });
      input.oninput = validate;
      submit.onclick = () => { if (validate()) finish(current()); };
      validate();
      requestAnimationFrame(() => { input.focus({preventScroll:true}); input.select(); });
    });
  };

  const previousWorkloadRunState = window.workloadRunState;
  if (typeof previousWorkloadRunState === 'function') {
    window.workloadRunState = async function(key, namespace, name, action) {
      const accepted = await platformConfirmAction({
        title: action === 'stop' ? '停止工作负载' : '启动工作负载',
        context: `${namespace} / ${name}`,
        heading: action === 'stop' ? '副本将缩容到 0' : '恢复已记录的副本数',
        description: action === 'stop' ? '平台会保存当前副本数，之后可从同一管理菜单重新启动。' : '工作负载会按停止前记录的副本数恢复运行。',
        warning: action === 'stop',
        submitLabel: action === 'stop' ? '确认停止' : '确认启动'
      });
      if (!accepted) return false;
      const kind = {deployments:'deployment', statefulsets:'statefulset'}[key];
      if (!kind) return toast('DaemonSet 不支持副本停止，请使用节点调度控制');
      try {
        await api('/api/workload-state', {method:'POST', body:JSON.stringify({namespace, kind, name, action})});
        await load(false);
        toast(action === 'stop' ? '工作负载已停止' : '工作负载已按原副本数启动');
        return true;
      } catch (cause) {
        toast(cause.message);
        return false;
      }
    };
  }

  if (typeof window.restartWorkload === 'function') {
    window.restartWorkload = async function(key, namespace, name) {
      const accepted = await platformConfirmAction({title:'滚动重启工作负载', context:`${namespace} / ${name}`, heading:'Pod 将按更新策略逐步替换', description:'控制器模板不会被修改；重启期间可在详情页查看就绪状态和事件。', warning:true, submitLabel:'确认重启'});
      if (!accepted) return false;
      const kind = {deployments:'deployment', statefulsets:'statefulset', daemonsets:'daemonset'}[key];
      try {
        await api('/api/restart', {method:'POST', body:JSON.stringify({namespace, kind, name})});
        toast('已触发滚动重启');
        await load(false);
        return true;
      } catch (cause) {
        toast(cause.message);
        return false;
      }
    };
  }

  const previousRerunJob = window.rerunJob;
  if (typeof previousRerunJob === 'function') {
    window.rerunJob = async function(namespace, name, options = {}) {
      if (options.confirm === false) return previousRerunJob(namespace, name, options);
      const accepted = await platformConfirmAction({title:'重新执行 Job', context:`${namespace} / ${name}`, heading:'将创建一个新的 Job', description:'平台会复制当前 Job 模板并生成新名称；原 Job 和历史结果不会被修改。', submitLabel:'创建新执行'});
      if (!accepted) return false;
      return previousRerunJob(namespace, name, {...options, confirm:false});
    };
  }

  const previousRunCronJobNow = window.runCronJobNow;
  if (typeof previousRunCronJobNow === 'function') {
    window.runCronJobNow = async function(namespace, name, options = {}) {
      if (options.confirm === false) return previousRunCronJobNow(namespace, name, options);
      const accepted = await platformConfirmAction({title:'立即运行 CronJob', context:`${namespace} / ${name}`, heading:'将额外创建一次 Job', description:'不会改变 CronJob 的计划时间，也不会影响后续定时执行。', submitLabel:'立即创建 Job'});
      if (!accepted) return false;
      return previousRunCronJobNow(namespace, name, {...options, confirm:false});
    };
  }

  const previousSetJobSuspend = window.setJobSuspend;
  if (typeof previousSetJobSuspend === 'function') {
    window.setJobSuspend = async function(namespace, name, suspend) {
      const accepted = await platformConfirmAction({title:suspend ? '暂停 Job' : '恢复 Job', context:`${namespace} / ${name}`, heading:suspend ? '暂停新的 Pod 创建' : '恢复任务执行', description:suspend ? '已运行的 Pod 会根据 Kubernetes Job 行为保留，后续执行将暂停。' : '控制器会继续按照 Job 规格创建或运行 Pod。', submitLabel:suspend ? '确认暂停' : '确认恢复'});
      return accepted ? previousSetJobSuspend(namespace, name, suspend) : false;
    };
  }

  const previousSetCronJobSuspend = window.setCronJobSuspend;
  if (typeof previousSetCronJobSuspend === 'function') {
    window.setCronJobSuspend = async function(namespace, name, suspend) {
      const accepted = await platformConfirmAction({title:suspend ? '暂停 CronJob 调度' : '恢复 CronJob 调度', context:`${namespace} / ${name}`, heading:suspend ? '后续计划将暂停' : '后续计划将恢复', description:'已经创建的 Job 不受影响。', submitLabel:suspend ? '确认暂停' : '确认恢复'});
      return accepted ? previousSetCronJobSuspend(namespace, name, suspend) : false;
    };
  }

  window.scaleReplicaSet = async function(namespace, name) {
    const resources = [...(it('replicasets') || []), ...(it('replicasets.apps') || [])];
    const resource = resources.find(item => ns(item) === namespace && item.metadata?.name === name);
    if (!resource) return toast('ReplicaSet 已不存在');
    const owner = (resource.metadata?.ownerReferences || []).find(item => item.kind === 'Deployment');
    const replicas = await platformNumberDialog({
      title:'调整 ReplicaSet 副本', context:`${namespace} / ${name}`, label:'目标副本数', value:Number(resource.spec?.replicas || 0), min:0, max:1000,
      warning: owner ? `此 ReplicaSet 由 Deployment/${owner.name} 管理，Deployment 可能覆盖本次副本调整。` : '',
      warningTitle:'受 Deployment 管理', submitLabel:'更新副本'
    });
    if (replicas === null) return false;
    try {
      await api('/api/scale', {method:'PATCH', body:JSON.stringify({namespace, kind:'replicaset', name, replicas})});
      await load(false);
      toast(`ReplicaSet 已调整为 ${replicas} 个副本`);
      return true;
    } catch (cause) {
      toast(cause.message);
      return false;
    }
  };

  const previousHelmReleaseRollback = window.helmReleaseRollback;
  if (typeof previousHelmReleaseRollback === 'function') {
    window.helmReleaseRollback = async function(release, namespace, revision) {
      const accepted = await platformConfirmAction({title:'回滚 Helm Release', context:`${namespace} / ${release}`, heading:`回滚到 Revision ${revision}`, description:'Helm 会重新应用该 Revision 的 Chart 与 Values，并等待资源状态更新。', warning:true, submitLabel:'确认回滚'});
      if (!accepted) return false;
      try {
        await api('/api/helm-release', {method:'POST', body:JSON.stringify({action:'rollback', release, namespace, revision, wait:true, timeoutSeconds:180})});
        toast(`已回滚到 Revision ${revision}`);
        await helmLoad();
        document.querySelector('.helm-release-card')?.closest('.manage-modal')?.remove();
        helmReleaseDetail(release, namespace);
        return true;
      } catch (cause) {
        toast(cause.message);
        return false;
      }
    };
  }

  const previousStopForwardSession = window.stopForwardSession;
  if (typeof previousStopForwardSession === 'function') {
    window.stopForwardSession = async function(id) {
      const accepted = await platformConfirmAction({title:'停止端口转发', context:id, heading:'连接将立即中断', description:'使用该本地访问地址的会话会失效，可稍后重新创建端口转发。', warning:true, submitLabel:'停止会话'});
      if (!accepted) return false;
      try {
        await api(`/api/port-forward?id=${encodeURIComponent(id)}`, {method:'DELETE'});
        await loadForwardSessions();
        toast('端口转发已停止');
        return true;
      } catch (cause) {
        toast(cause.message);
        return false;
      }
    };
  }

  const previousWorkloadRolloutHistory = window.workloadRolloutHistory;
  if (typeof previousWorkloadRolloutHistory === 'function') {
    window.workloadRolloutHistory = async function(key, namespace, name) {
      await previousWorkloadRolloutHistory(key, namespace, name);
      const card = [...document.querySelectorAll('.rollout-history-card')].at(-1);
      const button = card?.querySelector('#rollbackWorkload');
      if (!button) return;
      button.onclick = async () => {
        const accepted = await platformConfirmAction({title:'回滚工作负载', context:`${namespace} / ${name}`, heading:'回滚到上一版本', description:'Kubernetes 会使用上一条可用的发布修订；回滚完成后仍可在历史中检查结果。', warning:true, submitLabel:'确认回滚'});
        if (!accepted) return;
        button.disabled = true;
        button.textContent = '回滚中…';
        try {
          const kind = {deployments:'deployment', statefulsets:'statefulset', daemonsets:'daemonset'}[key];
          await api('/api/rollout', {method:'POST', body:JSON.stringify({namespace, kind, name, action:'undo'})});
          card.closest('.manage-modal')?.remove();
          await load(false);
          toast('已回滚到上一版本');
        } catch (cause) {
          button.disabled = false;
          button.textContent = '回滚到上一版本';
          toast(cause.message);
        }
      };
    };
  }

  const previousRunWorkloadBatch = window.runWorkloadBatch;
  if (typeof previousRunWorkloadBatch === 'function') {
    window.runWorkloadBatch = async function(action, button) {
      if (action === 'delete') return previousRunWorkloadBatch(action, button);
      const apiKinds = {deployments:'deployment', statefulsets:'statefulset', daemonsets:'daemonset', 'jobs.batch':'job', 'cronjobs.batch':'cronjob', replicasets:'replicaset', 'replicasets.apps':'replicaset'};
      const selected = [...(window.workloadBatchSelection || [])].map(id => {
        const [key, namespace, ...parts] = id.split('/');
        const name = parts.join('/');
        const resource = (it(key) || []).find(item => ns(item) === namespace && item.metadata?.name === name);
        return {key, namespace, name, kind:apiKinds[key], resource};
      }).filter(item => item.kind && item.resource);
      if (!selected.length) return toast('请先选择工作负载');
      const allowed = {
        restart:new Set(['deployments','statefulsets','daemonsets']), stop:new Set(['deployments','statefulsets']), start:new Set(['deployments','statefulsets']), scale:new Set(['deployments','statefulsets','replicasets','replicasets.apps']), rerun:new Set(['jobs.batch']), 'run-now':new Set(['cronjobs.batch']), suspend:new Set(['jobs.batch','cronjobs.batch']), resume:new Set(['jobs.batch','cronjobs.batch'])
      }[action];
      let applicable = allowed ? selected.filter(item => allowed.has(item.key)) : [];
      if (action === 'stop') applicable = applicable.filter(item => Number(item.resource.spec?.replicas || 0) > 0);
      if (action === 'start') applicable = applicable.filter(item => Number(item.resource.spec?.replicas || 0) === 0);
      if (action === 'suspend') applicable = applicable.filter(item => {
        if (item.resource.spec?.suspend === true) return false;
        if (item.key !== 'jobs.batch') return true;
        return !(item.resource.status?.conditions || []).some(condition => ['Complete', 'Failed'].includes(condition.type) && condition.status === 'True');
      });
      if (action === 'resume') applicable = applicable.filter(item => item.resource.spec?.suspend === true);
      if (!applicable.length) return toast('当前选择没有可执行此操作的资源');
      const managedReplicaSets = applicable.filter(item => item.kind === 'replicaset' && (item.resource.metadata?.ownerReferences || []).some(owner => owner.kind === 'Deployment'));
      const labels = {restart:'批量滚动重启', stop:'批量停止', start:'批量启动', scale:'批量设置副本', rerun:'批量重新执行 Job', 'run-now':'批量立即运行 CronJob', suspend:'批量暂停', resume:'批量恢复'};
      let replicas = null;
      if (action === 'scale') {
        replicas = await platformNumberDialog({title:labels[action], context:`${applicable.length} 个工作负载`, label:'统一目标副本数', value:2, min:0, max:1000, warning:managedReplicaSets.length ? `其中 ${managedReplicaSets.length} 个 ReplicaSet 由 Deployment 管理，副本数可能被重新覆盖。` : '', warningTitle:'包含受管 ReplicaSet', submitLabel:'应用副本数'});
        if (replicas === null) return false;
      } else {
        const descriptions = {restart:'将依次触发所选控制器的滚动重启。', stop:'平台会记录当前副本数并将副本缩容到 0。', start:'平台会按停止前记录的副本数恢复运行。', rerun:'每个所选 Job 都会复制模板并创建一个新的 Job。', 'run-now':'每个所选 CronJob 都会额外创建一个 Job，原计划不变。', suspend:'将暂停所选任务或定时调度。', resume:'将恢复所选任务或定时调度。'};
        const accepted = await platformConfirmAction({title:labels[action] || '批量操作', context:`${applicable.length} 个工作负载`, heading:'仅作用于当前选择', description:descriptions[action] || '操作会提交到当前集群。', warning:['stop','restart'].includes(action), submitLabel:'确认执行'});
        if (!accepted) return false;
      }
      const original = button?.textContent || '';
      if (button) button.disabled = true;
      const failed = [];
      let completed = 0;
      for (const item of applicable) {
        if (button && document.contains(button)) button.textContent = `执行中 ${completed}/${applicable.length}`;
        try {
          if (action === 'restart') await api('/api/rollout', {method:'POST', body:JSON.stringify({namespace:item.namespace, kind:item.kind, name:item.name, action:'restart'})});
          if (action === 'stop' || action === 'start') await api('/api/workload-state', {method:'POST', body:JSON.stringify({namespace:item.namespace, kind:item.kind, name:item.name, action})});
          if (action === 'scale') await api('/api/scale', {method:'PATCH', body:JSON.stringify({namespace:item.namespace, kind:item.kind, name:item.name, replicas})});
          if (action === 'rerun') await rerunJob(item.namespace, item.name, {confirm:false, reload:false, silent:true, throwOnError:true});
          if (action === 'run-now') await runCronJobNow(item.namespace, item.name, {confirm:false, reload:false, silent:true, throwOnError:true});
          if (action === 'suspend' || action === 'resume') await setBatchWorkloadSuspend(item.key, item.namespace, item.name, action === 'suspend', {reload:false, silent:true, throwOnError:true});
        } catch (cause) {
          failed.push(`${item.namespace}/${item.name}: ${cause.message}`);
        }
        completed += 1;
      }
      window.workloadBatchSelection.clear();
      if (button && document.contains(button)) { button.disabled = false; button.textContent = original; }
      await load(false);
      toast(failed.length ? `批量操作完成：成功 ${applicable.length - failed.length}，失败 ${failed.length}` : `批量操作已完成，共 ${applicable.length} 项`);
      return failed.length === 0;
    };
  }
})();
