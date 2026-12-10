/* v83: user-group permission binding UI.
   Overrides openPlatformGroupForm with a version that also edits the group's
   namespace authorisations and RBAC template bindings. Members inherit the
   namespace permissions at auth time; RBAC template rows are saved as group
   configuration and shown on the group card. */
(() => {
  const esc = window.e || (v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])));
  const baseNames = { admin: '平台管理员', editor: '可写', viewer: '只读' };

  window.openPlatformGroupForm = async function (id = '') {
    if (!window.kubemanagerPlatformRoles?.length || !window.kubemanagerPlatformUsers?.length) {
      await window.loadPlatformGroups?.();
    }
    const roles = window.kubemanagerPlatformRoles || [];
    const users = window.kubemanagerPlatformUsers || [];
    // groups live in the original module's closure, so fetch them directly.
    let groups = [];
    try {
      const res = await api('/api/platform-groups');
      groups = res.items || [];
    } catch (_) {}
    const group = groups.find(item => item.id === id);
    const members = new Set(group?.userIds || []);

    let templates = [];
    let catalog = window.kubemanagerClusters?.() || [];
    if (!catalog.length) catalog = await window.kubemanagerRefreshClusters?.() || [];
    try {
      const res = await api('/api/platform-rbac-templates');
      templates = res.items || [];
    } catch (_) {}

    const clusterOptions = catalog.map(c => ({ value: c.id, label: c.name || c.id }));
    if (!clusterOptions.length) clusterOptions.push({ value: 'in-cluster', label: 'in-cluster' });
    const clusterOpts = selected => clusterOptions.map(o =>
      `<option value="${esc(o.value)}" ${o.value === selected ? 'selected' : ''}>${esc(o.label)}</option>`).join('');

    let permRows = (group?.permissions || []).map(p => ({ clusterId: p.clusterId, namespace: p.namespace, access: p.access }));
    let rbacRows = (group?.rbacBindings || []).map(b => ({ templateId: b.templateId, clusterId: b.clusterId, namespace: b.namespace || '' }));
    if (!permRows.length) permRows = [{ clusterId: clusterOptions[0].value, namespace: '', access: 'viewer' }];
    if (!rbacRows.length) rbacRows = [];

    const modal = document.createElement('div');
    modal.className = 'manage-modal group-permission-modal-v83';
    modal.innerHTML = `<div class="manage-card platform-group-form group-form-v83">
      <div class="manage-head"><div><h2>${group ? '编辑用户组' : '新建用户组'}</h2><p>成员继承用户组的绑定角色与授权范围，可同时属于多个组</p></div><button class="close" type="button">×</button></div>
      <div class="group-form-scroll-v83">
        <div class="form-grid">
          <label>名称<input id="groupName" value="${esc(group?.name || '')}"></label>
          <label>绑定角色<select id="groupRole">${roles.map(role => `<option value="${esc(role.id)}" ${role.id === (group?.roleId || 'viewer') ? 'selected' : ''}>${esc(role.name)} · ${esc(baseNames[role.baseRole] || role.baseRole)}</option>`).join('')}</select></label>
          <label class="full">说明<input id="groupDescription" value="${esc(group?.description || '')}"></label>
        </div>
        <section class="section-box gp-section-v83"><div class="container-head"><h4>授权范围 · 集群 / 命名空间</h4><button class="action-btn" type="button" id="gpAddPerm">＋ 添加范围</button></div><div id="gpPermRows" class="gp-rows-v83"></div><small class="gp-hint-v83">成员将继承这些命名空间的访问权限，与个人授权合并后取较高权限</small></section>
        <section class="section-box gp-section-v83"><div class="container-head"><h4>RBAC 角色模板</h4><button class="action-btn" type="button" id="gpAddRbac">＋ 添加模板</button></div><div id="gpRbacRows" class="gp-rows-v83"></div><small class="gp-hint-v83">为组内成员保存模板绑定配置；实际集群角色绑定请在「平台用户 → 授权范围」中确认</small></section>
        <section class="section-box"><h4>组成员（可多选）</h4><div class="group-user-checks">${users.map(user => `<label><input type="checkbox" value="${esc(user.id)}" ${members.has(user.id) ? 'checked' : ''}><span><b>${esc(user.username)}</b><small>${esc(user.displayName || '')}</small></span></label>`).join('') || '<div class="empty-state">没有可选用户</div>'}</div></section>
        <div id="groupFormError" class="form-error hidden"></div>
      </div>
      <div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="savePlatformGroup" type="button">保存用户组</button></div>
    </div>`;
    document.body.append(modal);
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(b => b.onclick = close);
    modal.onclick = ev => { if (ev.target === modal) close(); };

    const permBox = modal.querySelector('#gpPermRows');
    const rbacBox = modal.querySelector('#gpRbacRows');
    const drawPerms = () => {
      permBox.innerHTML = permRows.map((row, i) => `<div class="gp-row-v83" data-i="${i}">
        <select class="gp-cluster" aria-label="集群">${clusterOpts(row.clusterId)}</select>
        <input class="gp-ns" aria-label="命名空间" placeholder="命名空间，* 表示全部" value="${esc(row.namespace || '')}">
        <select class="gp-access" aria-label="权限"><option value="viewer" ${row.access === 'viewer' ? 'selected' : ''}>只读</option><option value="editor" ${row.access === 'editor' ? 'selected' : ''}>可写</option></select>
        <button type="button" class="gp-remove" aria-label="删除范围">−</button></div>`).join('') || '<div class="empty-state">尚未添加授权范围</div>';
      permBox.querySelectorAll('.gp-row-v83').forEach(el => {
        const i = Number(el.dataset.i);
        el.querySelector('.gp-cluster').onchange = ev => permRows[i].clusterId = ev.target.value;
        el.querySelector('.gp-ns').oninput = ev => permRows[i].namespace = ev.target.value.trim();
        el.querySelector('.gp-access').onchange = ev => permRows[i].access = ev.target.value;
        el.querySelector('.gp-remove').onclick = () => { permRows.splice(i, 1); drawPerms(); };
      });
    };
    const drawRbac = () => {
      rbacBox.innerHTML = rbacRows.map((row, i) => `<div class="gp-row-v83 gp-rbac-row-v83" data-i="${i}">
        <select class="gp-template" aria-label="角色模板"><option value="">选择模板</option>${templates.map(t => `<option value="${esc(t.id)}" ${t.id === row.templateId ? 'selected' : ''}>${esc(t.displayName)} · ${esc(t.scope)}</option>`).join('')}</select>
        <select class="gp-cluster" aria-label="集群">${clusterOpts(row.clusterId)}</select>
        <input class="gp-ns" aria-label="命名空间" placeholder="命名空间（ClusterRole 留空）" value="${esc(row.namespace || '')}">
        <button type="button" class="gp-remove" aria-label="删除模板">−</button></div>`).join('') || '<div class="empty-state">尚未添加 RBAC 模板</div>';
      rbacBox.querySelectorAll('.gp-row-v83').forEach(el => {
        const i = Number(el.dataset.i);
        el.querySelector('.gp-template').onchange = ev => rbacRows[i].templateId = ev.target.value;
        el.querySelector('.gp-cluster').onchange = ev => rbacRows[i].clusterId = ev.target.value;
        el.querySelector('.gp-ns').oninput = ev => rbacRows[i].namespace = ev.target.value.trim();
        el.querySelector('.gp-remove').onclick = () => { rbacRows.splice(i, 1); drawRbac(); };
      });
    };
    drawPerms();
    drawRbac();
    modal.querySelector('#gpAddPerm').onclick = () => { permRows.push({ clusterId: clusterOptions[0].value, namespace: '', access: 'viewer' }); drawPerms(); };
    modal.querySelector('#gpAddRbac').onclick = () => { rbacRows.push({ templateId: '', clusterId: clusterOptions[0].value, namespace: '' }); drawRbac(); };

    modal.querySelector('#savePlatformGroup').onclick = async event => {
      const error = modal.querySelector('#groupFormError');
      const name = modal.querySelector('#groupName').value.trim();
      const payload = {
        name,
        description: modal.querySelector('#groupDescription').value.trim(),
        roleId: modal.querySelector('#groupRole').value,
        userIds: [...modal.querySelectorAll('.group-user-checks input:checked')].map(i => i.value),
        permissions: permRows.filter(r => r.clusterId && r.namespace),
        rbacBindings: rbacRows.filter(r => r.templateId && r.clusterId).map(r => ({ templateId: r.templateId, clusterId: r.clusterId, namespace: r.namespace }))
      };
      if (!name) { error.textContent = '请填写用户组名称'; error.classList.remove('hidden'); return; }
      if (payload.permissions.some(r => !r.namespace)) { error.textContent = '授权范围需要填写命名空间（可用 * 表示全部）'; error.classList.remove('hidden'); return; }
      if (payload.rbacBindings.some(r => !r.templateId)) { error.textContent = '请选择 RBAC 角色模板'; error.classList.remove('hidden'); return; }
      event.currentTarget.disabled = true;
      try {
        await api(group ? `/api/platform-groups?id=${encodeURIComponent(group.id)}` : '/api/platform-groups', { method: group ? 'PUT' : 'POST', body: JSON.stringify(payload) });
        close();
        await window.loadPlatformGroups?.();
        await window.loadPlatformUsers?.();
        window.toast && toast(group ? '用户组已更新' : '用户组已创建');
      } catch (cause) {
        error.textContent = cause.message;
        error.classList.remove('hidden');
        event.currentTarget.disabled = false;
      }
    };
  };
})();

