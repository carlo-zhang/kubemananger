(() => {
  const formConfigWizard = configWizard;
  const sample = () => configKind === 'secrets' ? `apiVersion: v1
kind: Secret
metadata:
  name: app-secret
  namespace: default
type: Opaque
stringData:
  username: admin
  password: change-me
` : `apiVersion: v1
kind: ConfigMap
metadata:
  name: app-config
  namespace: default
data:
  APP_ENV: production
`;

  function configYamlWizard() {
    const modal=document.createElement('div');modal.className='manage-modal';
    modal.innerHTML=`<div class="manage-card config-create-card"><div class="manage-head"><div><h2>YAML 创建配置资源</h2><p>支持多个 YAML 文档，可同时创建 ConfigMap、Secret 或其他 Kubernetes 资源。</p></div><button class="close">×</button></div><div class="create-modes"><button data-form-config>表单创建</button><button class="on">YAML 创建</button></div><textarea id="configDirectYaml" class="yaml-editor yaml-mode" placeholder="${e(sample())}"></textarea><div id="configYamlError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn primary-action" id="applyConfigYaml">校验并应用全部</button></div></div>`;
    document.body.append(modal);modal.querySelectorAll('.close').forEach(x=>x.onclick=()=>modal.remove());modal.querySelector('[data-form-config]').onclick=()=>{modal.remove();configWizard()};modal.querySelector('#applyConfigYaml').onclick=async()=>{const button=modal.querySelector('#applyConfigYaml'),error=modal.querySelector('#configYamlError');button.disabled=true;button.textContent='校验中…';error.classList.add('hidden');try{const body=modal.querySelector('#configDirectYaml').value;if(!body.trim())throw Error('请输入 YAML');await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body});modal.remove();await load(false);toast('YAML 中的资源已全部应用')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false;button.textContent='校验并应用全部'}};
  }

  configWizard=function(){formConfigWizard();const modal=[...document.querySelectorAll('.manage-modal')].at(-1),card=modal?.querySelector('.config-create-card');if(!card)return;const modes=document.createElement('div');modes.className='create-modes';modes.innerHTML='<button class="on">表单创建</button><button data-config-yaml>YAML 创建</button>';card.querySelector('.manage-head').after(modes);modes.querySelector('[data-config-yaml]').onclick=()=>{modal.remove();configYamlWizard()}};
})();
