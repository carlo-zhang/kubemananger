let storageKind='pvc';

configsView=function(){const namespaces=it('namespaces').map(x=>x.metadata.name);setTimeout(renderConfigRows,0);return cards([['ConfigMap',it('configmaps').length],['Secret',it('secrets').length],['命名空间',namespaces.length],['当前类型',configKind==='configmaps'?'ConfigMap':'Secret']])+`<div class="compact-filter"><label class="ns-filter">命名空间<select onchange="configNamespace=this.value;renderConfigRows()"><option value="all">全部命名空间</option>${namespaces.map(n=>`<option ${n===configNamespace?'selected':''}>${e(n)}</option>`).join('')}</select></label></div><article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>命名空间</th><th>类型</th><th>数据项</th><th>创建时间</th><th>操作</th></tr></thead><tbody id="configRows"></tbody></table></div></article>`};

function crdView(){let xs=it('customresourcedefinitions.apiextensions.k8s.io');return cards([['CRD',xs.length],['Namespaced',xs.filter(x=>x.spec.scope==='Namespaced').length],['Cluster',xs.filter(x=>x.spec.scope==='Cluster').length],['API Groups',new Set(xs.map(x=>x.spec.group)).size]])+`<article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>Kind</th><th>作用域</th><th>版本</th><th>操作</th></tr></thead><tbody>${xs.map(x=>`<tr><td class="resource-name crd-name" onclick="openCRD('${e(x.metadata.name)}')"><b>${e(x.metadata.name)}</b><span>${e(x.spec.group)}</span></td><td>${e(x.spec.names.kind)}</td><td><span class="scope-badge ${x.spec.scope==='Cluster'?'cluster':''}">${x.spec.scope==='Cluster'?'集群':'命名空间'}</span></td><td>${(x.spec.versions||[]).filter(v=>v.served).map(v=>e(v.name)).join(', ')}</td><td>${acts('crd',x)}</td></tr>`).join('')||'<tr><td colspan="5" class="empty-state">暂无 CRD</td></tr>'}</tbody></table></div></article>`}

async function openCRD(name){let crd=it('customresourcedefinitions.apiextensions.k8s.io').find(x=>x.metadata.name===name);if(!crd)return;let resource=crd.spec.names.plural+'.'+crd.spec.group,scope=crd.spec.scope,namespace=scope==='Namespaced'?'all':'',m=document.createElement('div');m.className='manage-modal';m.innerHTML=`<div class="manage-card cr-detail-card"><div class="manage-head"><div><h2>${e(crd.spec.names.kind)}</h2></div><button class="close">×</button></div><div class="module-toolbar compact-cr-toolbar"><div><span class="scope-badge ${scope==='Cluster'?'cluster':''}">${scope==='Cluster'?'集群':'命名空间'}</span></div><div class="toolbar-actions">${scope==='Namespaced'?`<label class="ns-filter">命名空间<select id="crNamespace"><option value="all">全部命名空间</option>${it('namespaces').map(n=>`<option>${e(n.metadata.name)}</option>`).join('')}</select></label>`:''}<button class="action-btn primary-action" id="createCR">＋ 创建 ${e(crd.spec.names.kind)}</button></div></div><div id="crRows" class="table-wrap"></div></div>`;document.body.append(m);m.querySelector('.close').onclick=()=>m.remove();const loadCR=async()=>{let box=m.querySelector('#crRows');box.innerHTML='<div class="empty-state">加载中…</div>';try{let d=await api(`/api/custom?resource=${encodeURIComponent(resource)}&namespace=${encodeURIComponent(namespace)}`),items=d.items||[];box.innerHTML=`<table class="resource-table"><thead><tr><th>名称</th>${scope==='Namespaced'?'<th>命名空间</th>':''}<th>创建时间</th><th>操作</th></tr></thead><tbody>${items.map(x=>`<tr><td><b>${e(x.metadata.name)}</b></td>${scope==='Namespaced'?`<td>${e(ns(x))}</td>`:''}<td>${e((x.metadata.creationTimestamp||'').replace('T',' ').replace('Z',''))}</td><td><div class="row-actions"><button onclick="yaml('${e(resource)}','${e(ns(x))}','${e(x.metadata.name)}')">修改 YAML</button><button class="danger" onclick="deleteCR('${e(resource)}','${e(ns(x))}','${e(x.metadata.name)}',this)">删除</button></div></td></tr>`).join('')||`<tr><td colspan="4" class="empty-state">暂无 ${e(crd.spec.names.kind)}</td></tr>`}</tbody></table>`}catch(x){box.innerHTML=`<div class="empty-state">${e(x.message)}</div>`}};if(scope==='Namespaced')m.querySelector('#crNamespace').onchange=x=>{namespace=x.target.value;loadCR()};m.querySelector('#createCR').onclick=()=>createCR(crd,namespace==='all'?'default':namespace,loadCR);loadCR()}
function createCR(crd,namespace,done){let version=(crd.spec.versions||[]).find(x=>x.served)?.name||'v1',y=`apiVersion: ${crd.spec.group}/${version}\nkind: ${crd.spec.names.kind}\nmetadata:\n  name: example-${crd.spec.names.singular}${crd.spec.scope==='Namespaced'?`\n  namespace: ${namespace}`:''}\nspec: {}`;modal(`创建 ${crd.spec.names.kind}`,`<textarea id="raw" class="yaml-editor" placeholder="${e(y)}"></textarea>`,async m=>{const body=m.querySelector('#raw').value;if(!body.trim())throw Error('请输入 YAML');await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body});done()},'创建')}
async function deleteCR(resource,namespace,name,button){if(!confirm(`确认删除 ${namespace}/${name}？`))return;await api(`/api/resource?kind=${encodeURIComponent(resource)}&namespace=${encodeURIComponent(namespace)}&name=${encodeURIComponent(name)}`,{method:'DELETE'});button.closest('tr').remove()}

