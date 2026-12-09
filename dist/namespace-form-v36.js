(() => {
  let nsSearch='',nsStatus='all';
  Object.defineProperty(window,'nsSearch',{configurable:true,get:()=>nsSearch,set:value=>{nsSearch=value}});Object.defineProperty(window,'nsStatus',{configurable:true,get:()=>nsStatus,set:value=>{nsStatus=value}});
  cfg.namespaces=['命名空间','资源边界、配额与默认限制','创建命名空间'];
  function namespaceStandalonePage(){const all=it('namespaces'),rows=all.filter(x=>(!nsSearch||x.metadata.name.toLowerCase().includes(nsSearch.toLowerCase()))&&(nsStatus==='all'||x.status?.phase===nsStatus));return cards([['命名空间',all.length],['Active',all.filter(x=>x.status?.phase==='Active').length],['Terminating',all.filter(x=>x.status?.phase==='Terminating').length],['运行 Pods',it('pods').length]])+filterBar([searchInput(nsSearch,"nsSearch=this.value;module('namespaces')"),selectFilter('状态',nsStatus,"nsStatus=this.value;module('namespaces')",[['all','全部状态'],['Active','Active'],['Terminating','Terminating']])])+`<article class="panel"><div class="table-wrap"><table class="resource-table human-table"><thead><tr><th>名称</th><th>状态</th><th>Pods</th><th>工作负载</th><th>Service</th><th>配置</th><th>标签</th><th>操作</th></tr></thead><tbody>${rows.map(x=>{const name=x.metadata.name,pods=it('pods').filter(p=>ns(p)===name).length,workloads=['deployments','statefulsets','daemonsets'].reduce((sum,key)=>sum+it(key).filter(r=>ns(r)===name).length,0),services=it('services').filter(r=>ns(r)===name).length,configs=it('configmaps').filter(r=>ns(r)===name).length+it('secrets').filter(r=>ns(r)===name).length;return `<tr><td class="resource-name clickable-name" onclick="namespaceDetail('${e(name)}')"><b>${e(name)}</b><span>查看资源与配额</span></td><td><span class="badge ${x.status?.phase==='Active'?'':'warning'}">${e(x.status?.phase||'Unknown')}</span></td><td>${pods}</td><td>${workloads}</td><td>${services}</td><td>${configs}</td><td><span class="badge info" title="${e(Object.entries(x.metadata.labels||{}).map(([k,v])=>`${k}=${v}`).join('\n'))}">${Object.keys(x.metadata.labels||{}).length} labels</span></td><td><div class="row-actions"><button onclick="namespaceDetail('${e(name)}')">管理</button><button onclick="yaml('namespace','default','${e(name)}')">YAML</button>${['default','kube-system','kube-public','kube-node-lease','kubemanager-system'].includes(name)?'':`<button class="danger" onclick="deleteNamespace('${e(name)}')">删除</button>`}</div></td></tr>`}).join('')||'<tr><td colspan="8" class="empty-state">没有匹配的命名空间</td></tr>'}</tbody></table></div></article>`}
  window.namespacePolicyWizard=function(namespace,done){const m=document.createElement('div');m.className='manage-modal';m.innerHTML=`<div class="manage-card quota-form-card"><div class="manage-head"><div><h2>资源限制 · ${e(namespace)}</h2><p>创建 ResourceQuota 和容器默认 LimitRange</p></div><button class="close">×</button></div><section class="section-box"><label class="inline-check"><input id="quotaEnabled" type="checkbox" checked> 创建 ResourceQuota</label><div class="form-grid quota-fields"><label>Requests CPU 总额<input id="quotaReqCpu" placeholder="例如 4"></label><label>Requests 内存总额<input id="quotaReqMem" placeholder="例如 8Gi"></label><label>Limits CPU 总额<input id="quotaLimCpu" placeholder="例如 8"></label><label>Limits 内存总额<input id="quotaLimMem" placeholder="例如 16Gi"></label><label>Pod 数量<input id="quotaPods" type="number" placeholder="例如 50"></label><label>PVC 数量<input id="quotaPvcs" type="number" placeholder="例如 20"></label><label>Service 数量<input id="quotaServices" type="number" placeholder="例如 20"></label><label>ConfigMap / Secret 数量<input id="quotaConfigs" type="number" placeholder="例如 100"></label></div></section><section class="section-box"><label class="inline-check"><input id="limitEnabled" type="checkbox" checked> 创建 LimitRange</label><div class="form-grid limit-fields"><label>默认 CPU Request<input id="limitReqCpu" placeholder="例如 100m"></label><label>默认内存 Request<input id="limitReqMem" placeholder="例如 128Mi"></label><label>默认 CPU Limit<input id="limitCpu" placeholder="例如 500m"></label><label>默认内存 Limit<input id="limitMem" placeholder="例如 512Mi"></label><label>容器最大 CPU<input id="limitMaxCpu" placeholder="例如 4"></label><label>容器最大内存<input id="limitMaxMem" placeholder="例如 8Gi"></label></div></section><div id="quotaError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn" id="quotaYaml">高级 YAML</button><button class="action-btn primary-action" id="quotaSave">校验并创建</button></div></div>`;document.body.append(m);m.querySelectorAll('.close').forEach(x=>x.onclick=()=>m.remove());const q=id=>m.querySelector(id).value.trim(),build=()=>{const docs=[];if(m.querySelector('#quotaEnabled').checked)docs.push(JSON.stringify({apiVersion:'v1',kind:'ResourceQuota',metadata:{name:'default-quota',namespace},spec:{hard:{'requests.cpu':q('#quotaReqCpu'),'requests.memory':q('#quotaReqMem'),'limits.cpu':q('#quotaLimCpu'),'limits.memory':q('#quotaLimMem'),pods:q('#quotaPods'),persistentvolumeclaims:q('#quotaPvcs'),services:q('#quotaServices'),configmaps:q('#quotaConfigs'),secrets:q('#quotaConfigs')}}}));if(m.querySelector('#limitEnabled').checked)docs.push(JSON.stringify({apiVersion:'v1',kind:'LimitRange',metadata:{name:'default-limits',namespace},spec:{limits:[{type:'Container',defaultRequest:{cpu:q('#limitReqCpu'),memory:q('#limitReqMem')},default:{cpu:q('#limitCpu'),memory:q('#limitMem')},max:{cpu:q('#limitMaxCpu'),memory:q('#limitMaxMem')}}]}}));return docs.join('\n---\n')};m.querySelector('#quotaYaml').onclick=()=>modal(`资源限制 YAML · ${namespace}`,`<textarea id="quotaRaw" class="yaml-editor">${e(build())}</textarea>`,async form=>{await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:form.querySelector('#quotaRaw').value});await done()},'校验并应用');m.querySelector('#quotaSave').onclick=async()=>{const button=m.querySelector('#quotaSave'),error=m.querySelector('#quotaError');if(!m.querySelector('#quotaEnabled').checked&&!m.querySelector('#limitEnabled').checked){error.textContent='至少选择一种资源限制';error.classList.remove('hidden');return}button.disabled=true;button.textContent='校验中…';try{await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:build()});m.remove();await done();toast('资源限制已创建')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false;button.textContent='校验并创建'}}};
  const moduleV36=module;module=function(next){if(next!=='namespaces')return moduleV36(next);view='namespaces';localStorage.setItem('kubemanager.view','namespaces');document.querySelector('#overviewView').classList.add('hidden');document.querySelector('#moduleView').classList.remove('hidden');document.querySelector('#moduleView').innerHTML=moduleShell('namespaces',namespaceStandalonePage());const create=document.querySelector('#createBtn');if(create)create.onclick=namespaceCreate;document.querySelectorAll('#nav button').forEach(x=>x.classList.toggle('active',x.dataset.view==='namespaces'))};
  document.querySelector('#serviceNav')?.addEventListener('click',()=>document.querySelector('.service-nav-group')?.classList.toggle('open'));document.querySelectorAll('[data-network]').forEach(button=>button.addEventListener('click',event=>{event.stopPropagation();document.querySelector('.service-nav-group')?.classList.add('open');setNetworkKind(button.dataset.network);document.querySelectorAll('[data-network]').forEach(x=>x.classList.toggle('active',x===button))}));
  const moduleNavigationV36=module;module=function(next){moduleNavigationV36(next);if(next==='services'){document.querySelector('.service-nav-group')?.classList.add('open');document.querySelectorAll('[data-network]').forEach(x=>x.classList.toggle('active',x.dataset.network===(document.querySelector('#createBtn')?.textContent.includes('HTTPRoute')?'httproute':document.querySelector('#createBtn')?.textContent.includes('Gateway')?'gateway':document.querySelector('#createBtn')?.textContent.includes('Ingress')?'ingress':'service')))}};
  workloadActions=function(key,resource){const namespace=e(ns(resource)),name=e(resource.metadata.name);return `<div class="row-actions workload-ops"><button class="primary-row-action" onclick="workloadManage('${key}','${namespace}','${name}')">管理</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','logs')">日志</button><button onclick="workloadPodOp('${key}','${namespace}','${name}','terminal')">终端</button></div>`};
  const headActions=document.querySelector('.head-actions');if(headActions&&!document.querySelector('#themeToggle')){const button=document.createElement('button');button.id='themeToggle';button.className='theme-toggle';button.type='button';headActions.prepend(button);const apply=theme=>{document.body.classList.toggle('light-theme',theme==='light');localStorage.setItem('kubemanager.theme',theme);button.innerHTML=theme==='light'?'◐<em>深色</em>':'☀<em>明亮</em>';button.title=theme==='light'?'切换到深色主题':'切换到明亮主题'};apply(document.body.classList.contains('light-theme')?'light':(localStorage.getItem('kubemanager.theme')||'light'));button.onclick=()=>apply(document.body.classList.contains('light-theme')?'dark':'light')}
})();

