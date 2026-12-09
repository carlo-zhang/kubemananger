function clusters(){let nodes=it('nodes'),pods=it('pods');return cards([['节点',nodes.length],['可调度',nodes.filter(n=>!n.spec.unschedulable).length],['暂停调度',nodes.filter(n=>n.spec.unschedulable).length],['运行 Pods',pods.filter(x=>x.status?.phase==='Running').length]])+`<article class="panel"><div class="panel-head"><div><h2>节点管理</h2><p>调度状态、标签、注解、污点与维护操作</p></div></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>节点</th><th>状态</th><th>角色 / 版本</th><th>标签</th><th>污点</th><th>Pods</th><th>操作</th></tr></thead><tbody>${nodes.map(n=>{let name=n.metadata.name,ready=(n.status.conditions||[]).some(c=>c.type==='Ready'&&c.status==='True'),labels=n.metadata.labels||{},taints=n.spec.taints||[],pc=pods.filter(p=>p.spec.nodeName===name).length;return `<tr><td class="resource-name"><b>${e(name)}</b><span>${e(n.status.nodeInfo?.architecture)} · ${e(n.status.nodeInfo?.containerRuntimeVersion)}</span></td><td>${badge(ready,ready?(n.spec.unschedulable?'Ready · SchedulingDisabled':'Ready'):'NotReady')}</td><td>${e(labels['node-role.kubernetes.io/control-plane']!==undefined?'control-plane':'worker')}<br><small>${e(n.status.nodeInfo?.kubeletVersion)}</small></td><td><span class="badge info">${Object.keys(labels).length} labels</span></td><td>${taints.length?taints.map(t=>`<span class="badge warning">${e(t.key)}:${e(t.effect)}</span>`).join(' '):'—'}</td><td>${pc}</td><td><div class="row-actions"><button onclick="nodeSchedule('${e(name)}',${!n.spec.unschedulable})">${n.spec.unschedulable?'恢复调度':'暂停调度'}</button><button onclick="nodeMeta('${e(name)}','label')">标签</button><button onclick="nodeMeta('${e(name)}','annotate')">注解</button><button onclick="nodeTaint('${e(name)}')">污点</button><button class="danger" onclick="nodeDrain('${e(name)}')">Drain</button></div></td></tr>`}).join('')}</tbody></table></div></article>`}
async function runNode(body,msg){toast('正在执行节点操作…');await api('/api/node',{method:'POST',body:JSON.stringify(body)});toast(msg);await load(false)}
function nodeSchedule(name,cordon){modal(cordon?'暂停节点调度':'恢复节点调度',`<div class="confirm-box"><b>${e(name)}</b><p>${cordon?'现有 Pod 不受影响，新 Pod 将不再调度到此节点。':'节点将重新接受新 Pod 调度。'}</p></div>`,()=>runNode({name,action:cordon?'cordon':'uncordon'},cordon?'节点已暂停调度':'节点已恢复调度'),'确认')}
function nodeMeta(name,action){
  const node=it('nodes').find(x=>x.metadata.name===name),items={...(action==='label'?(node?.metadata.labels||{}):(node?.metadata.annotations||{}))},title=action==='label'?'节点标签':'节点注解';
  modal(title,`<div class="existing-meta node-meta-editor"><div class="meta-title"><b>${title}</b><span id="nodeMetaCount">${Object.keys(items).length} 项</span></div><label class="node-meta-search"><span>检索${title}</span><input id="nodeMetaSearch" type="search" placeholder="输入键或值" autocomplete="off"></label><div class="meta-list" id="nodeMetaRows"></div><div id="nodeMetaEmpty" class="node-meta-empty" hidden>没有匹配的${title}</div></div><div class="meta-add node-meta-add"><button class="action-btn" id="nodeMetaAdd" type="button">＋ 添加${title.slice(2)}</button></div>`,async m=>{
    const desired={};
    m.querySelectorAll('[data-node-meta-row]').forEach(row=>{
      const key=row.querySelector('[data-node-meta-key]').value.trim(),value=row.querySelector('[data-node-meta-value]').value;
      if(!key&&value==='')return;
      if(!key)throw Error(`${title.slice(2)}键不能为空`);
      if(Object.prototype.hasOwnProperty.call(desired,key))throw Error(`${title.slice(2)}键不能重复：${key}`);
      desired[key]=value;
    });
    const changes={};
    Object.keys(items).forEach(key=>{if(!Object.prototype.hasOwnProperty.call(desired,key))changes[key]=null});
    Object.entries(desired).forEach(([key,value])=>{if(!Object.prototype.hasOwnProperty.call(items,key)||items[key]!==value)changes[key]=value});
    if(Object.keys(changes).length){
      const body={name,action:'metadata-patch'};
      body[action==='label'?'labels':'annotations']=changes;
      await api('/api/node',{method:'POST',body:JSON.stringify(body)});
    }
  },'保存全部');
  const overlay=[...document.querySelectorAll('.manage-modal')].at(-1),rows=overlay.querySelector('#nodeMetaRows'),count=overlay.querySelector('#nodeMetaCount'),search=overlay.querySelector('#nodeMetaSearch'),empty=overlay.querySelector('#nodeMetaEmpty');
  const refreshCount=()=>{
    const all=[...rows.querySelectorAll('[data-node-meta-row]')],query=search.value.trim().toLocaleLowerCase();
    let visible=0;
    all.forEach(row=>{const matched=!query||[row.querySelector('[data-node-meta-key]').value,row.querySelector('[data-node-meta-value]').value].some(value=>value.toLocaleLowerCase().includes(query));row.hidden=!matched;if(matched)visible++});
    count.textContent=query?`${visible} / ${all.length} 项`:`${all.length} 项`;
    empty.hidden=visible!==0;
  };
  search.addEventListener('input',refreshCount);
  const addRow=(key='',value='')=>{
    const row=document.createElement('div');
    row.className='meta-row node-meta-editor-row';
    row.dataset.nodeMetaRow='';
    const valueField=action==='annotate'?`<textarea data-node-meta-value class="mini-area" placeholder="允许留空或输入多行内容">${e(value)}</textarea>`:`<input data-node-meta-value value="${e(value)}" placeholder="允许留空">`;
    row.innerHTML=`<label><span>键</span><input data-node-meta-key value="${e(key)}" placeholder="workload.example.com/type"></label><label><span>值</span>${valueField}</label><button type="button" class="danger" data-node-meta-remove aria-label="删除${e(key||title.slice(2))}">删除</button>`;
    row.querySelector('[data-node-meta-remove]').onclick=()=>{row.remove();refreshCount()};
    row.addEventListener('input',refreshCount);
    rows.append(row);refreshCount();
  };
  Object.entries(items).sort(([left],[right])=>left.localeCompare(right)).forEach(([key,value])=>addRow(key,value));
  overlay.querySelector('#nodeMetaAdd').onclick=()=>{search.value='';addRow();rows.lastElementChild?.querySelector('[data-node-meta-key]')?.focus()};
}
async function removeNodeMeta(btn,name,action,key){if(!confirm(`确认删除 ${key}？`))return;await runNode({name,action:action==='label'?'remove-label':'remove-annotate',key},action==='label'?'标签已删除':'注解已删除');btn.closest('.manage-modal')?.remove()}
function nodeTaint(name){let node=it('nodes').find(x=>x.metadata.name===name),taints=node?.spec.taints||[];modal('节点污点',`<div class="existing-meta"><div class="meta-title"><b>已有污点</b><span>${taints.length} 项</span></div><div class="meta-list">${taints.map(t=>`<div class="meta-row"><div><b>${e(t.key)}${t.value?'='+e(t.value):''}</b><span>${e(t.effect)}${t.timeAdded?' · '+e(t.timeAdded):''}</span></div><button type="button" class="danger" onclick="removeNodeTaint(this,'${e(name)}','${e(t.key)}','${e(t.effect||'')}')">删除</button></div>`).join('')||'<div class="empty-mounts compact">暂无污点</div>'}</div></div><div class="meta-add"><h4>新增或覆盖</h4><div class="form-grid"><label>键<input id="key" placeholder="例如 dedicated"></label><label>值<input id="value" placeholder="例如 platform"></label><label>Effect<select id="effect"><option>NoSchedule</option><option>PreferNoSchedule</option><option>NoExecute</option></select></label></div></div>`,m=>runNode({name,action:'taint',key:m.querySelector('#key').value,value:m.querySelector('#value').value,effect:m.querySelector('#effect').value},'节点污点已设置'),'保存污点')}
async function removeNodeTaint(btn,name,key,effect){if(!confirm(`确认删除污点 ${key}:${effect}？`))return;await runNode({name,action:'remove-taint',key,effect},'节点污点已删除');btn.closest('.manage-modal')?.remove()}
function nodeDrain(name){modal('Drain 节点',`<div class="danger-confirm"><b>将驱逐节点上的可驱逐 Pod</b><p>${e(name)} 会先暂停调度，并忽略 DaemonSet Pod。请确认业务已有足够副本。</p><label class="inline-check"><input id="empty" type="checkbox"> 同时删除使用 EmptyDir 的 Pod 数据</label></div>`,m=>runNode({name,action:'drain',deleteEmptyDir:m.querySelector('#empty').checked},'节点 Drain 已完成'),'确认 Drain')}

