(() => {
  const formWorkloadWizard = appWizard2;
  const kindInfo = () => ({deployments:['apps/v1','Deployment'],statefulsets:['apps/v1','StatefulSet'],daemonsets:['apps/v1','DaemonSet'],pods:['v1','Pod']}[workloadKind] || ['apps/v1','Deployment']);
  const sample = () => { const [apiVersion,kind] = kindInfo(), pod = kind === 'Pod'; return `apiVersion: ${apiVersion}\nkind: ${kind}\nmetadata:\n  name: demo-${kind.toLowerCase()}\n  namespace: default\n${pod?'spec:':'spec:\n  replicas: 1\n  selector:\n    matchLabels:\n      app: demo\n  template:\n    metadata:\n      labels:\n        app: demo\n    spec:'}\n${pod?'  containers:':'      containers:'}\n${pod?'    - name: app':'        - name: app'}\n${pod?'      image: nginx:1.27-alpine':'          image: nginx:1.27-alpine'}\n`; };

  function yamlWorkloadWizard() {
    const modal = document.createElement('div'); modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card service-create-card"><div class="manage-head"><div><h2>YAML 创建 Kubernetes 资源</h2><p>支持多个 YAML 文档，使用 --- 分隔，可同时创建关联资源。</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button data-form-mode type="button">表单创建</button><button class="on" type="button">YAML 创建</button></div><div class="yaml-validation-note">不限对象数量和类型；提交前对全部文档执行 Kubernetes Server Dry-Run 与字段校验。</div><textarea id="workloadDirectYaml" class="yaml-editor yaml-mode" placeholder="${e(sample())}"></textarea><div id="workloadDirectError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button id="applyWorkloadYaml" class="action-btn primary-action" type="button">校验并应用全部</button></div></div>`;
    document.body.appendChild(modal); modal.querySelectorAll('.close').forEach(button => button.onclick = () => modal.remove());
    modal.querySelector('[data-form-mode]').onclick = () => { modal.remove(); formWorkloadWizard(); enhanceForm(); };
    modal.querySelector('#applyWorkloadYaml').onclick = async () => { const button=modal.querySelector('#applyWorkloadYaml'),error=modal.querySelector('#workloadDirectError'); button.disabled=true;button.textContent='校验中…';error.classList.add('hidden'); try{const body=modal.querySelector('#workloadDirectYaml').value;if(!body.trim())throw Error('请输入 YAML');await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body});modal.remove();await load(false);toast('YAML 中的资源已全部应用')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false;button.textContent='校验并应用全部'} };
  }

  function enhanceForm() {
    const modal=[...document.querySelectorAll('.manage-modal')].at(-1), card=modal?.querySelector('.manage-card'); if(!card)return;
    const modes=document.createElement('div');modes.className='create-modes';modes.innerHTML='<button class="on" type="button">表单创建</button><button data-workload-yaml type="button">YAML 创建</button>';
    card.querySelector('.manage-head')?.after(modes);modes.querySelector('[data-workload-yaml]').onclick=()=>{modal.remove();yamlWorkloadWizard()};
  }
  appWizard2=function(){formWorkloadWizard();enhanceForm()};
})();
