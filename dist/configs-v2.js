let configKind='configmaps',configNamespace='all';
const configDefinitions={
  configmaps:{label:'配置映射',resourceLabel:'ConfigMap',createLabel:'创建 ConfigMap'},
  secrets:{label:'密钥',resourceLabel:'Secret',createLabel:'创建 Secret'},
  validatingwebhooks:{label:'验证准入 Webhook',resourceLabel:'ValidatingWebhookConfiguration',createLabel:'创建验证准入 Webhook'},
  mutatingwebhooks:{label:'变更准入 Webhook',resourceLabel:'MutatingWebhookConfiguration',createLabel:'创建变更准入 Webhook'}
};
function configDefinition(){return configDefinitions[configKind]||configDefinitions.configmaps}
function syncConfigModuleDefinition(){const current=configDefinition();cfg.configs=[current.label,'',current.createLabel];return current}
syncConfigModuleDefinition();

function configsView(){
  const namespaces=it('namespaces').map(x=>x.metadata.name),items=it(configKind);setTimeout(renderConfigRows,0);
  const namespaceCount=new Set(items.map(item=>ns(item))).size,dataCount=items.reduce((total,item)=>total+(item.dataCount??(Object.keys(item.data||{}).length+Object.keys(item.binaryData||{}).length)),0),immutableCount=items.filter(item=>item.immutable).length;
  return cards([[configDefinition().resourceLabel,items.length],['命名空间',namespaceCount],['数据项',dataCount],['不可变',immutableCount]])+`<div class="config-commandbar"><label class="ns-filter">命名空间<select onchange="configNamespace=this.value;renderConfigRows()"><option value="all">全部命名空间</option>${namespaces.map(n=>`<option ${n===configNamespace?'selected':''}>${e(n)}</option>`).join('')}</select></label></div><article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>命名空间</th><th>类型</th><th>数据项</th><th>创建时间</th><th>操作</th></tr></thead><tbody id="configRows"></tbody></table></div></article>`;
}
function setConfigKind(k){configKind=k;syncConfigModuleDefinition();module('configs')}
function renderConfigRows(){
  const body=$('#configRows');if(!body)return;const kind=configKind==='configmaps'?'ConfigMap':'Secret',apiKind=configKind==='configmaps'?'configmap':'secret',rows=it(configKind).filter(x=>configNamespace==='all'||ns(x)===configNamespace);
  body.innerHTML=rows.map(x=>`<tr><td class="resource-name"><b>${e(x.metadata.name)}</b><span>${kind}</span></td><td><span class="badge info">${e(ns(x))}</span></td><td>${kind==='Secret'?e(x.type||'Opaque'):'键值配置'}</td><td>${x.dataCount??(Object.keys(x.data||{}).length+Object.keys(x.binaryData||{}).length)} 项</td><td>${e((x.metadata.creationTimestamp||'—').replace('T',' ').replace('Z',''))}</td><td><div class="row-actions"><button onclick="yaml('${apiKind}','${e(ns(x))}','${e(x.metadata.name)}')">查看 / 修改</button><button class="danger" onclick="del('${apiKind}','${e(ns(x))}','${e(x.metadata.name)}')">删除</button></div></td></tr>`).join('')||'<tr><td colspan="6" class="empty-state">当前命名空间没有此类配置</td></tr>';
}
function configDataRowHTML(row,index,attribute,secret=false,revealed=true){
  return `<div class="config-edit-row"><input data-${attribute}="${index}:key" value="${e(row.key)}" aria-label="数据项 ${index+1} 的键" placeholder="键"><div class="config-value-field"><textarea class="${secret&&!revealed?'secret-value-masked':''}" data-${attribute}="${index}:value" aria-label="数据项 ${index+1} 的值" placeholder="值">${e(row.value)}</textarea><button type="button" class="config-expand-value" data-expand-${attribute}="${index}" aria-label="放大编辑数据项 ${index+1} 的值" title="放大编辑">⤢</button></div><button class="config-remove-value" data-remove-${attribute}="${index}" type="button" aria-label="删除数据项 ${index+1}">−</button></div>`;
}

