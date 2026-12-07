(function(){
  const validViews=new Set(['overview','clusters','namespaces','applications','services','helm','configs','rbac','resources','storage','events','admin']);
  function syncNavigationState(){
    const current=validViews.has(view)?view:'overview';
    document.querySelectorAll('#nav button').forEach(button=>button.classList.remove('active'));
    const primary=document.querySelector(`#nav > button[data-view="${current}"], #nav > .nav-group > button[data-view="${current}"]`);
    if(primary)primary.classList.add('active');
    if(current==='applications'){
      document.querySelector('.app-nav-group')?.classList.add('open');
      document.querySelector(`[data-workload="${workloadKind}"]`)?.classList.add('active');
    }
    if(current==='configs')document.querySelector(`[data-config="${configKind}"]`)?.classList.add('active');
    if(current==='rbac'){
      const rbacKind=localStorage.getItem('kubemanager.rbacKind')||'serviceaccounts';
      document.querySelector('.rbac-nav-group')?.classList.add('open');
      document.querySelector('#rbacNav')?.setAttribute('aria-expanded','true');
      document.querySelector(`[data-rbac="${rbacKind}"]`)?.classList.add('active');
    }
    if(current==='storage')document.querySelector(`[data-storage="${storageKind}"]`)?.classList.add('active');
    if(current==='resources')document.querySelector('[data-resource="crd"]')?.classList.add('active');
    if(current==='admin'){
      const adminTab=localStorage.getItem('kubemanager.adminTab')||'status';
      document.querySelector('.admin-nav-group')?.classList.add('open');
      document.querySelector('#adminNav')?.setAttribute('aria-expanded','true');
      document.querySelector(`[data-admin="${adminTab}"]`)?.classList.add('active');
    }
  }

  const renderModule=module;
  module=function(nextView){
    const safeView=validViews.has(nextView)?nextView:'overview';
    localStorage.setItem('kubemanager.view',safeView);
    renderModule(safeView);
    syncNavigationState();
    document.body.classList.remove('restoring-nonoverview');
  };

  document.querySelectorAll('[data-workload]').forEach(button=>button.addEventListener('click',()=>{
    workloadKind=button.dataset.workload;
    managedPodNames=null;
    localStorage.removeItem('kubemanager.managedPodNames');
    persistWorkloadFilters();
    syncNavigationState();
  }));

  const restoredView=validViews.has(view)?view:'overview';
  view=restoredView;
  syncNavigationState();
})();