function storagePage(){let xs=storageKind==='pvc'?it('persistentvolumeclaims'):storageKind==='pv'?it('persistentvolumes'):it('storageclasses.storage.k8s.io'),title=storageKind==='pvc'?'PVC':storageKind==='pv'?'PV':'StorageClass';return cards([['PVC',it('persistentvolumeclaims').length],['PV',it('persistentvolumes').length],['StorageClass',it('storageclasses.storage.k8s.io').length],['当前类型',title]])+`<article class="panel"><div class="table-wrap"><table class="resource-table"><thead><tr><th>名称</th><th>命名空间 / 类型</th><th>状态 / Provisioner</th><th>容量 / 策略</th><th>操作</th></tr></thead><tbody>${xs.map(x=>`<tr><td><b>${e(x.metadata.name)}</b></td><td>${storageKind==='pvc'?e(ns(x)):storageKind==='pv'?(x.spec.nfs?'NFS':x.spec.hostPath?'HostPath':x.spec.csi?'CSI':'Other'):'Cluster'}</td><td>${e(x.status?.phase||x.provisioner||'-')}</td><td>${e(x.status?.capacity?.storage||x.spec?.capacity?.storage||x.spec?.resources?.requests?.storage||x.reclaimPolicy||'-')}</td><td>${acts(storageKind==='pvc'?'pvc':storageKind==='pv'?'pv':'storageclass',x)}</td></tr>`).join('')||`<tr><td colspan="5" class="empty-state">暂无 ${title}</td></tr>`}</tbody></table></div></article>`}

const moduleBeforeNav=module;module=function(v){if(v!=='resources'&&v!=='storage')return moduleBeforeNav(v);view=v;$('#overviewView').classList.add('hidden');$('#moduleView').classList.remove('hidden');$('#moduleView').innerHTML=moduleShell(v,v==='resources'?crdView():storagePage());$('#createBtn').onclick=()=>v==='resources'?crdCreate():storageCreate()};
document.querySelector('#resourceNav').onclick=()=>{document.querySelector('.resource-nav-group').classList.toggle('open');module('resources')};document.querySelector('[data-resource="crd"]').onclick=function(){document.querySelectorAll('nav button').forEach(x=>x.classList.remove('active'));this.classList.add('active');module('resources')};document.querySelector('#storageNav').onclick=()=>{document.querySelector('.storage-nav-group').classList.toggle('open');module('storage')};document.querySelectorAll('[data-storage]').forEach(b=>b.onclick=()=>{storageKind=b.dataset.storage;document.querySelector('.storage-nav-group').classList.add('open');document.querySelectorAll('nav button').forEach(x=>x.classList.remove('active'));b.classList.add('active');module('storage')});