window.configValueEditor=function(textarea,{secret=false,masked=false,key='',title='编辑数据项值'}={}){
  if(!textarea)return;
  const overlay=document.createElement('div');
  overlay.className='manage-modal config-value-overlay';
  overlay.innerHTML=`<div class="manage-card config-value-card" role="dialog" aria-modal="true" aria-label="${e(title)}"><div class="manage-head"><div><h2>${e(title)}</h2>${key?`<p>${e(key)}</p>`:''}</div><button class="close" type="button" aria-label="关闭">×</button></div><textarea class="config-value-editor ${secret&&masked?'secret-value-masked':''}" spellcheck="false" aria-label="${e(title)}">${e(textarea.value)}</textarea><div class="config-value-footer"><span class="config-value-length"></span><div>${secret?'<button class="action-btn config-value-reveal" type="button">显示值</button>':''}<button class="action-btn close" type="button">取消</button><button class="action-btn primary-action config-value-apply" type="button">应用</button></div></div></div>`;
  document.body.append(overlay);
  const editor=overlay.querySelector('.config-value-editor');
  const updateCount=()=>{overlay.querySelector('.config-value-length').textContent=`${editor.value.length} 字符`};
  const close=()=>{document.removeEventListener('keydown',onKey);overlay.remove();textarea.focus()};
  const onKey=event=>{if(event.key==='Escape'){event.preventDefault();close()}};
  overlay.querySelectorAll('.close').forEach(button=>button.onclick=close);
  overlay.querySelector('.config-value-apply').onclick=()=>{textarea.value=editor.value;textarea.dispatchEvent(new Event('input',{bubbles:true}));close()};
  overlay.querySelector('.config-value-reveal')?.addEventListener('click',event=>{editor.classList.toggle('secret-value-masked');event.currentTarget.textContent=editor.classList.contains('secret-value-masked')?'显示值':'隐藏值'});
  editor.addEventListener('input',updateCount);
  overlay.addEventListener('click',event=>{if(event.target===overlay)close()});
  document.addEventListener('keydown',onKey);
  updateCount();editor.focus();
};

// Used by both the creation and update forms. Values remain editable without
// parsing delimiters, so annotations can contain JSON, equals signs and newlines.
window.configMetadataEditor=function(container,initial={},title='元数据',{emptyRow=true}={}){
  const rows=container.querySelector('.config-meta-rows');
  const add=container.closest('.config-meta-section').querySelector('.config-meta-add');
  const append=(key='',value='')=>{
    const row=document.createElement('div');
    row.className='config-meta-row';
    row.innerHTML=`<input class="config-meta-key" aria-label="${e(title)}键" placeholder="键" value="${e(key)}"><div class="config-value-field"><textarea class="config-meta-value" aria-label="${e(title)}值" placeholder="值">${e(value)}</textarea><button type="button" class="config-expand-value" aria-label="展开编辑${e(title)}值" title="展开编辑">⤢</button></div><button type="button" class="config-remove-value config-meta-remove" aria-label="删除${e(title)}项">−</button>`;
    row.querySelector('.config-meta-remove').onclick=()=>row.remove();
    row.querySelector('.config-expand-value').onclick=()=>configValueEditor(row.querySelector('.config-meta-value'),{key:row.querySelector('.config-meta-key').value.trim(),title:`编辑${title}值`});
    rows.append(row);
    return row;
  };
  Object.entries(initial||{}).forEach(([key,value])=>append(key,String(value)));
  if(emptyRow&&!rows.children.length)append();
  add.onclick=()=>append().querySelector('.config-meta-key').focus();
  return {
    read(){
      const result={};
      for(const row of rows.children){
        const key=row.querySelector('.config-meta-key').value.trim();
        const value=row.querySelector('.config-meta-value').value;
        if(!key&&!value)continue;
        if(!key)throw new Error(`${title}的键不能为空`);
        if(Object.prototype.hasOwnProperty.call(result,key))throw new Error(`${title}的键不能重复：${key}`);
        result[key]=value;
      }
      return result;
    }
  };
};

