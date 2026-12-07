(() => {
  const histories = new Map();
  let resizeTimer = 0;

  function percent(value) {
    return Math.max(0, Math.min(100, Number.parseFloat(String(value || '').replace('%', '')) || 0));
  }

  function historyForCluster() {
    if (!histories.has(currentClusterId)) histories.set(currentClusterId, []);
    return histories.get(currentClusterId);
  }

  function drawTrend() {
    const canvas = document.querySelector('#trend');
    if (!canvas || view !== 'overview') return;
    const points = historyForCluster();
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(rect.width * ratio);
    canvas.height = Math.round(rect.height * ratio);
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, rect.width, rect.height);
    const left = 35, right = 10, top = 10, bottom = 24;
    const width = Math.max(1, rect.width - left - right), height = Math.max(1, rect.height - top - bottom);
    context.font = '10px Inter, system-ui';
    context.textAlign = 'right';
    context.textBaseline = 'middle';
    [0, 25, 50, 75, 100].forEach(value => {
      const y = top + height - value / 100 * height;
      context.strokeStyle = 'rgba(129,151,180,.12)';
      context.lineWidth = 1;
      context.beginPath(); context.moveTo(left, y); context.lineTo(left + width, y); context.stroke();
      context.fillStyle = '#71839b'; context.fillText(`${value}%`, left - 6, y);
    });
    if (!points.length) {
      context.textAlign = 'center'; context.fillStyle = '#71839b';
      context.fillText('等待 metrics-server 采样', left + width / 2, top + height / 2);
      return;
    }
    const series = [
      ['cpu', '#44e1e6'], ['memory', '#9d69ff'], ['pods', '#548cff']
    ];
    series.forEach(([key, color]) => {
      context.strokeStyle = color; context.lineWidth = 2; context.lineJoin = 'round'; context.lineCap = 'round';
      context.beginPath();
      points.forEach((point, index) => {
        const x = left + (points.length === 1 ? width : index / (Math.max(points.length, 30) - 1) * width);
        const y = top + height - percent(point[key]) / 100 * height;
        index ? context.lineTo(x, y) : context.moveTo(x, y);
      });
      context.stroke();
    });
    context.textAlign = 'left'; context.textBaseline = 'bottom'; context.fillStyle = '#71839b';
    context.fillText(points.length > 1 ? `${Math.round((points.at(-1).time - points[0].time) / 60000)} 分钟趋势` : '实时采样', left, rect.height - 2);
  }

  async function sampleTrend() {
    if (!window.kubemanagerCurrentUser || view !== 'overview') return;
    const wrap = document.querySelector('.resource .chart-wrap');
    if (wrap) wrap.classList.remove('hidden');
    try {
      const snapshot = await window.loadMetricsSnapshot?.();
      if (!snapshot || view !== 'overview') return drawTrend();
      const nodes = [...snapshot.nodes.values()];
      const cpu = nodes.length ? nodes.reduce((sum, item) => sum + percent(item.cpuPercent), 0) / nodes.length : 0;
      const memory = nodes.length ? nodes.reduce((sum, item) => sum + percent(item.memoryPercent), 0) / nodes.length : 0;
      const pods = it('pods'), running = pods.filter(item => item.status?.phase === 'Running').length;
      const point = {time: Date.now(), cpu, memory, pods: pods.length ? running / pods.length * 100 : 0};
      const history = historyForCluster();
      if (!history.length || point.time - history.at(-1).time > 5000) history.push(point);
      else history[history.length - 1] = point;
      if (history.length > 30) history.splice(0, history.length - 30);
    } catch (_) {}
    drawTrend();
  }

  function wireOverviewEvents() {
    const list = document.querySelector('#alertList');
    if (!list || list.dataset.detailWired) return;
    list.dataset.detailWired = 'true';
    const openEventCenter = row => {
      if (!row) return;
      const query = row.dataset.eventSearch || row.querySelector('b')?.childNodes?.[0]?.textContent?.trim() || '';
      module('events');
      requestAnimationFrame(() => {
        const search = document.querySelector('#eventSearch');
        if (search && query) { search.value = query; search.dispatchEvent(new Event('input', {bubbles:true})); }
      });
    };
    list.addEventListener('click', event => openEventCenter(event.target.closest('.alert-row')));
    list.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      const row = event.target.closest('.alert-row');
      if (!row) return;
      event.preventDefault();
      openEventCenter(row);
    });
  }

  const previousOverview = overview;
  overview = function() {
    previousOverview();
    const wrap = document.querySelector('.resource .chart-wrap');
    if (wrap) wrap.classList.remove('hidden');
    wireOverviewEvents();
    setTimeout(sampleTrend, 0);
  };
  window.addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawTrend, 100); });
  window.addEventListener('kubemanager:clusterchange', () => setTimeout(sampleTrend, 100));
  setInterval(sampleTrend, 10000);
})();
