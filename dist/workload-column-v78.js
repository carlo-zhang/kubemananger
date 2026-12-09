/* Workload "显示列" popover: keep it closable and readable in light theme. */
(() => {
  const CLOSE_BTN = 'workload-column-close-v78';
  const POPUP = 'workload-column-popover';
  const DETAILS = 'workload-column-settings';

  function decorate() {
    document.querySelectorAll(`.${POPUP}`).forEach(popover => {
      const head = popover.querySelector('.workload-column-popover-head');
      if (!head) return;

      // Turn the decorative panel glyph into a real close button.
      const glyph = head.querySelector(':scope > i');
      let close = head.querySelector(`.${CLOSE_BTN}`);
      if (!close) {
        close = document.createElement('button');
        close.type = 'button';
        close.className = CLOSE_BTN;
        close.setAttribute('aria-label', '关闭显示列面板');
        close.title = '关闭';
        close.innerHTML = '&times;';
        if (glyph) head.insertBefore(close, glyph); else head.append(close);
      }

      const details = popover.closest(`.${DETAILS}`);
      close.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        if (details) details.open = false;
      };
    });
  }

  function closeAll() {
    document.querySelectorAll(`.${DETAILS}[open]`).forEach(details => {
      details.open = false;
    });
  }

  // Click outside the popover closes it.
  document.addEventListener('pointerdown', event => {
    if (event.target.closest?.(`.${DETAILS}`)) return;
    closeAll();
  }, true);

  // Escape closes it.
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') closeAll();
  }, true);

  // Re-decorate after framework re-renders the toolbar.
  let frame = 0;
  function schedule() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      decorate();
    });
  }
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  decorate();

  // Hover to open the node "管理" menu (including inside node detail dialogs).
  // The base script only positions the popover on pointerover and toggles it on
  // click, so hovering alone does nothing. Keep click behavior intact.
  function openNodeMenu(menu) {
    if (!menu || menu.classList.contains('open')) return;
    document.querySelectorAll('.node-manage-menu.open').forEach(other => {
      if (other !== menu) {
        other.classList.remove('open');
        other.querySelector('.node-manage-trigger')?.setAttribute('aria-expanded', 'false');
      }
    });
    menu.classList.add('open');
    menu.querySelector('.node-manage-trigger')?.setAttribute('aria-expanded', 'true');
  }

  function closeNodeMenu(menu) {
    if (!menu) return;
    menu.classList.remove('open');
    menu.querySelector('.node-manage-trigger')?.setAttribute('aria-expanded', 'false');
  }

  // Keep the popover open while moving between the trigger and the popover.
  let hoverMenu = null;
  let leaveTimer = 0;
  document.addEventListener('pointerover', event => {
    const menu = event.target.closest?.('.node-manage-menu');
    if (!menu) return;
    clearTimeout(leaveTimer);
    if (hoverMenu && hoverMenu !== menu) closeNodeMenu(hoverMenu);
    hoverMenu = menu;
    openNodeMenu(menu);
  }, true);

  document.addEventListener('pointerout', event => {
    const menu = event.target.closest?.('.node-manage-menu');
    if (!menu || menu !== hoverMenu) return;
    const next = event.relatedTarget;
    if (next && menu.contains(next)) return;
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      if (hoverMenu === menu && !menu.matches(':hover')) closeNodeMenu(menu);
    }, 140);
  }, true);

  // Function menus inside modal dialogs: shell-layout-v70.js reposition the
  // panel with position:fixed relative to the viewport, but a modal overlay's
  // backdrop-filter creates a stacking context that makes the fixed panel
  // unclickable. Anchor those panels to their <details> instead.
  function anchorModalMenus() {
    document.querySelectorAll('.manage-modal .platform-function-menu > div, .manage-modal .platform-toolbar-menu > div')
      .forEach(panel => {
        panel.style.setProperty('position', 'absolute', 'important');
        panel.style.setProperty('top', 'calc(100% + 6px)', 'important');
        panel.style.setProperty('left', 'auto', 'important');
        panel.style.setProperty('right', '0', 'important');
      });
  }
  const menuObserver = new MutationObserver(() => requestAnimationFrame(anchorModalMenus));
  menuObserver.observe(document.body, { childList: true, subtree: true });
  anchorModalMenus();

  // Login overlay: add a theme toggle in the top-right so the theme can be
  // switched before signing in. Default theme is light (set in index.html).
  function decorateLoginTheme() {
    const overlay = document.querySelector('.platform-login-overlay');
    if (!overlay || overlay.querySelector('.login-theme-toggle-v78')) return;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'login-theme-toggle-v78';
    btn.title = document.body.classList.contains('light-theme') ? '切换到深色主题' : '切换到明亮主题';
    btn.setAttribute('aria-label', btn.title);
    const render = () => {
      const light = document.body.classList.contains('light-theme');
      btn.innerHTML = light ? '◐<span>深色</span>' : '☀<span>明亮</span>';
      btn.title = light ? '切换到深色主题' : '切换到明亮主题';
      btn.setAttribute('aria-label', btn.title);
    };
    btn.onclick = () => {
      const light = document.body.classList.contains('light-theme');
      document.body.classList.toggle('light-theme', !light);
      try { localStorage.setItem('kubemanager.theme', light ? 'dark' : 'light'); } catch (_) {}
      render();
      document.dispatchEvent(new CustomEvent('kubemanager:themechange', { detail: { theme: light ? 'dark' : 'light' } }));
    };
    render();
    overlay.append(btn);
  }
  const loginObserver = new MutationObserver(() => decorateLoginTheme());
  loginObserver.observe(document.body, { childList: true, subtree: true });
  decorateLoginTheme();
})();
