(() => {
  const drawer = document.querySelector('#drawer');
  if (!drawer) return;
  let editingID = '';

  drawer.innerHTML = `<div class="drawer-card cluster-register-card"><button class="close" id="closeClusterDrawer" type="button">×</button><div class="drawer-mark">⬡</div><h2 id="clusterDrawerTitle">接入 Kubernetes 集群</h2><p>使用具备管理权限的 KubeConfig 建立服务端连接。凭据保存到管理集群的 Secret，浏览器不保留内容。</p><div class="form-grid"><label>集群 ID<input id="clusterID" placeholder="例如 prod-shanghai"></label><label>显示名称<input id="clusterName" placeholder="输入集群名称"></label><label class="full">环境<select id="clusterEnv"><option>未分组</option><option>生产</option><option>测试</option><option>开发</option><option>本地</option></select></label><label class="full">KubeConfig<textarea id="clusterKubeconfig" class="cluster-kubeconfig" spellcheck="false" placeholder="粘贴完整 KubeConfig；更新名称或环境时可留空"></textarea></label></div><div id="clusterConnectResult" class="cluster-connect-result hidden"></div><div class="form-error hidden" id="clusterConnectError"></div><div class="form-footer"><button class="action-btn" id="clusterTest" type="button">测试连接</button><button class="action-btn primary-action" id="clusterSave" type="button">接入集群</button></div></div>`;

  const field = id => drawer.querySelector(id);
  const setBusy = busy => {
    field('#clusterTest').disabled = busy;
    field('#clusterSave').disabled = busy;
  };
  const values = () => ({id:field('#clusterID').value.trim().toLowerCase(), name:field('#clusterName').value.trim(), environment:field('#clusterEnv').value, kubeconfig:field('#clusterKubeconfig').value.trim()});
  const showError = message => {
    field('#clusterConnectError').textContent = message;
    field('#clusterConnectError').classList.remove('hidden');
    field('#clusterConnectResult').classList.add('hidden');
  };
  const showResult = cluster => {
    field('#clusterConnectError').classList.add('hidden');
    field('#clusterConnectResult').classList.remove('hidden');
    field('#clusterConnectResult').innerHTML = `<b>${cluster.status === 'connected' ? '连接成功' : '连接失败'}</b><span>${e(cluster.context || '—')} · ${cluster.readyNodes || 0}/${cluster.nodes || 0} Ready</span>${cluster.error ? `<small>${e(cluster.error)}</small>` : ''}`;
  };

  function openCreate() {
    editingID = '';
    field('#clusterDrawerTitle').textContent = '接入 Kubernetes 集群';
    field('#clusterID').disabled = false;
    field('#clusterID').value = '';
    field('#clusterName').value = '';
    field('#clusterEnv').value = '未分组';
    field('#clusterKubeconfig').value = '';
    field('#clusterSave').textContent = '接入集群';
    field('#clusterConnectError').classList.add('hidden');
    field('#clusterConnectResult').classList.add('hidden');
    drawer.classList.add('open');
  }

  function openEdit(cluster) {
    editingID = cluster.id;
    field('#clusterDrawerTitle').textContent = `更新集群 · ${cluster.name}`;
    field('#clusterID').value = cluster.id;
    field('#clusterID').disabled = true;
    field('#clusterName').value = cluster.name;
    field('#clusterEnv').value = cluster.environment || '未分组';
    field('#clusterKubeconfig').value = '';
    field('#clusterSave').textContent = '保存更新';
    field('#clusterConnectError').classList.add('hidden');
    field('#clusterConnectResult').classList.add('hidden');
    drawer.classList.add('open');
  }

  document.querySelector('#addCluster').onclick = openCreate;
  field('#closeClusterDrawer').onclick = () => drawer.classList.remove('open');
  field('#clusterTest').onclick = async () => {
    const input = values();
    if (!input.kubeconfig) return showError('测试连接需要粘贴 KubeConfig');
    setBusy(true);
    field('#clusterTest').textContent = '正在连接…';
    try {
      const result = await api('/api/clusters/test', {method:'POST', body:JSON.stringify(input)});
      showResult(result.cluster);
    } catch (cause) {
      showError(cause.message);
    } finally {
      setBusy(false);
      field('#clusterTest').textContent = '测试连接';
    }
  };
  field('#clusterSave').onclick = async () => {
    const input = values();
    if (!input.id || !input.name || (!editingID && !input.kubeconfig)) return showError('请填写集群 ID、名称和 KubeConfig');
    setBusy(true);
    const button = field('#clusterSave'), old = button.textContent;
    button.textContent = '正在保存…';
    try {
      const result = await api('/api/clusters', {method:editingID ? 'PUT' : 'POST', body:JSON.stringify(input)});
      showResult(result.cluster);
      await kubemanagerRefreshClusters();
      setTimeout(() => { drawer.classList.remove('open'); module('clusters'); }, 350);
      toast(editingID ? '集群信息已更新' : '集群已接入');
    } catch (cause) {
      showError(cause.message);
    } finally {
      setBusy(false);
      button.textContent = old;
    }
  };

  window.editManagedCluster = id => {
    const cluster = (window.kubemanagerClusters?.() || []).find(item => item.id === id);
    if (cluster) openEdit(cluster);
  };
  window.deleteManagedCluster = async id => {
    const cluster = (window.kubemanagerClusters?.() || []).find(item => item.id === id);
    if (!cluster || id === 'in-cluster' || !confirm(`确认移除集群 ${cluster.name}？工作负载不会被删除。`)) return;
    try {
      await api(`/api/clusters?id=${encodeURIComponent(id)}`, {method:'DELETE'});
      if (currentClusterId === id) await kubemanagerSelectCluster('in-cluster');
      await kubemanagerRefreshClusters();
      module('clusters');
      toast('集群连接已移除');
    } catch (cause) {
      toast(cause.message);
    }
  };

  function enhanceClusterRows() {
    if (view !== 'clusters') return;
    const catalog = window.kubemanagerClusters?.() || [];
    const rows = document.querySelectorAll('[data-cluster-panel="inventory"] tbody tr');
    rows.forEach((row, index) => {
      const cluster = catalog[index];
      const actions = row.lastElementChild?.querySelector('.row-actions');
      if (!cluster || !actions || actions.dataset.managed === 'true') return;
      actions.dataset.managed = 'true';
      const edit = document.createElement('button');
      edit.textContent = '配置';
      edit.onclick = () => editManagedCluster(cluster.id);
      actions.append(edit);
      if (cluster.id !== 'in-cluster') {
        const remove = document.createElement('button');
        remove.className = 'danger';
        remove.textContent = '移除';
        remove.onclick = () => deleteManagedCluster(cluster.id);
        actions.append(remove);
      }
    });
  }
  const previousModule = module;
  module = function(next) {
    previousModule(next);
    if (next === 'clusters') requestAnimationFrame(enhanceClusterRows);
  };
})();