function configWizard(){
  const secret=configKind==='secrets',type=secret?'Secret':'ConfigMap';
  let rows=[{key:'',value:''}];
  const namespaces=it('namespaces').map(x=>x.metadata.name);
  const m=document.createElement('div');m.className='manage-modal';
  m.innerHTML=`<div class="manage-card config-create-card config-manage-card"><div class="manage-head"><div><h2>创建 ${type}</h2></div><button class="close" type="button">×</button></div><div class="form-grid"><label>名称<input id="configName" autocomplete="off"></label><label>命名空间<select id="configNs">${namespaces.map(n=>`<option ${n==='default'?'selected':''}>${e(n)}</option>`).join('')}</select></label>${secret?`<label class="full">Secret 类型<select id="secretType">${['Opaque','kubernetes.io/tls','kubernetes.io/dockerconfigjson','kubernetes.io/basic-auth','kubernetes.io/ssh-auth','bootstrap.kubernetes.io/token'].map(value=>`<option>${value}</option>`).join('')}</select></label>`:''}<label class="inline-check"><input id="configImmutable" type="checkbox"> 不可变</label></div><section class="section-box"><div class="container-head"><h4>数据项</h4><button class="action-btn" id="addConfigRow" type="button">＋ 添加</button></div><div class="config-edit-rows" id="configKv"></div></section><section class="section-box config-meta-section"><div class="container-head"><h4>标签</h4><button class="action-btn config-meta-add" type="button">＋ 添加标签</button></div><div id="configLabels" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section><section class="section-box config-meta-section"><div class="container-head"><h4>注解</h4><button class="action-btn config-meta-add" type="button">＋ 添加注解</button></div><div id="configAnnotations" class="config-meta-table"><div class="config-meta-head"><span>键</span><span>值</span></div><div class="config-meta-rows"></div></div></section><div id="configCreateError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="saveConfig" type="button">校验并创建</button></div></div>`;
  document.body.append(m);
  const labelEditor=configMetadataEditor(m.querySelector('#configLabels'),{},'标签');
  const annotationEditor=configMetadataEditor(m.querySelector('#configAnnotations'),{},'注解');
  const saveRows=()=>m.querySelectorAll('[data-kv]').forEach(input=>{const [index,field]=input.dataset.kv.split(':');rows[Number(index)][field]=input.value});
  const draw=()=>{
    m.querySelector('#configKv').innerHTML=`<div class="config-data-head"><span>键</span><span>值</span></div>`+rows.map((row,index)=>configDataRowHTML(row,index,'kv',secret,!secret)).join('');
    m.querySelectorAll('[data-remove-kv]').forEach(button=>button.onclick=()=>{saveRows();rows.splice(Number(button.dataset.removeKv),1);draw()});
    m.querySelectorAll('[data-expand-kv]').forEach(button=>button.onclick=()=>{const index=Number(button.dataset.expandKv);const textarea=m.querySelector(`[data-kv="${index}:value"]`);configValueEditor(textarea,{secret,masked:secret,key:m.querySelector(`[data-kv="${index}:key"]`)?.value.trim()})});
  };
  draw();
  m.querySelector('#addConfigRow').onclick=()=>{saveRows();rows.push({key:'',value:''});draw()};
  m.querySelectorAll('.close').forEach(button=>button.onclick=()=>m.remove());
  m.querySelector('#saveConfig').onclick=async()=>{
    saveRows();
    const error=m.querySelector('#configCreateError'),button=m.querySelector('#saveConfig');
    const name=m.querySelector('#configName').value.trim(),namespace=m.querySelector('#configNs').value;
    const items=rows.filter(row=>row.key.trim()).map(row=>({key:row.key.trim(),value:row.value}));
    const keys=items.map(row=>row.key);
    const invalid=keys.find(key=>!/^[A-Za-z0-9._-]+$/.test(key));
    const metadata={name,namespace};
    try{metadata.labels=labelEditor.read();metadata.annotations=annotationEditor.read()}
    catch(cause){error.textContent=cause.message;error.classList.remove('hidden');return}
    if(!Object.keys(metadata.labels).length)delete metadata.labels;
    if(!Object.keys(metadata.annotations).length)delete metadata.annotations;
    const fail=message=>{error.textContent=message;error.classList.remove('hidden')};
    if(!name)return fail('请填写名称');
    if(invalid)return fail(`无效的数据项键：${invalid}`);
    if(new Set(keys).size!==keys.length)return fail('数据项的键不能重复');
    const resource={apiVersion:'v1',kind:type,metadata};
    if(m.querySelector('#configImmutable').checked)resource.immutable=true;
    if(secret){resource.type=m.querySelector('#secretType').value;resource.stringData=Object.fromEntries(items.map(row=>[row.key,row.value]))}
    else resource.data=Object.fromEntries(items.map(row=>[row.key,row.value]));
    error.classList.add('hidden');button.disabled=true;button.textContent='校验中…';
    try{await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:JSON.stringify(resource)});m.remove();await load(false);toast(`${type} 已创建`)}
    catch(cause){fail(cause.message);button.disabled=false;button.textContent='校验并创建'}
  };
}

