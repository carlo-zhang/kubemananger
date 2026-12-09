(() => {
  let attentionState={clusterId:'',clusterName:'',nodes:[],events:[],updatedAt:0};
  const parsePercent=value=>Number(String(value||'').replace('%',''))||0;
  const eventTime=item=>new Date(item.series?.lastObservedTime||item.lastTimestamp||item.eventTime||item.metadata?.creationTimestamp||0).getTime()||0;
  const relativeTime=value=>{
    const delta=Math.max(0,Date.now()-value),minutes=Math.floor(delta/60000);
    if(minutes<1)return '刚刚';
    if(minutes<60)return `${minutes} 分钟前`;
    const hours=Math.floor(minutes/60);if(hours<24)return `${hours} 小时前`;
    const days=Math.floor(hours/24);return `${days} 天前`;
  };
  const setMetric=(card,value,detail)=>{if(!card)return;card.querySelector('strong').innerHTML=e(value);card.querySelector('small').textContent=detail};
  const currentClusterName=()=>window.kubemanagerClusters?.().find(cluster=>cluster.id===currentClusterId)?.name||currentClusterId;
  const nodeReadyDetail=node=>{
    const condition=(node.status?.conditions||[]).find(item=>item.type==='Ready');
    if(!condition)return '节点没有上报 Ready Condition';
    return [condition.reason,condition.message].filter(Boolean).join(' · ')||`Ready=${condition.status||'Unknown'}`;
  };
  const attentionCount=()=>attentionState.nodes.length+attentionState.events.length;
  function configureAttentionTrigger(enabled){
    const online=document.querySelector('.online');if(!online)return;
    online.classList.toggle('attention-trigger',enabled);
    if(enabled){
      online.setAttribute('role','button');online.tabIndex=0;
      online.setAttribute('aria-label',`查看 ${attentionCount()} 项需要关注的资源`);
      online.onclick=()=>openOverviewAttention();
      online.onkeydown=event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openOverviewAttention()}};
    }else{
      online.removeAttribute('role');online.removeAttribute('aria-label');online.removeAttribute('tabindex');
      online.onclick=null;online.onkeydown=null;
    }
  }
  function jumpToAttentionEvents(item){
    document.querySelector('.attention-detail-overlay')?.remove();
    module('events');
    requestAnimationFrame(()=>{
      const search=document.querySelector('#eventSearch');if(!search)return;
      search.value=item?.involvedObject?.name||item?.reason||'';
      search.dispatchEvent(new Event('input',{bubbles:true}));
    });
  }
  function jumpToAttentionNodes(){
    document.querySelector('.attention-detail-overlay')?.remove();
    module('clusters');
    requestAnimationFrame(()=>document.querySelector('[data-cluster-pane="nodes"]')?.click());
  }
  window.openOverviewAttention=function(){
    if(!attentionCount()||attentionState.clusterId!==currentClusterId)return;
    document.querySelector('.attention-detail-overlay')?.remove();
    const overlay=document.createElement('div'),updated=attentionState.updatedAt?new Date(attentionState.updatedAt).toLocaleTimeString():'—';
    overlay.className='manage-modal attention-detail-overlay';
    overlay.setAttribute('role','dialog');overlay.setAttribute('aria-modal','true');overlay.setAttribute('aria-label','需要关注的资源');
    const nodeItems=attentionState.nodes.map(node=>`<article class="attention-item attention-node-item"><div class="attention-item-icon">⬡</div><div class="attention-item-copy"><b>节点 ${e(node.metadata?.name||'未知')} 未就绪</b><span>Node · 集群级资源</span><p>${e(nodeReadyDetail(node))}</p></div><button class="action-btn" type="button" data-attention-node="${e(node.metadata?.name||'')}">查看节点</button></article>`).join('');
    const eventItems=attentionState.events.map((item,index)=>{const time=eventTime(item),kind=item.involvedObject?.kind||'资源',name=item.involvedObject?.name||'未知',namespace=item.metadata?.namespace||'集群级';return `<details class="attention-item attention-event-item" ${index===0?'open':''}><summary><span class="attention-item-icon">!</span><span class="attention-item-copy"><b>${e(item.reason||'Warning')}</b><span>${e(namespace)} · ${e(kind)}/${e(name)} · ${time?e(relativeTime(time)):'时间未知'}</span></span><i>⌄</i></summary><div class="attention-event-body"><p>${e(item.message||'该事件没有提供详细消息')}</p><div><button class="action-btn" type="button" data-attention-event="${index}">在事件中心查看</button><button class="action-btn" type="button" data-attention-diagnose="${index}">诊断关联资源</button></div></div></details>`}).join('');
    overlay.innerHTML=`<div class="manage-card attention-detail-card"><div class="manage-head"><div><h2>${attentionCount()} 项资源需要关注</h2><p>${e(attentionState.clusterName)} · 最近同步 ${e(updated)}</p></div><button class="close" type="button" aria-label="关闭">×</button></div><div class="attention-summary"><div><span>当前集群</span><b>${e(attentionState.clusterName)}</b></div><div><span>未就绪节点</span><b>${attentionState.nodes.length}</b></div><div><span>近 30 分钟 Warning</span><b>${attentionState.events.length}</b></div></div><div class="attention-list">${nodeItems}${eventItems}</div><div class="form-footer attention-footer">${attentionState.nodes.length?'<button class="action-btn" type="button" data-attention-nodes>打开节点管理</button>':''}${attentionState.events.length?'<button class="action-btn primary-action" type="button" data-attention-events>打开事件中心</button>':''}</div></div>`;
    document.body.append(overlay);
    const close=()=>overlay.remove();
    overlay.querySelector('.close').onclick=close;
    overlay.addEventListener('mousedown',event=>{if(event.target===overlay)close()});
    overlay.querySelectorAll('[data-attention-node]').forEach(button=>button.onclick=()=>{const name=button.dataset.attentionNode;close();nodeDetail(name)});
    overlay.querySelector('[data-attention-nodes]')?.addEventListener('click',jumpToAttentionNodes);
    overlay.querySelector('[data-attention-events]')?.addEventListener('click',()=>jumpToAttentionEvents(null));
    overlay.querySelectorAll('[data-attention-event]').forEach(button=>button.onclick=()=>jumpToAttentionEvents(attentionState.events[Number(button.dataset.attentionEvent)]));
    overlay.querySelectorAll('[data-attention-diagnose]').forEach(button=>button.onclick=()=>{const item=attentionState.events[Number(button.dataset.attentionDiagnose)];if(!item)return;const kind=item.involvedObject?.kind||'',name=item.involvedObject?.name||'',namespace=item.metadata?.namespace||'';close();resourceDescribe(kind.toLowerCase(),namespace,name)});
    overlay.querySelector('.close')?.focus({preventScroll:true});
  };
  window.addEventListener('kubemanager:clusterchange',()=>{
    attentionState={clusterId:'',clusterName:'',nodes:[],events:[],updatedAt:0};
    configureAttentionTrigger(false);
    document.querySelector('.attention-detail-overlay')?.remove();
  });
  overview=function(){
    const nodes=it('nodes'),pods=it('pods'),deployments=it('deployments'),statefulsets=it('statefulsets'),daemonsets=it('daemonsets');
    const readyNodes=nodes.filter(node=>(node.status?.conditions||[]).some(condition=>condition.type==='Ready'&&condition.status==='True'));
    const runningPods=pods.filter(pod=>pod.status?.phase==='Running');
    const cards=$$('.metrics article');
    setMetric(cards[0],1,'当前连接集群');
    setMetric(cards[1],nodes.length,`${readyNodes.length} Ready · ${nodes.length-readyNodes.length} NotReady`);
    setMetric(cards[2],deployments.length+statefulsets.length+daemonsets.length,`${deployments.length} Deployment · ${statefulsets.length} StatefulSet · ${daemonsets.length} DaemonSet`);
    setMetric(cards[3],pods.length,`${runningPods.length} Running · ${pods.length-runningPods.length} 其他状态`);
    cards[0].querySelector('.metric-copy>span').textContent='集群';
    cards[1].querySelector('.metric-copy>span').textContent='节点';
    cards[2].querySelector('.metric-copy>span').textContent='工作负载';
    cards[3].querySelector('.metric-copy>span').textContent='Pods';
    cards[2].querySelector('.ring')?.remove();cards[3].querySelector('.ring')?.remove();
    document.querySelector('.page-head>div>p').textContent='当前集群的实时资源、工作负载与事件状态';
    document.querySelector('.resource .panel-head h2').textContent='当前资源使用';
    document.querySelector('.resource .panel-head p').textContent='数据来源：metrics-server';
    document.querySelector('.resource .seg')?.classList.add('hidden');
    document.querySelector('.resource .chart-wrap').classList.add('hidden');
    document.querySelector('.cluster-panel .panel-head p').textContent=`${nodes.length} 个节点 · ${readyNodes.length} Ready`;
    document.querySelector('.alerts .panel-head>button')?.remove();
    $('#clusterRows').innerHTML=nodes.map(node=>{const ready=(node.status?.conditions||[]).some(condition=>condition.type==='Ready'&&condition.status==='True'),nodePods=pods.filter(pod=>pod.spec.nodeName===node.metadata.name);return `<tr><td><button class="cluster-name clickable-node" type="button" onclick="nodeDetail('${e(node.metadata.name)}')"><span class="cube">⬡</span>${e(node.metadata.name)}</button></td><td>${badge(ready,ready?'Ready':'NotReady')}</td><td>${e(node.metadata.labels?.['node-role.kubernetes.io/control-plane']!==undefined?'control-plane':'worker')}</td><td>${e(node.status.nodeInfo?.kubeletVersion||'—')}</td><td>${node.spec.unschedulable?'暂停调度':'可调度'}</td><td>${e(node.status.nodeInfo?.architecture||'—')}</td><td>${e(node.status.nodeInfo?.containerRuntimeVersion||'—')}</td><td>${nodePods.length}</td><td></td></tr>`}).join('');
    const headers=['节点','状态','角色','版本','调度','架构','容器运行时','Pods',''];$$('.cluster-panel th').forEach((th,index)=>th.textContent=headers[index]||'');
    $('#syncTime').textContent=new Date().toLocaleTimeString();
    loadOverviewHealth(nodes,readyNodes);
  };
  async function loadOverviewHealth(nodes,readyNodes){
    const online=document.querySelector('.online'),statusStrip=document.querySelector('.status-strip');
    try{
      const warningData=await api('/api/events'),allWarnings=(warningData.items||[]).filter(item=>item.type==='Warning').slice().sort((a,b)=>eventTime(b)-eventTime(a)),cutoff=Date.now()-30*60*1000,recentWarnings=allWarnings.filter(item=>eventTime(item)>=cutoff),warnings=allWarnings.slice(0,10);
      const notReady=Math.max(0,nodes.length-readyNodes.length),issueCount=notReady+recentWarnings.length,healthy=issueCount===0;
      attentionState={clusterId:currentClusterId,clusterName:currentClusterName(),nodes:nodes.filter(node=>!readyNodes.includes(node)),events:recentWarnings,updatedAt:Date.now()};
      online.dataset.healthLabel=healthy?'集群运行正常':`${issueCount} 项需关注`;
      online.innerHTML=healthy?'<i></i>':`<i></i>${issueCount} 项需关注`;
      online.classList.remove('loading');
      online.classList.toggle('warning',!healthy);
      configureAttentionTrigger(!healthy);
      statusStrip.querySelector('b').textContent=healthy?'平台运行正常':'平台需要关注';
      statusStrip.querySelector('span').textContent=healthy?'节点与核心资源状态正常':`${notReady} 个节点未就绪 · 近 30 分钟 ${recentWarnings.length} 条 Warning`;
      statusStrip.classList.toggle('warning',!healthy);
      const list=$('#alertList');
      list.classList.remove('empty-state');
      list.innerHTML=warnings.length?warnings.map(item=>{const time=eventTime(item),recent=time>=cutoff,first=item.firstTimestamp||item.metadata?.creationTimestamp,last=item.lastTimestamp||item.eventTime||item.series?.lastObservedTime||item.metadata?.creationTimestamp,namespace=item.metadata?.namespace||'集群级',kind=item.involvedObject?.kind||'资源',name=item.involvedObject?.name||'未知',count=item.count||item.series?.count||1,tooltip=[`原因：${item.reason||'Warning'}`,`资源：${kind}/${name}`,`命名空间：${namespace}`,`次数：${count}`,`首次：${first?new Date(first).toLocaleString():'—'}`,`最近：${last?new Date(last).toLocaleString():'—'}`,`消息：${item.message||'—'}`].join('\n');return `<div class="alert-row ${recent?'recent':'history'}" role="button" tabindex="0" data-event-search="${e(name||item.reason||'')}" title="${e(tooltip)}"><div class="alert-ico">!</div><div><b>${e(item.reason||'Warning')}<em>${recent?'近期':'历史'}</em></b><span>${e(kind)}/${e(name)} · ${e(namespace)}</span></div><time>${time?relativeTime(time):'—'}</time></div>`}).join(''):'<div class="empty-state">暂无 Warning Events</div>';
    }catch(cause){attentionState={clusterId:'',clusterName:'',nodes:[],events:[],updatedAt:0};configureAttentionTrigger(false);online.dataset.healthLabel='集群状态未知';online.innerHTML='<i></i>';online.classList.remove('loading');online.classList.add('warning');statusStrip.querySelector('b').textContent='状态读取失败';statusStrip.querySelector('span').textContent='请检查 Kubernetes API 连接';$('#alertList').innerHTML=`<div class="empty-state">事件读取失败：${e(cause.message)}</div>`}
    const legends=$$('.legend span b');if(legends[0])legends[0].textContent='不可用';if(legends[1])legends[1].textContent='不可用';
    let metrics=[];try{const current=await window.loadMetricsSnapshot?.();metrics=nodes.map(node=>{const row=current?.nodes?.get(node.metadata.name);return row?{cpu:parsePercent(row.cpuPercent),memory:parsePercent(row.memoryPercent)}:null})}catch(_){metrics=[]}
    const running=it('pods').filter(pod=>pod.status?.phase==='Running').length,total=it('pods').length;
    if(legends[2])legends[2].textContent=`${total?Math.round(running/total*100):0}%`;
    const valid=metrics.filter(Boolean);if(valid.length){const cpu=Math.round(valid.reduce((sum,row)=>sum+row.cpu,0)/valid.length),memory=Math.round(valid.reduce((sum,row)=>sum+row.memory,0)/valid.length);if(legends[0])legends[0].textContent=`${cpu}%`;if(legends[1])legends[1].textContent=`${memory}%`}
  }
})();
