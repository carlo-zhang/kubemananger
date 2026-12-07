(() => {
  const storagePrefix = 'kubemanager.table-columns.';

  function tableKey(table) {
    const headers = [...table.querySelectorAll(':scope > thead > tr:first-child > th')]
      .map(header => header.textContent.trim().replace(/\s+/g, '-')).join('|');
    const bodyID = table.tBodies?.[0]?.id || '';
    return `${storagePrefix}${bodyID || headers || [...document.querySelectorAll('table')].indexOf(table)}`;
  }

  function columnsFor(table, count) {
    let group = table.querySelector(':scope > colgroup[data-resizable-columns]');
    if (!group) {
      group = document.createElement('colgroup');
      group.dataset.resizableColumns = 'true';
      table.prepend(group);
    }
    while (group.children.length < count) group.append(document.createElement('col'));
    while (group.children.length > count) group.lastElementChild.remove();
    return [...group.children];
  }

  function restoreWidths(table, columns) {
    try {
      const saved = JSON.parse(localStorage.getItem(tableKey(table)) || 'null');
      if (!Array.isArray(saved) || saved.length !== columns.length || saved.some(width => !Number.isFinite(width))) return;
      columns.forEach((column, index) => { column.style.width = `${Math.max(64, saved[index])}px`; });
      table.style.width = `${saved.reduce((sum, width) => sum + Math.max(64, width), 0)}px`;
      table.style.minWidth = '100%';
    } catch (_) {}
  }

  function resetWidths(table, columns) {
    columns.forEach(column => { column.style.width = ''; });
    table.style.width = '';
    table.style.minWidth = '';
    try { localStorage.removeItem(tableKey(table)); } catch (_) {}
  }

  function prepareResizableTable(table) {
    if (table.dataset.columnsResizable === 'true') return;
    const headers = [...table.querySelectorAll(':scope > thead > tr:first-child > th')];
    if (headers.length < 2) return;
    table.dataset.columnsResizable = 'true';
    const columns = columnsFor(table, headers.length);
    restoreWidths(table, columns);
    headers.slice(0, -1).forEach((header, index) => {
      const handle = document.createElement('span');
      handle.className = 'column-resize-handle';
      handle.title = '拖动调整列宽，双击恢复自动宽度';
      handle.setAttribute('role', 'separator');
      handle.setAttribute('aria-orientation', 'vertical');
      handle.addEventListener('dblclick', event => {
        event.preventDefault();
        event.stopPropagation();
        resetWidths(table, columns);
      });
      handle.addEventListener('pointerdown', event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const widths = headers.map(item => Math.max(64, Math.round(item.getBoundingClientRect().width)));
        columns.forEach((column, columnIndex) => { column.style.width = `${widths[columnIndex]}px`; });
        const startX = event.clientX;
        const startWidth = widths[index];
        handle.classList.add('is-resizing');
        document.body.classList.add('is-resizing-column');
        const move = moveEvent => {
          widths[index] = Math.max(64, Math.round(startWidth + moveEvent.clientX - startX));
          columns[index].style.width = `${widths[index]}px`;
          table.style.width = `${widths.reduce((sum, width) => sum + width, 0)}px`;
          table.style.minWidth = '100%';
        };
        const finish = () => {
          document.removeEventListener('pointermove', move);
          document.removeEventListener('pointerup', finish);
          document.removeEventListener('pointercancel', finish);
          handle.classList.remove('is-resizing');
          document.body.classList.remove('is-resizing-column');
          try { localStorage.setItem(tableKey(table), JSON.stringify(widths)); } catch (_) {}
        };
        document.addEventListener('pointermove', move);
        document.addEventListener('pointerup', finish);
        document.addEventListener('pointercancel', finish);
      });
      header.append(handle);
    });
  }

  function prepareAllTables(root = document) {
    root.querySelectorAll?.('.table-wrap > table, .resource-table-wrap > table').forEach(prepareResizableTable);
  }

  function exposeClippedText(target) {
    const cell = target.closest?.('.table-wrap td, .resource-table-wrap td');
    if (!cell) return;
    const content = target.closest?.('b, small, code, span') || cell;
    if (!content || content.closest('.row-actions')) return;
    if (content.hasAttribute('data-workload-tooltip-v77')) return;
    const value = content.textContent?.trim();
    if (value && content.scrollWidth > content.clientWidth && !content.hasAttribute('title')) {
      content.title = value;
    }
  }

  document.addEventListener('pointerover', event => exposeClippedText(event.target), {passive:true});
  document.addEventListener('focusin', event => exposeClippedText(event.target));
  new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(node => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.('.table-wrap > table, .resource-table-wrap > table')) prepareResizableTable(node);
      prepareAllTables(node);
    }));
  }).observe(document.body, {childList:true, subtree:true});
  prepareAllTables();
})();