const moduleBeforeConfigs=module;module=function(v){if(v!=='configs')return moduleBeforeConfigs(v);const current=syncConfigModuleDefinition();view=v;$('#overviewView').classList.add('hidden');$('#moduleView').classList.remove('hidden');$('#moduleView').innerHTML=moduleShell(v,configsView());const create=$('#createBtn');create.textContent=`＋ ${current.createLabel}`;create.onclick=configWizard};
const create3BeforeConfigs=create3;create3=function(v){if(v==='configs')return configWizard();return create3BeforeConfigs(v)};

document.querySelectorAll('[data-workload]').forEach(b=>b.onclick=()=>{workloadKind=b.dataset.workload;document.querySelector('.app-nav-group').classList.add('open');document.querySelectorAll('nav button').forEach(x=>x.classList.remove('active'));b.classList.add('active');module('applications')});
document.querySelectorAll('[data-config]').forEach(b=>b.onclick=()=>{configKind=b.dataset.config;document.querySelector('.config-nav-group').classList.add('open');document.querySelectorAll('nav button').forEach(x=>x.classList.remove('active'));b.classList.add('active');module('configs')});
document.querySelector('#appNav').onclick=()=>{document.querySelector('.app-nav-group').classList.toggle('open');module('applications')};
document.querySelector('#configNav').onclick=()=>{document.querySelector('.config-nav-group').classList.toggle('open');module('configs')};

podTerminal=function(nsName,pod){
  const containers=podContainers(nsName,pod),m=document.createElement('div');let history=[],historyAt=0,ws;
  m.className='manage-modal';m.innerHTML=`<div class="manage-card terminal-card"><div class="manage-head"><div><h2>交互终端 · ${e(pod)}</h2><p class="field-help">持续 WebSocket 会话；Enter 发送，↑↓ 查看历史，Ctrl+C 中断当前命令</p></div><button class="close">×</button></div><div class="terminal-toolbar"><select id="termContainer">${containers.map(c=>`<option>${e(c.name)}</option>`).join('')}</select><select id="termShell"><option value="/bin/sh">/bin/sh</option><option value="/bin/bash">/bin/bash</option></select><button class="action-btn primary-action" id="connectTerminal">连接</button><span class="terminal-status" id="termStatus">未连接</span></div><pre id="termout" class="ssh-screen">选择容器后连接终端…</pre><label class="ssh-commandline"><span>$</span><input id="termcmd" autocomplete="off" spellcheck="false" placeholder="在此直接输入命令并按 Enter"></label></div>`;document.body.append(m);const out=m.querySelector('#termout'),input=m.querySelector('#termcmd'),status=m.querySelector('#termStatus');const append=s=>{out.textContent+=s;out.scrollTop=out.scrollHeight};const connect=()=>{if(ws)ws.close();let proto=location.protocol==='https:'?'wss':'ws',c=m.querySelector('#termContainer').value,sh=m.querySelector('#termShell').value;out.textContent='';status.textContent='连接中…';ws=new WebSocket(`${proto}://${location.host}/api/terminal?namespace=${encodeURIComponent(nsName)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(c)}&shell=${encodeURIComponent(sh)}`);ws.onopen=()=>{status.textContent='已连接';append(`[connected ${nsName}/${pod}/${c}]\n`);input.focus()};ws.onmessage=x=>append(x.data);ws.onerror=()=>{status.textContent='连接异常'};ws.onclose=()=>{status.textContent='已断开';append('\n[session closed]\n')}};m.querySelector('#connectTerminal').onclick=connect;m.querySelector('.close').onclick=()=>{if(ws)ws.close();m.remove()};input.onkeydown=x=>{if(x.ctrlKey&&x.key.toLowerCase()==='c'){x.preventDefault();if(ws?.readyState===1)ws.send('\x03');return}if(x.key==='ArrowUp'){x.preventDefault();if(history.length)input.value=history[Math.max(0,--historyAt)]||'';return}if(x.key==='ArrowDown'){x.preventDefault();if(history.length)input.value=history[Math.min(history.length,++historyAt)]||'';return}if(x.key==='Enter'){x.preventDefault();const cmd=input.value;if(ws?.readyState!==1)return toast('请先连接终端');if(cmd.trim()){history.push(cmd);historyAt=history.length}ws.send(cmd+'\n');input.value=''}};
}