// Namespace creation and policy editing share the same policy form. Creation
// starts empty; examples belong in placeholders and never become API values.
(() => {
  const escapeText = value => e(String(value ?? ''));
  const field = (key, label, placeholder = '') => `<label>${label}<input data-policy-field="${key}" placeholder="${escapeText(placeholder)}" autocomplete="off"></label>`;
  const policySections = () => `
    <section class="namespace-policy-card" data-policy-card="quota">
      <label class="km-switch-row"><span><b>ResourceQuota</b><small>限制命名空间内的资源总量</small></span><input type="checkbox" role="switch" data-policy-toggle="quota"></label>
      <div class="namespace-policy-fields hidden" data-policy-fields="quota">
        ${field('quotaName', '策略名称', '例如 team-quota')}
        <div class="namespace-policy-grid">
          ${field('requests.cpu', '请求 CPU 总额', '例如 4')}${field('requests.memory', '请求内存总额', '例如 8Gi')}
          ${field('limits.cpu', '限制 CPU 总额', '例如 8')}${field('limits.memory', '限制内存总额', '例如 16Gi')}
          ${field('requests.storage', '存储请求总额', '例如 100Gi')}${field('pods', 'Pod 数量', '例如 50')}
          ${field('persistentvolumeclaims', 'PVC 数量', '例如 20')}${field('services', 'Service 数量', '例如 20')}
          ${field('configmaps', 'ConfigMap 数量', '例如 100')}${field('secrets', 'Secret 数量', '例如 100')}
        </div>
      </div>
    </section>
    <section class="namespace-policy-card" data-policy-card="limit">
      <label class="km-switch-row"><span><b>LimitRange</b><small>配置容器、Pod 或 PVC 的默认值及范围</small></span><input type="checkbox" role="switch" data-policy-toggle="limit"></label>
      <div class="namespace-policy-fields hidden" data-policy-fields="limit">
        <div class="namespace-policy-grid">
          ${field('limitName', '策略名称', '例如 team-limits')}
          <label>资源类型<select data-policy-field="limitType"><option value="Container">容器</option><option value="Pod">Pod</option><option value="PersistentVolumeClaim">PVC</option></select></label>
        </div>
        <div class="namespace-policy-grid" data-limit-compute>
          ${field('defaultRequest.cpu', '默认请求 CPU', '例如 100m')}${field('defaultRequest.memory', '默认请求内存', '例如 128Mi')}
          ${field('default.cpu', '默认限制 CPU', '例如 500m')}${field('default.memory', '默认限制内存', '例如 512Mi')}
          ${field('min.cpu', '最小 CPU', '例如 50m')}${field('min.memory', '最小内存', '例如 64Mi')}
          ${field('max.cpu', '最大 CPU', '例如 4')}${field('max.memory', '最大内存', '例如 8Gi')}
        </div>
        <div class="namespace-policy-grid hidden" data-limit-storage>
          ${field('min.storage', '最小存储', '例如 1Gi')}${field('max.storage', '最大存储', '例如 100Gi')}
        </div>
      </div>
    </section>
    <section class="namespace-policy-card" data-policy-card="network">
      <label class="km-switch-row"><span><b>NetworkPolicy</b><small>控制命名空间内 Pod 的入站和出站流量</small></span><input type="checkbox" role="switch" data-policy-toggle="network"></label>
      <div class="namespace-policy-fields hidden" data-policy-fields="network">
        <div class="namespace-policy-grid">
          ${field('networkName', '策略名称', '例如 team-network')}
          <label>流量规则<select data-policy-field="networkMode"><option value="deny-ingress">拒绝所有入站</option><option value="deny-all">拒绝所有入站和出站</option><option value="allow-namespace">仅允许同命名空间入站</option></select></label>
        </div>
      </div>
    </section>`;
  function wirePolicies(root) {
    const get = (key, section) => root.querySelector(`[data-policy-card="${section}"] [data-policy-field="${key}"]`)?.value.trim() || '';
    root.querySelectorAll('[data-policy-toggle]').forEach(toggle => {
      toggle.addEventListener('change', () => root.querySelector(`[data-policy-fields="${toggle.dataset.policyToggle}"]`).classList.toggle('hidden', !toggle.checked));
    });
    const limitType = root.querySelector('[data-policy-field="limitType"]');
    limitType.addEventListener('change', () => {
      const storage = limitType.value === 'PersistentVolumeClaim';
      root.querySelector('[data-limit-compute]').classList.toggle('hidden', storage);
      root.querySelector('[data-limit-storage]').classList.toggle('hidden', !storage);
      root.querySelectorAll('[data-policy-card="limit"] [data-limit-compute] label').forEach(label => {
        if (label.querySelector('[data-policy-field^="default"]')) label.classList.toggle('hidden', limitType.value !== 'Container');
      });
    });
    const enabled = section => root.querySelector(`[data-policy-toggle="${section}"]`).checked;
    return namespace => {
      const result = [];
      if (enabled('quota')) {
        const name = get('quotaName', 'quota');
        const hard = {};
        for (const key of ['requests.cpu', 'requests.memory', 'limits.cpu', 'limits.memory', 'requests.storage', 'pods', 'persistentvolumeclaims', 'services', 'configmaps', 'secrets']) {
          const value = get(key, 'quota');
          if (value) hard[key] = value;
        }
        if (!name || !Object.keys(hard).length) throw new Error('ResourceQuota 需要名称和至少一项资源上限');
        result.push({apiVersion: 'v1', kind: 'ResourceQuota', metadata: {name, namespace}, spec: {hard}});
      }
      if (enabled('limit')) {
        const name = get('limitName', 'limit');
        const type = limitType.value;
        const limit = {type};
        for (const group of type === 'PersistentVolumeClaim' ? ['min', 'max'] : type === 'Container' ? ['defaultRequest', 'default', 'min', 'max'] : ['min', 'max']) {
          const values = {};
          for (const resource of type === 'PersistentVolumeClaim' ? ['storage'] : ['cpu', 'memory']) {
            const value = get(`${group}.${resource}`, 'limit');
            if (value) values[resource] = value;
          }
          if (Object.keys(values).length) limit[group] = values;
        }
        if (!name || Object.keys(limit).length === 1) throw new Error('LimitRange 需要名称和至少一项限制');
        result.push({apiVersion: 'v1', kind: 'LimitRange', metadata: {name, namespace}, spec: {limits: [limit]}});
      }
      if (enabled('network')) {
        const name = get('networkName', 'network');
        if (!name) throw new Error('NetworkPolicy 需要名称');
        const mode = get('networkMode', 'network');
        const spec = {podSelector: {}, policyTypes: mode === 'deny-all' ? ['Ingress', 'Egress'] : ['Ingress']};
        if (mode === 'allow-namespace') spec.ingress = [{from: [{podSelector: {}}]}];
        else spec.ingress = [];
        if (mode === 'deny-all') spec.egress = [];
        result.push({apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: {name, namespace}, spec});
      }
      return result;
    };
  }
  async function applyObjects(objects) {
    if (!objects.length) return;
    await api('/api/apply', {method: 'POST', headers: {'Content-Type': 'text/yaml'}, body: objects.map(object => JSON.stringify(object)).join('\n---\n')});
  }
  function showError(root, cause) {
    const error = root.querySelector('.namespace-form-error');
    error.textContent = cause.message || String(cause);
    error.classList.remove('hidden');
  }
  window.namespaceCreate = function() {
    const modal = document.createElement('div');
    modal.className = 'manage-modal namespace-create-modal';
    modal.innerHTML = `<div class="manage-card namespace-create-card"><div class="manage-head"><div><h2>创建命名空间</h2></div><button class="close" type="button">×</button></div>
      <div class="namespace-form-scroll">
        <label class="namespace-name-field">名称<input id="namespaceName" autocomplete="off" placeholder="输入命名空间名称" maxlength="63"></label>
        <div class="namespace-meta-grid">
          <section class="section-box config-meta-section"><div class="container-head"><h4>标签</h4><button class="action-btn config-meta-add" type="button">＋ 添加</button></div><div id="namespaceLabels" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section>
          <section class="section-box config-meta-section"><div class="container-head"><h4>注解</h4><button class="action-btn config-meta-add" type="button">＋ 添加</button></div><div id="namespaceAnnotations" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section>
        </div>
        <h3 class="namespace-policy-heading">创建时配置策略 <small>按需开启</small></h3>
        <div class="namespace-policy-list">${policySections()}</div>
        <div class="form-error namespace-form-error hidden"></div>
      </div>
      <div class="form-footer namespace-form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action namespace-save" type="button">校验并创建</button></div></div>`;
    document.body.append(modal);
    const labels = configMetadataEditor(modal.querySelector('#namespaceLabels'), {}, '标签');
    const annotations = configMetadataEditor(modal.querySelector('#namespaceAnnotations'), {}, '注解');
    const policies = wirePolicies(modal);
    const close = () => modal.remove();
    modal.querySelectorAll('.close').forEach(button => button.onclick = close);
    let namespaceCreated = false;
    let createdName = '';
    modal.querySelector('.namespace-save').onclick = async event => {
      const name = modal.querySelector('#namespaceName').value.trim();
      const button = event.currentTarget;
      try {
        if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/.test(name) || name.length > 63) throw new Error('名称需为 1–63 位小写字母、数字或连字符');
        if (namespaceCreated && name !== createdName) throw new Error('已创建的命名空间名称不能更改');
        const metadata = {name};
        const labelValues = labels.read();
        const annotationValues = annotations.read();
        if (Object.keys(labelValues).length) metadata.labels = labelValues;
        if (Object.keys(annotationValues).length) metadata.annotations = annotationValues;
        const policyObjects = policies(name);
        button.disabled = true;
        modal.querySelector('.namespace-form-error').classList.add('hidden');
        await applyObjects([{apiVersion: 'v1', kind: 'Namespace', metadata}]);
        namespaceCreated = true;
        createdName = name;
        modal.querySelector('#namespaceName').readOnly = true;
        if (policyObjects.length) await applyObjects(policyObjects);
        close();
        await load(false);
        toast('命名空间已创建');
      } catch (cause) {
        showError(modal, namespaceCreated ? new Error(`命名空间已创建；策略创建失败：${cause.message}`) : cause);
        if (namespaceCreated) await load(false);
      } finally {
        button.disabled = false;
      }
    };
    modal.querySelector('#namespaceName').focus();
  };
  window.namespacePolicyWizard = function(namespace, done = async () => {}) {
    const modal = document.createElement('div');
    modal.className = 'manage-modal namespace-create-modal';
    modal.innerHTML = `<div class="manage-card namespace-create-card"><div class="manage-head"><div><h2>创建命名空间策略</h2><p>${escapeText(namespace)}</p></div><button class="close" type="button">×</button></div><div class="namespace-form-scroll"><div class="namespace-policy-list">${policySections()}</div><div class="form-error namespace-form-error hidden"></div></div><div class="form-footer namespace-form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action namespace-save" type="button">校验并创建</button></div></div>`;
    document.body.append(modal);
    const policies = wirePolicies(modal);
    modal.querySelectorAll('.close').forEach(button => button.onclick = () => modal.remove());
    modal.querySelector('.namespace-save').onclick = async event => {
      const button = event.currentTarget;
      try {
        const objects = policies(namespace);
        if (!objects.length) throw new Error('请先开启一种策略');
        button.disabled = true;
        modal.querySelector('.namespace-form-error').classList.add('hidden');
        await applyObjects(objects);
        modal.remove();
        await done();
        toast('命名空间策略已创建');
      } catch (cause) { showError(modal, cause); }
      finally { button.disabled = false; }
    };
  };
})();
