(() => {
  const supportedKinds = new Set(['deployments', 'statefulsets', 'daemonsets', 'jobs.batch', 'cronjobs.batch', 'replicasets', 'pods']);
  const kindNames = {
    deployments: 'Deployment',
    statefulsets: 'StatefulSet',
    daemonsets: 'DaemonSet',
    'jobs.batch': 'Job',
    'cronjobs.batch': 'CronJob',
    replicasets: 'ReplicaSet',
    pods: 'Pod'
  };
  const apiKinds = {
    deployments: 'deployment',
    statefulsets: 'statefulset',
    daemonsets: 'daemonset',
    'jobs.batch': 'job',
    'cronjobs.batch': 'cronjob',
    replicasets: 'replicaset',
    pods: 'pod'
  };

  function currentSelectionIDs() {
    const prefix = `${workloadKind}/`;
    return [...(window.workloadBatchSelection || [])].filter(id => id.startsWith(prefix));
  }

  function selectedItems() {
    return currentSelectionIDs().map(id => {
      const [key, namespace, ...nameParts] = id.split('/');
      const name = nameParts.join('/');
      const resource = it(key).find(item => ns(item) === namespace && item.metadata?.name === name);
      return {key, namespace, name, kind: apiKinds[key], resource};
    }).filter(item => item.kind && item.namespace && item.name && item.resource);
  }

  function actionsFor(key) {
    if (key === 'deployments' || key === 'statefulsets') return [
      ['image', '修改镜像'],
      ['restart', '滚动重启'],
      ['stop', '停止运行'],
      ['start', '启动运行'],
      ['scale', '设置副本数'],
      ['delete', '删除所选', 'danger']
    ];
    if (key === 'daemonsets') return [
      ['image', '修改镜像'],
      ['restart', '滚动重启'],
      ['delete', '删除所选', 'danger']
    ];
    if (key === 'jobs.batch') return [
      ['rerun', '重新执行'],
      ['suspend', '暂停任务'],
      ['resume', '恢复任务'],
      ['delete', '删除所选', 'danger']
    ];
    if (key === 'cronjobs.batch') return [
      ['run-now', '立即运行'],
      ['suspend', '暂停调度'],
      ['resume', '恢复调度'],
      ['delete', '删除所选', 'danger']
    ];
    if (key === 'replicasets') return [
      ['scale', '设置副本数'],
      ['delete', '删除所选', 'danger']
    ];
    if (key === 'pods') return [['delete', '删除所选 Pod', 'danger']];
    return [];
  }

  function closeMenus(except) {
    document.querySelectorAll('.workload-batch-menu.open').forEach(menu => {
      if (menu === except) return;
      menu.classList.remove('open');
      menu.querySelector('.workload-batch-trigger')?.setAttribute('aria-expanded', 'false');
    });
  }

  function installBatchMenu() {
    const bar = document.querySelector('#workloadBatchBar');
    if (!bar || !supportedKinds.has(workloadKind)) return;
    if (bar.dataset.batchMenu === 'ready' && bar.querySelector('.workload-batch-trigger')) return;
    const host = bar.lastElementChild;
    if (!host) return;
    const actions = actionsFor(workloadKind);
    if (!actions.length) return;
    const count = currentSelectionIDs().length;
    host.className = 'workload-batch-actions';
    host.innerHTML = `<div class="workload-batch-menu">
      <button class="action-btn workload-batch-trigger" type="button" title="对已选择的工作负载执行批量操作" aria-label="批量操作，已选择 ${count} 项" aria-haspopup="menu" aria-expanded="false" ${count ? '' : 'disabled'}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="5" height="5" rx="1"/><rect x="3" y="15" width="5" height="5" rx="1"/><path d="M12 6.5h9M12 17.5h9"/></svg>
        <span>批量操作</span><b class="workload-batch-count" aria-hidden="true">${count}</b><i aria-hidden="true">⌄</i>
      </button>
      <div class="workload-batch-popover" role="menu" aria-label="批量管理操作">
        <div class="workload-batch-menu-head"><b>${e(kindNames[workloadKind])}</b><span>仅作用于所选资源</span></div>
        ${actions.map(([action, label, tone]) => `<button type="button" role="menuitem" data-batch-action="${action}" class="${tone || ''}" ${count ? '' : 'disabled'}><span>${e(label)}</span>${action === 'delete' ? '<small>不可撤销</small>' : ''}</button>`).join('')}
      </div>
    </div>`;
    bar.dataset.batchMenu = 'ready';
    const menu = host.querySelector('.workload-batch-menu');
    const trigger = host.querySelector('.workload-batch-trigger');
    trigger.addEventListener('click', event => {
      event.stopPropagation();
      if (trigger.disabled) return;
      const open = !menu.classList.contains('open');
      closeMenus(open ? menu : null);
      if (open) document.querySelectorAll('.workload-column-settings[open]').forEach(settings => { settings.open = false; });
      menu.classList.toggle('open', open);
      trigger.setAttribute('aria-expanded', String(open));
      if (open) {
        placeBatchPopover(menu);
        host.querySelector('[role="menuitem"]:not(:disabled)')?.focus({preventScroll: true});
      }
    });
    host.querySelectorAll('[data-batch-action]').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      menu.classList.remove('open');
      trigger.setAttribute('aria-expanded', 'false');
      const action = button.dataset.batchAction;
      if (action === 'image') window.workloadBatchImage?.();
      else window.runWorkloadBatch?.(action, button);
    }));
  }

  function placeBatchPopover(menu) {
    const trigger = menu?.querySelector('.workload-batch-trigger');
    const popover = menu?.querySelector('.workload-batch-popover');
    if (!trigger || !popover || !menu.classList.contains('open')) return;
    const rect = trigger.getBoundingClientRect();
    const width = popover.offsetWidth || 230;
    const height = popover.offsetHeight || 260;
    const gap = 7;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
    const below = rect.bottom + gap;
    const above = rect.top - height - gap;
    const top = below + height <= window.innerHeight - 8 || above < 8 ? below : above;
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(Math.max(8, top))}px`;
  }

  window.installWorkloadBatchMenuV47 = installBatchMenu;

  const previousSync = window.syncWorkloadBatchBar;
  window.syncWorkloadBatchBar = function() {
    previousSync?.();
    installBatchMenu();
    const count = currentSelectionIDs().length;
    const bar = document.querySelector('#workloadBatchBar');
    if (!bar) return;
    const summary = bar.querySelector(':scope > div:first-child b');
    if (summary) summary.textContent = `已选择 ${count} 项`;
    const trigger = bar.querySelector('.workload-batch-trigger');
    if (trigger) {
      trigger.disabled = count === 0;
      trigger.setAttribute('aria-label', `批量操作，已选择 ${count} 项`);
      const badge = trigger.querySelector('.workload-batch-count');
      if (badge) badge.textContent = String(count);
    }
    bar.querySelectorAll('[data-batch-action]').forEach(button => { button.disabled = count === 0; });
  };

  window.runWorkloadBatch = async function(action, button) {
    const selected = selectedItems();
    if (!selected.length) return toast('请先选择工作负载');
    const allowed = {
      restart: new Set(['deployments', 'statefulsets', 'daemonsets']),
      stop: new Set(['deployments', 'statefulsets']),
      start: new Set(['deployments', 'statefulsets']),
      scale: new Set(['deployments', 'statefulsets', 'replicasets']),
      rerun: new Set(['jobs.batch']),
      'run-now': new Set(['cronjobs.batch']),
      suspend: new Set(['jobs.batch', 'cronjobs.batch']),
      resume: new Set(['jobs.batch', 'cronjobs.batch']),
      delete: supportedKinds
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
    if (!applicable.length) return toast('当前资源类型不支持这个批量操作');

    const managedReplicaSets = applicable.filter(item => item.key === 'replicasets' && (item.resource.metadata?.ownerReferences || []).some(owner => owner.kind === 'Deployment'));

    const prompts = {
      restart: `确认滚动重启所选的 ${applicable.length} 个工作负载？`,
      stop: `确认停止所选的 ${applicable.length} 个工作负载？平台会记录原副本数，之后可批量启动。`,
      start: `确认启动所选的 ${applicable.length} 个工作负载？`,
      rerun: `确认从所选的 ${applicable.length} 个 Job 分别创建一次新的执行？`,
      'run-now': `确认立即运行所选的 ${applicable.length} 个 CronJob？`,
      suspend: `确认暂停所选的 ${applicable.length} 个${applicable[0]?.key === 'cronjobs.batch' ? '定时调度' : '任务'}？`,
      resume: `确认恢复所选的 ${applicable.length} 个${applicable[0]?.key === 'cronjobs.batch' ? '定时调度' : '任务'}？`,
      delete: `确认删除所选的 ${applicable.length} 个工作负载？此操作不可撤销。${managedReplicaSets.length ? `\n其中 ${managedReplicaSets.length} 个 ReplicaSet 由 Deployment 管理，可能被自动重建。` : ''}`
    };
    if (prompts[action] && !confirm(prompts[action])) return;

    let replicas = null;
    if (action === 'scale') {
      if (managedReplicaSets.length && !confirm(`其中 ${managedReplicaSets.length} 个 ReplicaSet 由 Deployment 管理，设置的副本数可能被自动覆盖。仍要继续？`)) return;
      const value = prompt(`将所选的 ${applicable.length} 个工作负载设置为多少副本？`, '2');
      if (value === null) return;
      replicas = Number(value);
      if (!Number.isInteger(replicas) || replicas < 0 || replicas > 1000) return toast('副本数必须是 0 到 1000 的整数');
    }

    const original = button?.textContent || '';
    if (button) button.disabled = true;
    const failed = [];
    let completed = 0;
    for (const item of applicable) {
      if (button) button.textContent = `执行中 ${completed}/${applicable.length}`;
      try {
        if (action === 'restart') await api('/api/rollout', {method: 'POST', body: JSON.stringify({namespace: item.namespace, kind: item.kind, name: item.name, action: 'restart'})});
        if (action === 'stop' || action === 'start') await api('/api/workload-state', {method: 'POST', body: JSON.stringify({namespace: item.namespace, kind: item.kind, name: item.name, action})});
        if (action === 'scale') await api('/api/scale', {method: 'PATCH', body: JSON.stringify({namespace: item.namespace, kind: item.kind, name: item.name, replicas})});
        if (action === 'rerun') {
          if (typeof window.rerunJob !== 'function') throw new Error('Job 重新执行功能尚未就绪');
          await window.rerunJob(item.namespace, item.name, {confirm: false, reload: false, silent: true, throwOnError: true});
        }
        if (action === 'run-now') {
          if (typeof window.runCronJobNow !== 'function') throw new Error('CronJob 立即运行功能尚未就绪');
          await window.runCronJobNow(item.namespace, item.name, {confirm: false, reload: false, silent: true, throwOnError: true});
        }
        if (action === 'suspend' || action === 'resume') {
          if (typeof window.setBatchWorkloadSuspend !== 'function') throw new Error('批处理暂停功能尚未就绪');
          await window.setBatchWorkloadSuspend(item.key, item.namespace, item.name, action === 'suspend', {reload: false, silent: true, throwOnError: true});
        }
        if (action === 'delete') await api(`/api/resource?kind=${encodeURIComponent(item.kind)}&namespace=${encodeURIComponent(item.namespace)}&name=${encodeURIComponent(item.name)}`, {method: 'DELETE'});
      } catch (cause) {
        failed.push(`${item.namespace}/${item.name}: ${cause.message}`);
      }
      completed += 1;
    }

    window.workloadBatchSelection.clear();
    if (button && document.contains(button)) {
      button.disabled = false;
      button.textContent = original;
    }
    await load(false);
    const succeeded = applicable.length - failed.length;
    toast(failed.length ? `完成 ${succeeded} 项，失败 ${failed.length} 项` : `批量操作已完成，共 ${succeeded} 项`);
  };

  const previousRender = window.renderWorkloadTable;
  if (typeof previousRender === 'function') {
    window.renderWorkloadTable = function() {
      previousRender();
      installBatchMenu();
      window.syncWorkloadBatchBar?.();
    };
  }

  document.addEventListener('click', event => {
    if (!event.target.closest('.workload-batch-menu')) closeMenus();
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    closeMenus();
    document.querySelector('.workload-batch-trigger')?.focus({preventScroll: true});
  });
  window.addEventListener('resize', () => document.querySelectorAll('.workload-batch-menu.open').forEach(placeBatchPopover));
  window.addEventListener('scroll', () => document.querySelectorAll('.workload-batch-menu.open').forEach(placeBatchPopover), true);
})();