/* Controlled terminal renderer for non-TTY Kubernetes exec streams. */
podTerminal=function(nsName,pod){
  const containers=podContainers(nsName,pod),m=document.createElement('div');let ws,buffer='',history=[],historyAt=0;
  m.className='manage-modal';m.innerHTML=`<div class="manage-card terminal-card terminal-v3"><div class="manage-head"><div><h2>容器控制台 · ${e(pod)}</h2><p class="field-help">点击终端窗口直接输入；Enter 执行，↑↓ 历史，Ctrl+C 中断</p></div><button class="close">×</button></div><div class="terminal-toolbar"><select id="termContainer">${containers.map(c=>`<option>${e(c.name)}</option>`).join('')}</select><select id="termShell"><option value="/bin/sh">/bin/sh</option><option value="/bin/bash">/bin/bash</option></select><button class="action-btn primary-action" id="connectTerminal">连接</button><span class="terminal-status" id="termStatus">未连接</span></div><div class="terminal-filebar"><input id="remotePath" value="/tmp/" aria-label="容器路径"><input id="terminalFile" type="file" class="hidden"><button class="action-btn" id="chooseUpload">选择并上传</button><button class="action-btn" id="downloadTerminalFile">下载</button></div><div id="termout" class="ssh-screen controlled-terminal" tabindex="0" role="textbox" aria-label="交互式容器终端"><pre id="terminalHistory">选择容器并连接…\n</pre><div class="terminal-current"><span>$</span><span id="terminalBuffer"></span><i></i></div></div><div class="terminal-tip">焦点位于终端窗口时，可直接输入命令</div></div>`;document.body.append(m);
  const screen=m.querySelector('#termout'),output=m.querySelector('#terminalHistory'),current=m.querySelector('#terminalBuffer'),status=m.querySelector('#termStatus'),container=()=>m.querySelector('#termContainer').value,draw=()=>{current.textContent=buffer;screen.scrollTop=screen.scrollHeight},append=s=>{output.textContent+=s.replace(/\r/g,'');screen.scrollTop=screen.scrollHeight};
  const connect=()=>{if(ws)ws.close();let proto=location.protocol==='https:'?'wss':'ws',c=container(),sh=m.querySelector('#termShell').value;output.textContent='';buffer='';draw();status.textContent='连接中…';ws=new WebSocket(`${proto}://${location.host}/api/terminal?namespace=${encodeURIComponent(nsName)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(c)}&shell=${encodeURIComponent(sh)}`);ws.onopen=()=>{status.textContent='已连接';append(`[connected ${nsName}/${pod}/${c}]\n`);screen.focus()};ws.onmessage=x=>append(x.data);ws.onerror=()=>status.textContent='连接异常';ws.onclose=()=>{status.textContent='已断开';append('\n[session closed]\n')}};
  screen.onkeydown=x=>{if(x.ctrlKey&&x.key.toLowerCase()==='c'){x.preventDefault();if(ws?.readyState===1)ws.send('\x03');append('^C\n');buffer='';draw();return}if(x.key==='ArrowUp'||x.key==='ArrowDown'){x.preventDefault();if(history.length){historyAt=Math.max(0,Math.min(history.length,x.key==='ArrowUp'?historyAt-1:historyAt+1));buffer=history[historyAt]||'';draw()}return}if(x.key==='Backspace'){x.preventDefault();buffer=buffer.slice(0,-1);draw();return}if(x.key==='Enter'){x.preventDefault();if(ws?.readyState!==1)return toast('请先连接终端');append(`$ ${buffer}\n`);if(buffer.trim()){history.push(buffer);historyAt=history.length}ws.send(buffer+'\n');buffer='';draw();return}if(x.key==='Tab'){x.preventDefault();buffer+='  ';draw();return}if(x.key.length===1&&!x.metaKey&&!x.altKey){x.preventDefault();buffer+=x.key;draw()}};
  m.querySelector('#connectTerminal').onclick=connect;m.querySelector('.close').onclick=()=>{if(ws)ws.close();m.remove()};m.querySelector('#chooseUpload').onclick=()=>m.querySelector('#terminalFile').click();m.querySelector('#terminalFile').onchange=async()=>{let f=m.querySelector('#terminalFile').files[0];if(!f)return;let fd=new FormData;fd.append('file',f);fd.append('namespace',nsName);fd.append('pod',pod);fd.append('container',container());fd.append('path',m.querySelector('#remotePath').value);try{let r=await fetch('/api/file',{method:'POST',body:fd}),d=await r.json();if(!r.ok)throw Error(d.output||d.error);toast(`已上传 ${f.name}`)}catch(x){toast(x.message)}};m.querySelector('#downloadTerminalFile').onclick=()=>{let p=m.querySelector('#remotePath').value;location.href=`/api/file?namespace=${encodeURIComponent(nsName)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(container())}&path=${encodeURIComponent(p)}`};
}

