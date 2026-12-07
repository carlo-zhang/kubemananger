(() => {
  function placeProjectLink() {
    const sidebar = document.querySelector('.sidebar');
    const brand = sidebar?.querySelector(':scope > .brand');
    if (!sidebar || !brand) return false;
    sidebar.querySelectorAll('.sidebar-project').forEach(project => project.remove());
    brand.classList.add('sidebar-platform-brand-v71');
    return true;
  }

  window.kubemanagerPlaceBrandNavigation = placeProjectLink;
  placeProjectLink();

  const sidebar = document.querySelector('.sidebar');
  if (sidebar) {
    new MutationObserver(() => placeProjectLink()).observe(sidebar, {childList: true});
  }
  // Branding settings dispatch on document because they can be applied before
  // the delayed project link is inserted. Listen on both targets for backward
  // compatibility with older builds.
  document.addEventListener('kubemanager:brandingchange', placeProjectLink);
  window.addEventListener('kubemanager:brandingchange', placeProjectLink);
})();
