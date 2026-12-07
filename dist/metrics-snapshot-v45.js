(() => {
  let snapshot = null;
  let loading = null;
  let loadedAt = 0;
  let snapshotCluster = '';
  let loadingCluster = '';

  function parseSnapshot(raw) {
    const nodes = new Map();
    String(raw.nodesOutput || '').trim().split('\n').filter(Boolean).forEach(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length >= 5) nodes.set(parts[0], {cpu:parts[1],cpuPercent:parts[2],memory:parts[3],memoryPercent:parts[4]});
    });
    const pods = new Map();
    String(raw.podsOutput || '').trim().split('\n').filter(Boolean).forEach(line => {
      const parts = line.trim().split(/\s+/);
      if (parts.length < 5) return;
      const key = `${parts[0]}/${parts[1]}`;
      const current = pods.get(key) || {cpuMilli:0,memoryBytes:0,containers:0};
      current.cpuMilli += cpuMilli(parts[3]);
      current.memoryBytes += memoryBytes(parts[4]);
      current.containers++;
      pods.set(key, current);
    });
    return {nodes,pods,generatedAt:raw.generatedAt};
  }

  function cpuMilli(value) {
    const text = String(value || '0');
    if (text.endsWith('n')) return Number.parseFloat(text) / 1000000;
    if (text.endsWith('u')) return Number.parseFloat(text) / 1000;
    if (text.endsWith('m')) return Number.parseFloat(text);
    return Number.parseFloat(text) * 1000 || 0;
  }
  function memoryBytes(value) {
    const text = String(value || '0'), number = Number.parseFloat(text) || 0;
    if (text.endsWith('Ki')) return number * 1024;
    if (text.endsWith('Mi')) return number * 1024 ** 2;
    if (text.endsWith('Gi')) return number * 1024 ** 3;
    if (text.endsWith('Ti')) return number * 1024 ** 4;
    return number;
  }
  function cpuText(value) {
    if (value <= 0) return '0m';
    if (value < 1) return '<1m';
    if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 2)} Core`;
    return `${Math.round(value)}m`;
  }
  function memoryText(value) {
    if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(2)} Gi`;
    if (value >= 1024 ** 2) return `${Math.round(value / 1024 ** 2)} Mi`;
    return `${Math.round(value / 1024)} Ki`;
  }
  function percentNumber(value) {
    return Math.max(0, Math.min(100, Number.parseFloat(String(value || '').replace('%','')) || 0));
  }
  function usageHTML(value, percent, type) {
    const number = percentNumber(percent);
    return `<td class="usage-cell ${type}"><b>${e(value || '—')}</b><small>${percent ? e(percent) : '实时用量'}</small><span class="usage-meter"><i style="width:${number}%"></i></span></td>`;
  }

  async function loadMetricsSnapshot(force = false) {
    if (!force && snapshot && snapshotCluster === currentClusterId && Date.now() - loadedAt < 8000) return snapshot;
    if (loading && loadingCluster === currentClusterId) return loading;
    const requestCluster = currentClusterId;
    if (snapshotCluster !== requestCluster) {
      snapshot = null;
      snapshotCluster = '';
    }
    loadingCluster = requestCluster;
    let request;
    request = api('/api/metrics-snapshot').then(result => {
      if (requestCluster !== currentClusterId) return null;
      snapshot = parseSnapshot(result);
      snapshotCluster = requestCluster;
      loadedAt = Date.now();
      patchCurrentPage();
      return snapshot;
    }).catch(() => null).finally(() => {
      if (loading === request) {
        loading = null;
        loadingCluster = '';
      }
    });
    loading = request;
    return request;
  }

  function addHeaders(table, beforeLabel) {
    const header = [...(table.querySelectorAll('thead th') || [])];
    if (!header.length || header.some(item => item.dataset.metricsColumn)) return;
    const before = header.find(item => item.textContent.trim() === beforeLabel) || header.at(-1);
    const cpu = document.createElement('th'); cpu.textContent = 'CPU'; cpu.dataset.metricsColumn = 'cpu';
    const memory = document.createElement('th'); memory.textContent = '内存'; memory.dataset.metricsColumn = 'memory';
    before.parentElement.insertBefore(cpu, before);
    before.parentElement.insertBefore(memory, before);
  }
  function insertUsage(row, beforeIndex, cpu, memory, cpuPercent = '', memoryPercent = '') {
    if (row.querySelector('[data-metrics-cell]')) return;
    const anchor = row.children[beforeIndex] || row.lastElementChild;
    const holder = document.createElement('tbody');
    holder.innerHTML = `<tr>${usageHTML(cpu,cpuPercent,'cpu')}${usageHTML(memory,memoryPercent,'memory')}</tr>`;
    [...holder.firstElementChild.children].forEach(cell => { cell.dataset.metricsCell = 'true'; row.insertBefore(cell, anchor); });
  }
  function patchNodeTable(table) {
    if (!table || !snapshot || snapshotCluster !== currentClusterId) return;
    addHeaders(table, 'Pods');
    const header = [...table.querySelectorAll('thead th')], beforeIndex = header.findIndex(item => item.textContent.trim() === 'CPU');
    table.querySelectorAll('tbody tr').forEach(row => {
      const resourceName = row.querySelector('.resource-name b')?.textContent.trim();
      const name = resourceName || row.querySelector('.cluster-name')?.textContent.replace('⬡','').trim();
      const usage = snapshot.nodes.get(name);
      insertUsage(row,beforeIndex,usage?.cpu || '—',usage?.memory || '—',usage?.cpuPercent || '',usage?.memoryPercent || '');
    });
  }
  function patchPodTable(table) {
    if (!table || !snapshot || snapshotCluster !== currentClusterId || workloadKind !== 'pods') return;
    addHeaders(table, '操作');
    const header = [...table.querySelectorAll('thead th')], beforeIndex = header.findIndex(item => item.textContent.trim() === 'CPU');
    table.querySelectorAll('tbody tr').forEach(row => {
      const name = row.querySelector('.resource-name b')?.textContent.trim();
      const namespace = row.querySelector('.badge.info')?.textContent.trim();
      const usage = snapshot.pods.get(`${namespace}/${name}`);
      insertUsage(row,beforeIndex,usage ? cpuText(usage.cpuMilli) : '—',usage ? memoryText(usage.memoryBytes) : '—');
    });
  }
  function patchCurrentPage() {
    if (!snapshot || snapshotCluster !== currentClusterId) return;
    patchNodeTable(document.querySelector('#clusterRows')?.closest('table'));
    patchNodeTable(document.querySelector('[data-cluster-panel="nodes"] table'));
    patchPodTable(document.querySelector('#workloadBody')?.closest('table'));
    const legends = document.querySelectorAll('.legend span b'), nodes = snapshot ? [...snapshot.nodes.values()] : [];
    if (nodes.length && legends.length >= 2) {
      legends[0].textContent = `${Math.round(nodes.reduce((sum,row)=>sum+percentNumber(row.cpuPercent),0)/nodes.length)}%`;
      legends[1].textContent = `${Math.round(nodes.reduce((sum,row)=>sum+percentNumber(row.memoryPercent),0)/nodes.length)}%`;
    }
  }

  const previousModule = module;
  module = function(next) {
    previousModule(next);
    if (next === 'clusters' || next === 'applications') {
      patchCurrentPage();
      loadMetricsSnapshot();
    }
  };
  const previousRenderWorkloadTable = renderWorkloadTable;
  renderWorkloadTable = function() {
    previousRenderWorkloadTable();
    patchPodTable(document.querySelector('#workloadBody')?.closest('table'));
    if (workloadKind === 'pods') loadMetricsSnapshot();
  };
  const previousOverview = overview;
  overview = function() {
    previousOverview();
    patchNodeTable(document.querySelector('#clusterRows')?.closest('table'));
    loadMetricsSnapshot();
  };
  window.loadMetricsSnapshot = loadMetricsSnapshot;
  setTimeout(loadMetricsSnapshot, 0);
})();