/* Full-window terminal: the terminal surface itself owns keyboard input and file transfer. */
podTerminal=function(nsName,pod){
  const containers=podContainers(nsName,pod),m=document.createElement('div');let ws,line='';
  m.className='manage-modal';m.innerHTML=`<div class="manage-card terminal-card terminal-v3"><div class="manage-head"><div><h2>容器控制台 · ${e(pod)}</h2><p class="field-help">点击终端区域后直接键盘交互；支持 Ctrl+C、方向键、Backspace</p></div><button class="close">×</button></div><div class="terminal-toolbar"><select id="termContainer">${containers.map(c=>`<option>${e(c.name)}</option>`).join('')}</select><select id="termShell"><option value="/bin/sh">/bin/sh</option><option value="/bin/bash">/bin/bash</option></select><button class="action-btn primary-action" id="connectTerminal">连接</button><span class="terminal-status" id="termStatus">未连接</span></div><div class="terminal-filebar"><input id="remotePath" value="/tmp/" aria-label="容器路径"><input id="terminalFile" type="file" class="hidden"><button class="action-btn" id="chooseUpload">选择并上传</button><button class="action-btn" id="downloadTerminalFile">下载</button></div><pre id="termout" class="ssh-screen direct-terminal" tabindex="0" role="textbox" aria-label="交互式容器终端">选择容器并连接，然后点击此区域直接输入…</pre><div class="terminal-tip">终端已获得焦点时，所有按键会直接发送到容器</div></div>`;document.body.append(m);
  const out=m.querySelector('#termout'),status=m.querySelector('#termStatus'),append=s=>{out.textContent+=s;out.scrollTop=out.scrollHeight},send=s=>{if(ws?.readyState===1)ws.send(s);else toast('请先连接终端')},container=()=>m.querySelector('#termContainer').value;
  const connect=()=>{if(ws)ws.close();let proto=location.protocol==='https:'?'wss':'ws',c=container(),sh=m.querySelector('#termShell').value;out.textContent='';status.textContent='连接中…';ws=new WebSocket(`${proto}://${location.host}/api/terminal?namespace=${encodeURIComponent(nsName)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(c)}&shell=${encodeURIComponent(sh)}`);ws.onopen=()=>{status.textContent='已连接';append(`[connected ${nsName}/${pod}/${c}]\n$ `);out.focus()};ws.onmessage=x=>append(x.data);ws.onerror=()=>status.textContent='连接异常';ws.onclose=()=>{status.textContent='已断开';append('\n[session closed]\n')}};
  out.onkeydown=x=>{if(x.ctrlKey&&x.key.toLowerCase()==='c'){x.preventDefault();send('\x03');append('^C\n');line='';return}const special={Enter:'\n',Backspace:'\x7f',Tab:'\t',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D'};let value=special[x.key]??(x.key.length===1&&!x.metaKey&&!x.altKey?x.key:'');if(!value)return;x.preventDefault();send(value);if(x.key==='Enter'){append('\n');line=''}else if(x.key==='Backspace'){if(line){line=line.slice(0,-1);out.textContent=out.textContent.slice(0,-1)}}else if(x.key.length===1){line+=x.key;append(x.key)}};
  m.querySelector('#connectTerminal').onclick=connect;m.querySelector('.close').onclick=()=>{if(ws)ws.close();m.remove()};m.querySelector('#chooseUpload').onclick=()=>m.querySelector('#terminalFile').click();m.querySelector('#terminalFile').onchange=async()=>{let f=m.querySelector('#terminalFile').files[0];if(!f)return;let fd=new FormData;fd.append('file',f);fd.append('namespace',nsName);fd.append('pod',pod);fd.append('container',container());fd.append('path',m.querySelector('#remotePath').value);try{let r=await fetch('/api/file',{method:'POST',body:fd}),d=await r.json();if(!r.ok)throw Error(d.output||d.error);toast(`已上传 ${f.name}`)}catch(x){toast(x.message)}};m.querySelector('#downloadTerminalFile').onclick=()=>{let p=m.querySelector('#remotePath').value;location.href=`/api/file?namespace=${encodeURIComponent(nsName)}&pod=${encodeURIComponent(pod)}&container=${encodeURIComponent(container())}&path=${encodeURIComponent(p)}`};
}
