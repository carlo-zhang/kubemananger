(() => {
  const toText=value=>{try{const bytes=Uint8Array.from(atob(value||''),c=>c.charCodeAt(0));return new TextDecoder().decode(bytes)}catch{return ''}};
  const toBase64=value=>{const bytes=new TextEncoder().encode(value),parts=[];for(let i=0;i<bytes.length;i+=8192)parts.push(String.fromCharCode(...bytes.subarray(i,i+8192)));return btoa(parts.join(''))};
  const objectLines=value=>Object.entries(value||{}).map(([k,v])=>`${k}=${v}`).join('\n');
  const linesObject=value=>Object.fromEntries(value.split('\n').map(x=>x.trim()).filter(Boolean).map(line=>{const at=line.indexOf('=');return at>0?[line.slice(0,at).trim(),line.slice(at+1)]:null}).filter(Boolean));
  window.kubemanagerFetchConfigResource=async function(kind,namespace,name){
    const apiKind=kind==='secrets'?'secret':kind==='configmaps'?'configmap':'';if(!apiKind)throw new Error('配置资源类型无效');
    const requestedCluster=currentClusterId,resource=await api(`/api/resource?kind=${apiKind}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`);
    if(requestedCluster!==currentClusterId)throw new Error('集群已切换，请重新打开资源');
    if(resource?.metadata?.name!==name||ns(resource)!==namespace)throw new Error('配置资源响应不匹配');
    return resource;
  };
  window.configFormEdit=async function(kind,namespace,name){
    const inventory=it(kind).find(x=>ns(x)===namespace&&x.metadata.name===name);if(!inventory)return toast('配置资源已不存在');
    let source;try{source=await kubemanagerFetchConfigResource(kind,namespace,name)}catch(cause){toast(`读取配置失败：${cause.message}`);return}
    const secret=kind==='secrets';let rows=Object.entries(source.data||{}).map(([key,value])=>({key,value:secret?toText(value):value}));if(!rows.length)rows=[{key:'',value:''}];const m=document.createElement('div');m.className='manage-modal';m.innerHTML=`<div class="manage-card config-manage-card"><div class="manage-head"><div><h2>编辑 ${secret?'Secret':'ConfigMap'} · ${e(name)}</h2><p>${e(namespace)} · 表单更新数据、元数据与不可变设置</p></div><button class="close">×</button></div><div class="form-grid"><label>名称<input value="${e(name)}" disabled></label><label>命名空间<input value="${e(namespace)}" disabled></label>${secret?`<label class="full">Secret 类型<select id="editSecretType">${['Opaque','kubernetes.io/tls','kubernetes.io/dockerconfigjson','kubernetes.io/basic-auth','kubernetes.io/ssh-auth','bootstrap.kubernetes.io/token'].map(x=>`<option ${source.type===x?'selected':''}>${x}</option>`).join('')}</select></label>`:''}<label class="inline-check"><input id="editImmutable" type="checkbox" ${source.immutable?'checked disabled':''}> 不可变（设置后不能恢复）</label></div><section class="section-box"><div class="container-head"><div><h4>数据项</h4><small>${secret?'值默认隐藏，可按需显示':''}</small></div><div>${secret?'<button class="action-btn" id="toggleSecretValues">显示值</button>':''}<button class="action-btn" id="addConfigData">＋ 添加</button></div></div><div id="editConfigRows" class="config-edit-rows"></div></section><section class="section-box config-meta-section"><div class="container-head"><h4>标签</h4><button class="action-btn config-meta-add" type="button">＋ 添加标签</button></div><div id="editConfigLabels" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section><section class="section-box config-meta-section"><div class="container-head"><h4>注解</h4><button class="action-btn config-meta-add" type="button">＋ 添加注解</button></div><div id="editConfigAnnotations" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section><div id="editConfigError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn" id="editConfigYaml">高级 YAML</button><button class="action-btn primary-action" id="saveConfigEdit">校验并更新</button></div></div>`;document.body.append(m);
    const labelEditor=configMetadataEditor(m.querySelector('#editConfigLabels'),source.metadata?.labels,'标签');
    const annotationEditor=configMetadataEditor(m.querySelector('#editConfigAnnotations'),source.metadata?.annotations,'注解');
    let revealed=!secret;const saveRows=()=>m.querySelectorAll('[data-config-edit]').forEach(input=>{const [i,key]=input.dataset.configEdit.split(':');rows[+i][key]=input.value});const draw=()=>{m.querySelector('#editConfigRows').innerHTML=rows.map((row,i)=>`<div class="config-edit-row"><input data-config-edit="${i}:key" value="${e(row.key)}" placeholder="键"><div class="config-value-field"><textarea class="${secret&&!revealed?'secret-value-masked':''}" data-config-edit="${i}:value" placeholder="值">${e(row.value)}</textarea>${secret?`<button type="button" class="config-secret-toggle${revealed?' is-revealed':''}" title="${revealed?'隐藏值':'显示值'}" aria-label="显示或隐藏值">${'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12Z"/><circle cx="12" cy="12" r="3"/></svg>'}</button><button type="button" class="config-secret-copy" title="复制值" aria-label="复制值">${'<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>'}</button>`:''}</div><button data-remove-config="${i}" type="button">−</button></div>`).join('');m.querySelectorAll('[data-remove-config]').forEach(button=>button.onclick=()=>{saveRows();rows.splice(+button.dataset.removeConfig,1);if(!rows.length)rows.push({key:'',value:''});draw()});m.querySelectorAll('.config-secret-toggle').forEach(button=>button.onclick=()=>{const ta=button.closest('.config-value-field').querySelector('textarea'),masked=ta.classList.toggle('secret-value-masked');button.title=masked?'显示值':'隐藏值';button.classList.toggle('is-revealed',!masked)});m.querySelectorAll('.config-secret-copy').forEach(button=>button.onclick=async()=>{const ta=button.closest('.config-value-field').querySelector('textarea');try{await navigator.clipboard.writeText(ta.value);toast('值已复制')}catch(_){toast('浏览器未允许写入剪贴板')}})};draw();m.querySelectorAll('.close').forEach(x=>x.onclick=()=>m.remove());m.querySelector('#addConfigData').onclick=()=>{saveRows();rows.push({key:'',value:''});draw()};m.querySelector('#toggleSecretValues')?.addEventListener('click',event=>{saveRows();revealed=!revealed;event.target.textContent=revealed?'隐藏值':'显示值';draw()});m.querySelector('#editConfigYaml').onclick=()=>yaml(secret?'secret':'configmap',namespace,name);
    m.querySelector('#saveConfigEdit').onclick=async()=>{saveRows();const error=m.querySelector('#editConfigError'),button=m.querySelector('#saveConfigEdit'),clean=rows.filter(x=>x.key.trim());if(new Set(clean.map(x=>x.key)).size!==clean.length){error.textContent='数据项的键不能重复';error.classList.remove('hidden');return}const updated=structuredClone(source);delete updated.status;['managedFields','resourceVersion','uid','generation','creationTimestamp'].forEach(x=>delete updated.metadata[x]);try{updated.metadata.labels=labelEditor.read();updated.metadata.annotations=annotationEditor.read()}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');return}if(!Object.keys(updated.metadata.labels).length)delete updated.metadata.labels;if(!Object.keys(updated.metadata.annotations).length)delete updated.metadata.annotations;if(m.querySelector('#editImmutable').checked)updated.immutable=true;if(secret){updated.type=m.querySelector('#editSecretType').value;updated.data=Object.fromEntries(clean.map(x=>[x.key,toBase64(x.value)]))}else updated.data=Object.fromEntries(clean.map(x=>[x.key,x.value]));button.disabled=true;button.textContent='校验中…';error.classList.add('hidden');try{await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:JSON.stringify(updated)});m.remove();await load(false);toast(`${secret?'Secret':'ConfigMap'} 已更新`)}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false;button.textContent='校验并更新'}};
  };
  const renderConfigRowsV27=renderConfigRows;renderConfigRows=function(){renderConfigRowsV27();document.querySelectorAll('#configRows tr').forEach(row=>{const name=row.querySelector('.resource-name b')?.textContent,namespace=row.querySelector('.badge.info')?.textContent,actions=row.querySelector('.row-actions');if(name&&namespace&&actions&&!actions.querySelector('.config-form-edit'))actions.insertAdjacentHTML('afterbegin',`<button class="config-form-edit" onclick="configFormEdit('${configKind}','${e(namespace)}','${e(name)}')">表单编辑</button>`)})};
  const moduleV27=module;module=function(next){moduleV27(next);const create=document.querySelector('#createBtn');if(next==='resources'&&create){create.style.display='';create.textContent='＋ 创建 CRD';create.onclick=crdCreate}if(next==='configs'&&create){const current=typeof configDefinition==='function'?configDefinition():{createLabel:`创建 ${configKind==='secrets'?'Secret':'ConfigMap'}`};create.style.display='';create.textContent=`＋ ${current.createLabel}`;create.onclick=configWizard;setTimeout(renderConfigRows,0)}};
})();

/* Keep the edit form aligned with creation and share the large value editor. */
(() => {
  const originalEdit=window.configFormEdit;
  window.configFormEdit=async function(kind,namespace,name){
    await originalEdit(kind,namespace,name);
    const modal=[...document.querySelectorAll('.manage-modal')].at(-1);
    const card=modal?.querySelector('.config-manage-card:not(.config-create-card)');
    if(!card)return;
    card.querySelector('.manage-head p')?.remove();
    const prepareRows=()=>{
      card.querySelectorAll('.config-edit-row').forEach(row=>{
        const value=row.querySelector('textarea[data-config-edit]');
        if(!value||value.parentElement?.classList.contains('config-value-field'))return;
        const field=document.createElement('div');field.className='config-value-field';
        value.before(field);field.append(value);
        const button=document.createElement('button');
        button.type='button';button.className='config-expand-value';
        button.title='放大编辑';button.setAttribute('aria-label','放大编辑数据项的值');
        button.textContent='⤢';field.append(button);
      });
    };
    card.addEventListener('click',event=>{
      const button=event.target.closest('.config-expand-value');
      if(!button||!card.contains(button))return;
      const row=button.closest('.config-edit-row');
      const textarea=row?.querySelector('textarea[data-config-edit]');
      const key=row?.querySelector('input[data-config-edit]')?.value.trim()||'';
      const masked=textarea?.classList.contains('secret-value-masked');
      configValueEditor(textarea,{secret:kind==='secrets',masked,key});
    });
    const rows=card.querySelector('#editConfigRows');
    if(rows){rows.insertAdjacentHTML('beforebegin','<div class="config-data-head"><span>键</span><span>值</span></div>');new MutationObserver(prepareRows).observe(rows,{childList:true,subtree:true})}
    prepareRows();
  };
})();