// Storage resources have different Kubernetes schemas. Keep each form focused on
// the selected resource instead of exposing unrelated NFS/HostPath fields.
function storageCreate(){
  const m=document.createElement('div');
  m.className='manage-modal';
  m.innerHTML=`<div class="manage-card storage-create-card"><div class="manage-head"><h2>创建存储资源</h2><button class="close">×</button></div><div class="storage-type-switch"><button data-type="pvc">PVC</button><button data-type="pv">PV</button><button data-type="sc">StorageClass</button></div><div id="storageFields"></div><div class="form-footer"><button class="action-btn close">取消</button><button class="action-btn primary-action" id="saveStorage">创建</button></div></div>`;
  document.body.append(m);
  let type=storageKind;
  const namespaces=it('namespaces').map(x=>x.metadata.name);
  const classes=it('storageclasses.storage.k8s.io').map(x=>x.metadata.name);
  const q=id=>m.querySelector(id)?.value||'';
  const quoted=value=>JSON.stringify(String(value));
  const options=(xs,current='')=>xs.map(x=>`<option value="${e(x)}" ${x===current?'selected':''}>${e(x)}</option>`).join('');
  const commonModes=`<option>ReadWriteOnce</option><option>ReadWriteMany</option><option>ReadOnlyMany</option><option>ReadWriteOncePod</option>`;
  const draw=()=>{
    m.querySelectorAll('[data-type]').forEach(b=>b.classList.toggle('active',b.dataset.type===type));
    const box=m.querySelector('#storageFields');
    if(type==='pvc')box.innerHTML=`<div class="form-grid storage-dynamic-fields"><label>名称<input id="n" placeholder="输入 PVC 名称"></label><label>命名空间<select id="ns">${options(namespaces,'default')}</select></label><label>申请容量<input id="size" placeholder="例如 10Gi"></label><label>访问模式<select id="mode">${commonModes}</select></label><label>StorageClass<select id="sc"><option value="">使用集群默认 StorageClass</option>${options(classes)}</select></label><label>卷模式<select id="volumeMode"><option>Filesystem</option><option>Block</option></select></label></div>`;
    if(type==='pv')box.innerHTML=`<div class="form-grid storage-dynamic-fields"><label>名称<input id="n" placeholder="输入 PV 名称"></label><label>容量<input id="size" placeholder="例如 10Gi"></label><label>访问模式<select id="mode">${commonModes}</select></label><label>回收策略<select id="reclaim"><option>Retain</option><option>Delete</option><option>Recycle</option></select></label><label>StorageClass<select id="sc"><option value="">不指定 StorageClass</option>${options(classes)}</select></label><label>卷模式<select id="volumeMode"><option>Filesystem</option><option>Block</option></select></label><label class="full">卷来源<select id="source"><option value="nfs">NFS</option><option value="hostPath">HostPath</option></select></label><div id="sourceFields" class="full"></div></div>`;
    if(type==='sc')box.innerHTML=`<div class="form-grid storage-dynamic-fields"><label>名称<input id="n" placeholder="输入 StorageClass 名称"></label><label>Provisioner<input id="provisioner" placeholder="例如 nfs.csi.k8s.io"></label><label>回收策略<select id="reclaim"><option>Delete</option><option>Retain</option></select></label><label>卷绑定模式<select id="binding"><option>WaitForFirstConsumer</option><option>Immediate</option></select></label><label class="inline-check"><input id="expand" type="checkbox" checked> 允许卷扩容</label><label class="full">参数（每行 KEY=VALUE）<textarea id="parameters" class="mini-area" placeholder="server=10.0.0.10\nshare=/exports"></textarea></label><label class="full">挂载选项（每行一项）<textarea id="mountOptions" class="mini-area" placeholder="nfsvers=4.1\nhard"></textarea></label></div>`;
    if(type==='pv'){
      const source=q('#source')||'nfs',sourceBox=m.querySelector('#sourceFields');
      sourceBox.innerHTML=source==='nfs'?`<div class="form-grid"><label>NFS Server<input id="server" placeholder="10.0.0.10"></label><label>NFS 导出路径<input id="path" placeholder="例如 /exports/app"></label></div>`:`<div class="form-grid"><label>节点路径<input id="path" placeholder="例如 /data/local"></label><label>路径类型<select id="pathType"><option>DirectoryOrCreate</option><option>Directory</option><option>FileOrCreate</option><option>File</option><option>Socket</option></select></label></div>`;
      m.querySelector('#source').onchange=drawSource;
    }
  };
  const drawSource=()=>{
    const source=q('#source'),sourceBox=m.querySelector('#sourceFields');
    sourceBox.innerHTML=source==='nfs'?`<div class="form-grid"><label>NFS Server<input id="server" placeholder="10.0.0.10"></label><label>NFS 导出路径<input id="path" placeholder="例如 /exports/app"></label></div>`:`<div class="form-grid"><label>节点路径<input id="path" placeholder="例如 /data/local"></label><label>路径类型<select id="pathType"><option>DirectoryOrCreate</option><option>Directory</option><option>FileOrCreate</option><option>File</option><option>Socket</option></select></label></div>`;
  };
  m.querySelectorAll('.close').forEach(x=>x.onclick=()=>m.remove());
  m.querySelectorAll('[data-type]').forEach(b=>b.onclick=()=>{type=b.dataset.type;draw()});
  m.querySelector('#saveStorage').onclick=async()=>{
    let y='';
    if(type==='pvc')y=`apiVersion: v1\nkind: PersistentVolumeClaim\nmetadata:\n  name: ${quoted(q('#n'))}\n  namespace: ${quoted(q('#ns'))}\nspec:\n  accessModes: [${quoted(q('#mode'))}]\n  volumeMode: ${quoted(q('#volumeMode'))}\n  resources:\n    requests:\n      storage: ${quoted(q('#size'))}\n${q('#sc')?`  storageClassName: ${quoted(q('#sc'))}\n`:''}`;
    if(type==='pv'){
      const source=q('#source');
      y=`apiVersion: v1\nkind: PersistentVolume\nmetadata:\n  name: ${quoted(q('#n'))}\nspec:\n  capacity:\n    storage: ${quoted(q('#size'))}\n  accessModes: [${quoted(q('#mode'))}]\n  volumeMode: ${quoted(q('#volumeMode'))}\n  persistentVolumeReclaimPolicy: ${quoted(q('#reclaim'))}\n${q('#sc')?`  storageClassName: ${quoted(q('#sc'))}\n`:''}${source==='nfs'?`  nfs:\n    server: ${quoted(q('#server'))}\n    path: ${quoted(q('#path'))}\n`:`  hostPath:\n    path: ${quoted(q('#path'))}\n    type: ${quoted(q('#pathType'))}\n`}`;
    }
    if(type==='sc'){
      const params=q('#parameters').split('\n').map(x=>x.trim()).filter(Boolean).map(x=>{const i=x.indexOf('=');return i>0?`  ${quoted(x.slice(0,i).trim())}: ${quoted(x.slice(i+1).trim())}`:''}).filter(Boolean).join('\n');
      const mounts=q('#mountOptions').split('\n').map(x=>x.trim()).filter(Boolean).map(x=>`  - ${quoted(x)}`).join('\n');
      y=`apiVersion: storage.k8s.io/v1\nkind: StorageClass\nmetadata:\n  name: ${quoted(q('#n'))}\nprovisioner: ${quoted(q('#provisioner'))}\nreclaimPolicy: ${quoted(q('#reclaim'))}\nvolumeBindingMode: ${quoted(q('#binding'))}\nallowVolumeExpansion: ${m.querySelector('#expand').checked}\n${params?`parameters:\n${params}\n`:''}${mounts?`mountOptions:\n${mounts}\n`:''}`;
    }
    try{await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:y});m.remove();storageKind=type;await load(false);toast('存储资源已创建')}catch(x){toast(x.message)}
  };
  draw();
}

