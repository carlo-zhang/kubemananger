/* Unified compact commands, page reloads and viewport-safe list behaviour. */
(() => {
  const refreshIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11a8 8 0 1 0-2.34 5.66M20 4v7h-7"/></svg>';
  const clearIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 4 16 16M20 4 4 20"/></svg>';
  let frame = 0;
  let reloading = false;

  function compactIcon(button, label, icon) {
    if (!button || (button.dataset.compactIconV72 === label && button.querySelector(':scope > svg'))) return;
    button.dataset.compactIconV72 = label;
    button.classList.add('compact-icon-action-v72');
    button.title = label;
    button.setAttribute('aria-label', label);
    button.innerHTML = icon;
  }

  function normalizeCommands(root = document) {
    root.querySelectorAll?.('button').forEach(button => {
      const label = (button.textContent || '').replace(/\s+/g, ' ').trim();
      if (/^(?:↻\s*)?(?:刷新|同步)(?:状态|指标|监控|详情)?$/.test(label)) compactIcon(button, label.replace(/^↻\s*/, '') || '刷新', refreshIcon);
      else if (/^清空(?:条件)?$/.test(label)) compactIcon(button, '清空条件', clearIcon);
    });
  }

  function activeAdminPane() {
    return document.querySelector('#moduleView [data-admin-pane]:not(.hidden)')?.dataset.adminPane || '';
  }

  async function reloadCurrent(button) {
    if (reloading) return;
    reloading = true;
    button?.classList.add('is-loading');
    button && (button.disabled = true);
    const paneTargets = {
      users: '#platformUserRefresh', roles: '#platformRoleRefresh', groups: '#platformGroupRefresh',
      'clusters-admin': '#managedClusterRefresh', identity: '#identityProviderRefresh',
      audit: '#auditRefresh', forwards: '#forwardSessionRefresh'
    };
    try {
      const selector = paneTargets[activeAdminPane()];
      const target = selector ? document.querySelector(selector) : null;
      if (target && target !== button) target.click();
      else if (typeof load === 'function') await load(false);
      else if (typeof module === 'function' && typeof view !== 'undefined') module(view);
      if (typeof toast === 'function') toast('当前资源已重新读取');
    } catch (cause) {
      if (typeof toast === 'function') toast(`刷新失败：${cause?.message || cause}`);
    } finally {
      button?.classList.remove('is-loading');
      button && (button.disabled = false);
      reloading = false;
    }
  }

  function addFilterRefresh(root = document) {
    root.querySelectorAll?.('#moduleView .resource-filterbar,#moduleView .module-filterbar:not(.audit-commandbar),#moduleView .compact-filter').forEach(bar => {
      if (bar.querySelector(':scope > .filter-refresh-v72')) return;
      const clear = [...bar.children].find(node => node.matches?.('.clear-filters,[id$="Clear"],[data-audit-filter-clear]'));
      if (!clear) return;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'action-btn compact-icon-action-v72 filter-refresh-v72';
      button.dataset.compactIconV72 = '刷新当前资源';
      button.title = '刷新当前资源';
      button.setAttribute('aria-label', '刷新当前资源');
      button.innerHTML = refreshIcon;
      button.onclick = () => reloadCurrent(button);
      clear.after(button);
    });
  }

  function markEmptyState(root = document) {
    root.querySelectorAll?.('.panel,.section-box').forEach(panel => {
      const tableRows = panel.querySelectorAll(':scope .table-wrap tbody > tr');
      const tableEmpty = tableRows.length === 1 && Boolean(tableRows[0].querySelector('.empty-state'));
      const directEmpty = Boolean(panel.querySelector(':scope > .empty-state:only-child'));
      panel.classList.toggle('content-empty-v72', tableEmpty || directEmpty);
    });
  }

  function polish() {
    frame = 0;
    normalizeCommands();
    addFilterRefresh();
    markEmptyState();
    document.querySelectorAll('label.inline-check>input[type="checkbox"],span.inline-check>input[type="checkbox"],label.switch-label>input[type="checkbox"],label.settings-toggle>input[type="checkbox"],label.settings-policy-toggle>input[type="checkbox"],label.idp-check>input[type="checkbox"],label.log-previous>input[type="checkbox"],label.compact-check>input[type="checkbox"],.log-searchbar #logCase,.log-searchbar #logAuto,.role-module-checks label>input[type="checkbox"],.group-user-checks label>input[type="checkbox"],.gateway-method-grid label>input[type="checkbox"],.workload-column-popover label>input[type="checkbox"],.network-column-settings-v70>div label>input[type="checkbox"],.storage-update-options label>input[type="checkbox"],.helm-option-grid label>input[type="checkbox"],input[type="checkbox"][role="switch"]').forEach(input => {
      if (input.dataset.field === 'privileged') return;
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-checked', String(input.checked));
    });
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(polish);
  }

  document.addEventListener('click', event => {
    if (!event.target.closest?.('.filter-refresh-v72')) return;
    event.preventDefault();
  }, true);
  document.addEventListener('change', event => {
    const input = event.target;
    if (input instanceof HTMLInputElement && input.matches('input[type="checkbox"][role="switch"]')) {
      input.setAttribute('aria-checked', String(input.checked));
    }
  }, true);
  new MutationObserver(schedule).observe(document.body, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:['class','hidden']});
  window.addEventListener('resize', schedule, {passive:true});
  window.kubemanagerReloadCurrentResourceV72 = reloadCurrent;
  schedule();
})();
