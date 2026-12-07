(() => {
  const sidebar = document.querySelector('.sidebar');
  const toggle = document.getElementById('mobileNavToggle');
  if (!sidebar || !toggle) return;

  const backdrop = document.createElement('div');
  backdrop.className = 'nav-backdrop';
  document.body.appendChild(backdrop);

  const setOpen = open => {
    sidebar.classList.toggle('mobile-open', open);
    backdrop.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? '关闭导航' : '打开导航');
  };

  toggle.addEventListener('click', () => setOpen(!sidebar.classList.contains('mobile-open')));
  backdrop.addEventListener('click', () => setOpen(false));
  sidebar.addEventListener('click', event => {
    const target = event.target.closest('button[data-view]');
    if (window.innerWidth <= 900 && target && !target.parentElement.classList.contains('nav-group')) setOpen(false);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') setOpen(false);
  });
  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) setOpen(false);
  });
})();