// Refresh in the background without creating a kubectl burst when several tabs
// regain focus at once.
// Keep the lightweight implementation predictable with polling plus focus refresh.
const originalModuleShell=moduleShell;
moduleShell=function(v,b){
  const c=cfg[v]||['功能模块','新建'];
  return `<div class="module-toolbar"><div><h1>${c[0]}</h1></div><div class="toolbar-actions"><button class="action-btn primary-action" id="createBtn">＋ ${c[2]}</button></div></div>${b}`;
};
let autoRefreshBusy=false;
async function autoRefreshResources(){
  const active=document.activeElement,editing=active&&['INPUT','TEXTAREA','SELECT'].includes(active.tagName),overlay=document.querySelector('.manage-modal,.drawer.open');
  if(autoRefreshBusy||document.hidden||editing||overlay)return;
  autoRefreshBusy=true;
  try{
    const requestedCluster=currentClusterId,next=await api('/api/summary');
    if(requestedCluster!==currentClusterId)return;
    data=next;
    // Keep list pages visually stable: refresh the shared data model in the
    // background and redraw the live overview only. The next filter, tab or
    // navigation action uses the fresh model without a full-page flash.
    if(view==='overview')overview();
    window.dispatchEvent(new CustomEvent('kubemanager:background-refresh',{detail:{cluster:requestedCluster}}));
    const s=document.querySelector('.auto-refresh-state');if(s)s.title=`最近刷新：${new Date().toLocaleTimeString()}`
  }catch(x){console.warn('resource refresh failed',x)}finally{autoRefreshBusy=false}
}
setInterval(autoRefreshResources,30000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)autoRefreshResources()});
