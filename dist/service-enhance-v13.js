(() => {
  const formWizard = serviceWizard;
  const serviceTemplate = `apiVersion: v1
kind: Service
metadata:
  name: demo-service
  namespace: default
spec:
  type: ClusterIP
  selector:
    app: demo-app
  ports:
    - name: http
      protocol: TCP
      port: 80
      targetPort: 80
`;

  function yamlServiceWizard() {
    const modal = document.createElement('div');
    modal.className = 'manage-modal';
    modal.innerHTML = `<div class="manage-card service-create-card"><div class="manage-head"><div><h2>YAML 创建 Kubernetes 资源</h2><p>支持多个 YAML 文档，使用 --- 分隔；不限于 Service。</p></div><button class="close" type="button">×</button></div><div class="create-modes"><button data-back-form type="button">表单创建</button><button class="on" type="button">YAML 创建</button></div><div class="yaml-validation-note">提交前执行 Kubernetes Server Dry-Run 与字段校验，可一次创建多个资源。</div><textarea id="serviceDirectYaml" class="yaml-editor yaml-mode" placeholder="${e(serviceTemplate)}"></textarea><div id="serviceDirectError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button id="applyServiceYaml" class="action-btn primary-action" type="button">校验并应用全部</button></div></div>`;
    document.body.appendChild(modal);
    modal.querySelectorAll('.close').forEach(button => button.onclick = () => modal.remove());
    modal.querySelector('[data-back-form]').onclick = () => { modal.remove(); formWizard(); enhanceForm(); };
    modal.querySelector('#applyServiceYaml').onclick = async () => {
      const button = modal.querySelector('#applyServiceYaml'), error = modal.querySelector('#serviceDirectError');
      button.disabled = true; button.textContent = '校验中…'; error.classList.add('hidden');
      try { const body=modal.querySelector('#serviceDirectYaml').value; if(!body.trim()) throw Error('请输入 YAML'); await api('/api/apply', {method:'POST', headers:{'Content-Type':'text/yaml'}, body}); modal.remove(); await load(false); toast('YAML 中的资源已全部应用'); }
      catch (cause) { error.textContent = cause.message; error.classList.remove('hidden'); button.disabled = false; button.textContent = '校验并应用全部'; }
    };
  }

  function labelCatalog() {
    const resources = ['deployments','statefulsets','daemonsets','pods'].flatMap(key => it(key) || []);
    const labels = resources.flatMap(item => Object.entries(item.spec?.template?.metadata?.labels || item.metadata?.labels || {}));
    const keys = [...new Set(labels.map(([key]) => key))].sort();
    return {keys, valuesByKey:Object.fromEntries(keys.map(key => [key,[...new Set(labels.filter(([candidate]) => candidate === key).map(([,value]) => value))].sort()]))};
  }

  function enhanceForm() {
    const modal = [...document.querySelectorAll('.manage-modal')].at(-1);
    if (!modal?.querySelector('.service-wizard-v12')) return;
    const modes = document.createElement('div');
    modes.className = 'create-modes service-create-modes';
    modes.innerHTML = '<button class="on" type="button">表单创建</button><button data-yaml-mode type="button">YAML 创建</button>';
    modal.querySelector('.manage-head').after(modes);
    modes.querySelector('[data-yaml-mode]').onclick = () => { modal.remove(); yamlServiceWizard(); };
    const catalog = labelCatalog();
    modal.insertAdjacentHTML('beforeend', `<datalist id="serviceLabelKeys">${catalog.keys.map(key => `<option value="${e(key)}"></option>`).join('')}</datalist><datalist id="serviceLabelValues"></datalist>`);
    const refreshSuggestions = () => {
      modal.querySelectorAll('[data-sel$=":key"]').forEach(keyInput => {
        keyInput.setAttribute('list','serviceLabelKeys'); keyInput.setAttribute('placeholder','选择候选或直接输入');
        const index = keyInput.dataset.sel.split(':')[0], valueInput = modal.querySelector(`[data-sel="${index}:value"]`);
        if (!valueInput) return;
        valueInput.setAttribute('list','serviceLabelValues'); valueInput.setAttribute('placeholder','选择候选或直接输入');
        keyInput.onfocus = keyInput.oninput = () => { modal.querySelector('#serviceLabelValues').innerHTML = (catalog.valuesByKey[keyInput.value] || []).map(value => `<option value="${e(value)}"></option>`).join(''); };
      });
    };
    new MutationObserver(refreshSuggestions).observe(modal.querySelector('#serviceV12Body'), {childList:true, subtree:true});
    refreshSuggestions();
  }

  serviceWizard = function() { formWizard(); enhanceForm(); };
})();
