/* v81: surface the concrete audit context (resource, namespace, detailed
   operation, source IP) in the main body of the audit detail modal instead of
   hiding it inside the collapsed "技术信息" section. */
(() => {
  const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));

  const readLines = root => {
    const map = {};
    root?.querySelectorAll(':scope > .detail-lines > div, .detail-lines > div').forEach(row => {
      const label = row.querySelector('span')?.textContent?.trim();
      const value = row.querySelector('b')?.textContent?.trim();
      if (label && value) map[label] = value;
    });
    return map;
  };

  const enhance = card => {
    if (!card || card.dataset.auditV81) return;
    const overview = card.querySelector('.audit-detail-overview');
    if (!overview) return;

    const primary = readLines(card.querySelector('.audit-primary-lines') || card);
    const technical = readLines(card.querySelector('.audit-technical-details'));
    const get = (...keys) => {
      for (const key of keys) {
        const hit = primary[key] ?? technical[key];
        if (hit && hit !== '—') return hit;
      }
      return '—';
    };

    const sourceIP = get('来源地址', '源 IP', '源IP');
    const namespace = get('命名空间');
    const cluster = get('目标集群');
    const resourceKind = get('资源类型');
    const resourceName = get('资源名称');
    const httpRequest = get('HTTP 请求');
    const operation = get('内部操作代码');
    const details = get('请求详情');

    const resource = [resourceKind, resourceName].filter(v => v && v !== '—').join(' / ') || '—';
    const rows = [
      ['源 IP', sourceIP],
      ['命名空间', namespace],
      ['目标集群', cluster],
      ['具体资源', resource],
      ['详细操作', operation],
      ['HTTP 请求', httpRequest],
      ['请求详情', details]
    ];

    const section = document.createElement('section');
    section.className = 'audit-context-v81';
    section.innerHTML = `<h4>操作上下文</h4><div class="detail-lines audit-detail-lines">${rows.map(([label, value]) =>
      `<div><span>${escapeHtml(label)}</span><b>${escapeHtml(value)}</b></div>`).join('')}</div>`;
    card.insertBefore(section, overview.nextSibling);
    card.dataset.auditV81 = 'ready';
  };

  const sweep = () => {
    document.querySelectorAll('.audit-detail-card').forEach(enhance);
  };
  const observer = new MutationObserver(() => sweep());
  observer.observe(document.body, { childList: true, subtree: true });
  sweep();
})();