/* Decorate the group list cards with the count of inherited permissions. */
(() => {
  let groups = [];
  api('/api/platform-groups').then(res => { groups = res.items || []; safeDecorate(); }).catch(() => {});
  const decorate = () => {
    document.querySelectorAll('.platform-group-card').forEach(card => {
      if (card.dataset.gpDecorated) return;
      const btn = card.querySelector('button[onclick*="openPlatformGroupForm"]');
      const id = btn?.getAttribute('onclick')?.match(/openPlatformGroupForm\('([^']*)'\)/)?.[1];
      if (!id || !groups.length) return;
      const g = groups.find(x => x.id === id);
      if (!g) return;
      const dl = card.querySelector('dl');
      if (!dl) return;
      const nPerm = g.permissions?.length || 0;
      const nRbac = g.rbacBindings?.length || 0;
      if (!nPerm && !nRbac) return;
      card.dataset.gpDecorated = '1';
      const dt = document.createElement('dt');
      dt.textContent = '授权范围';
      const dd = document.createElement('dd');
      dd.textContent = `${nPerm} 项命名空间${nRbac ? ` · ${nRbac} 项 RBAC` : ''}`;
      dl.append(dt, dd);
    });
    // v86: the group list is now a table; keep the inherited-permission
    // count in sync with the dedicated column as well.
    document.querySelectorAll('tr[data-group-id]').forEach(row => {
      if (row.dataset.gpDecorated) return;
      const id = row.dataset.groupId;
      if (!id || !groups.length) return;
      const g = groups.find(x => x.id === id);
      if (!g) return;
      const cell = row.querySelector('.group-perm-cell');
      if (!cell) return;
      const nPerm = g.permissions?.length || 0;
      const nRbac = g.rbacBindings?.length || 0;
      row.dataset.gpDecorated = '1';
      cell.textContent = (!nPerm && !nRbac) ? '—' : `${nPerm} 项命名空间${nRbac ? ` · ${nRbac} 项 RBAC` : ''}`;
    });
  };
  // decorate() appends nodes to the observed subtree; guard re-entrancy so
  // its own mutations cannot retrigger the observer in a tight loop.
  let busy = false;
  const safeDecorate = () => {
    if (busy) return;
    busy = true;
    try { decorate(); } finally { busy = false; }
  };
  new MutationObserver(() => safeDecorate()).observe(document.body, { childList: true, subtree: true });
  safeDecorate();
})();