// K8M-inspired hierarchy: keep registered clusters and nodes as separate levels.
clusters=function(){
  const nodes=it('nodes'),pods=it('pods'),catalog=window.kubemanagerClusters?.()||[],connected=catalog.filter(x=>x.status==='connected').length;
  const clusterRows=catalog.map(cluster=>`<tr class="${cluster.id===currentClusterId?'current-cluster-row':''}"><td class="resource-name"><b><i class="cluster-live-dot ${cluster.status==='connected'?'':'offline'}"></i>${e(cluster.name)}</b><span>${e(cluster.environment||'未分组')} · ${e(cluster.id)}</span></td><td>${badge(cluster.status==='connected',cluster.status==='connected'?'已连接':'不可用')}</td><td>${e(cluster.context||'—')}</td><td>${cluster.readyNodes??0} / ${cluster.nodes??0} Ready</td><td>${e(cluster.source||'—')}</td><td>${cluster.lastSeen?e(new Date(cluster.lastSeen).toLocaleTimeString()):'—'}</td><td><div class="row-actions"><button ${cluster.id===currentClusterId?'disabled':''} onclick="kubemanagerSelectCluster('${e(cluster.id)}')">${cluster.id===currentClusterId?'当前集群':'切换'}</button></div></td></tr>`).join('');
  const nodeRows=nodes.map(n=>{let name=n.metadata.name,ready=(n.status.conditions||[]).some(c=>c.type==='Ready'&&c.status==='True'),labels=n.metadata.labels||{},taints=n.spec.taints||[],pc=pods.filter(p=>p.spec.nodeName===name).length,labelDetail=Object.entries(labels).map(([k,v])=>`${k}=${v}`).join('\n');return `<tr><td class="resource-name clickable-name" onclick="nodeDetail('${e(name)}')"><b>${e(name)}</b><span>${e(n.status.nodeInfo?.architecture)} · ${e(n.status.nodeInfo?.containerRuntimeVersion)}</span></td><td>${badge(ready,ready?(n.spec.unschedulable?'Ready · SchedulingDisabled':'Ready'):'NotReady')}</td><td>${e(labels['node-role.kubernetes.io/control-plane']!==undefined?'control-plane':'worker')}<br><small>${e(n.status.nodeInfo?.kubeletVersion)}</small></td><td><span class="badge info" title="${e(labelDetail)}">${Object.keys(labels).length} labels</span></td><td>${taints.length?taints.map(t=>`<span class="badge warning">${e(t.key)}:${e(t.effect)}</span>`).join(' '):'—'}</td><td>${pc}</td><td><div class="row-actions"><button onclick="nodeSchedule('${e(name)}',${!n.spec.unschedulable})">${n.spec.unschedulable?'恢复调度':'暂停调度'}</button><button onclick="nodeMeta('${e(name)}','label')">标签</button><button onclick="nodeMeta('${e(name)}','annotate')">注解</button><button onclick="nodeTaint('${e(name)}')">污点</button><button class="danger" onclick="nodeDrain('${e(name)}')">Drain</button></div></td></tr>`}).join('');
  return cards([['已注册集群',catalog.length],['连接正常',connected],['当前集群节点',nodes.length],['运行 Pods',pods.filter(x=>x.status?.phase==='Running').length]])+`<div class="cluster-page-tabs"><button class="on" data-cluster-pane="inventory">集群列表</button><button data-cluster-pane="nodes">节点管理</button></div><section data-cluster-panel="inventory"><article class="panel"><div class="panel-head"><div><h2>集群资产</h2><p>连接状态、运行环境与最近心跳</p></div><button class="action-btn" onclick="kubemanagerRefreshClusters().then(()=>module('clusters'))">刷新状态</button></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>集群</th><th>连接状态</th><th>Kubernetes 上下文</th><th>节点</th><th>凭据来源</th><th>最近心跳</th><th>操作</th></tr></thead><tbody>${clusterRows||'<tr><td colspan="7" class="empty-state">正在读取集群信息…</td></tr>'}</tbody></table></div></article></section><section data-cluster-panel="nodes" class="hidden"><article class="panel"><div class="panel-head"><div><h2>节点管理</h2><p>${e(catalog.find(x=>x.id===currentClusterId)?.name||currentClusterId)} · 调度、标签、注解、污点与维护操作</p></div></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>节点</th><th>状态</th><th>角色 / 版本</th><th>标签</th><th>污点</th><th>Pods</th><th>操作</th></tr></thead><tbody>${nodeRows}</tbody></table></div></article></section>`
};

document.addEventListener('click',event=>{
  const button=event.target.closest('[data-cluster-pane]');if(!button)return;
  document.querySelectorAll('[data-cluster-pane]').forEach(x=>x.classList.toggle('on',x===button));
  document.querySelectorAll('[data-cluster-panel]').forEach(x=>x.classList.toggle('hidden',x.dataset.clusterPanel!==button.dataset.clusterPane));
});
