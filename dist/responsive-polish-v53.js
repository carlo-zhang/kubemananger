/* Responsive and keyboard polish for every dynamically-created platform dialog. */
(() => {
  const enhanced = new WeakMap();

  const visibleModals = () => [...document.querySelectorAll('.manage-modal')]
    .filter(modal => modal.isConnected && getComputedStyle(modal).display !== 'none');

  const topModal = () => visibleModals().at(-1);

  const focusable = root => [...root.querySelectorAll([
    'button:not([disabled])',
    'a[href]',
    'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])',
    'textarea:not([disabled])',
    '[tabindex]:not([tabindex="-1"])'
  ].join(','))].filter(element => {
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden' && element.getClientRects().length;
  });

  const syncScrollLock = () => {
    const sidebarOpen = document.querySelector('.sidebar.mobile-open');
    document.documentElement.classList.toggle('ui-overlay-open', Boolean(topModal() || sidebarOpen));
    document.body.classList.toggle('ui-overlay-open', Boolean(topModal() || sidebarOpen));
  };

  const closeModal = modal => {
    if (!modal || modal.classList.contains('is-busy') || modal.dataset.preventDismiss === 'true') return;
    const close = modal.querySelector('.manage-head .close:not([disabled]), button.close:not([disabled])');
    if (close) close.click();
    else modal.remove();
  };

  const enhanceModal = modal => {
    if (!(modal instanceof HTMLElement) || enhanced.has(modal)) return;
    const card = modal.querySelector(':scope > .manage-card');
    if (!card) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    enhanced.set(modal, {previousFocus});
    modal.dataset.responsivePolish = 'true';
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');

    const title = card.querySelector('.manage-head h1, .manage-head h2, .manage-head h3');
    if (title) {
      if (!title.id) title.id = `platform-dialog-title-${Math.random().toString(36).slice(2, 9)}`;
      card.setAttribute('aria-labelledby', title.id);
    } else {
      card.setAttribute('aria-label', '操作窗口');
    }

    const exempt = card.matches('.workload-launcher,.workload-editor-v43,.node-detail-card,.terminal-xterm-card,.file-manager-v24,.diagnose-card');
    if (!exempt) card.classList.add('v53-scroll-dialog');

    card.querySelectorAll('.manage-head .close').forEach(button => {
      if (!button.getAttribute('aria-label')) button.setAttribute('aria-label', '关闭');
      if (!button.getAttribute('type')) button.setAttribute('type', 'button');
    });

    let backdropPointer = false;
    modal.addEventListener('pointerdown', event => {
      backdropPointer = event.target === modal;
    });
    modal.addEventListener('click', event => {
      if (event.target === modal && backdropPointer) closeModal(modal);
      backdropPointer = false;
    });

    requestAnimationFrame(() => {
      if (topModal() !== modal || modal.contains(document.activeElement)) return;
      if (card.matches('.terminal-xterm-card,.terminal-card')) return;
      const preferred = card.querySelector('[autofocus],#platformConfirmName,input:not([type="hidden"]):not([disabled]),select:not([disabled]),textarea:not([disabled]),button.close:not([disabled])');
      preferred?.focus({preventScroll: true});
    });
    syncScrollLock();
  };

  const enhanceTree = node => {
    if (!(node instanceof HTMLElement)) return;
    if (node.matches('.manage-modal')) enhanceModal(node);
    else enhanceModal(node.closest('.manage-modal'));
    node.querySelectorAll?.('.manage-modal').forEach(enhanceModal);
  };

  document.querySelectorAll('.manage-modal').forEach(enhanceModal);

  const observer = new MutationObserver(records => {
    let removedFocus = null;
    records.forEach(record => {
      record.addedNodes.forEach(enhanceTree);
      record.removedNodes.forEach(node => {
        if (!(node instanceof HTMLElement)) return;
        const removed = node.matches('.manage-modal') ? node : node.querySelector?.('.manage-modal');
        const state = removed && enhanced.get(removed);
        if (state?.previousFocus?.isConnected) removedFocus = state.previousFocus;
      });
    });
    queueMicrotask(() => {
      syncScrollLock();
      if (!topModal() && removedFocus) removedFocus.focus({preventScroll: true});
    });
  });
  observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['class']});

  document.addEventListener('keydown', event => {
    const modal = topModal();
    if (!modal) return;
    const card = modal.querySelector(':scope > .manage-card');
    if (!card) return;

    if (event.key === 'Escape') {
      const terminalOwnsKey = card.matches('.terminal-xterm-card,.terminal-card') &&
        (event.target.closest?.('.xterm,.xterm-shell,[contenteditable="true"]'));
      if (!terminalOwnsKey && !modal.classList.contains('is-busy')) {
        event.preventDefault();
        event.stopPropagation();
        closeModal(modal);
      }
      return;
    }

    if (event.key !== 'Tab') return;
    const items = focusable(card);
    if (!items.length) {
      event.preventDefault();
      card.tabIndex = -1;
      card.focus();
      return;
    }
    const first = items[0];
    const last = items.at(-1);
    if (event.shiftKey && (document.activeElement === first || !card.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, true);

  window.addEventListener('resize', () => {
    document.querySelectorAll('.platform-row-menu[open],.node-manage-menu.open').forEach(menu => {
      if (menu.matches('details')) menu.open = false;
      else menu.classList.remove('open');
    });
  }, {passive: true});
})();
