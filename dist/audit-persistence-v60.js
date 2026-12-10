(() => {
  const initialState = scope => ({scope,q:'',ip:'',resource:'',operation:'',page:1,pageSize:10,total:0,items:[],storage:'temporary',retentionDays:90,backRetentionDays:30,shellCommandAudit:false});
  let auditState=initialState('active'), archiveState=initialState('back'), archiveModal=null;
  const operationLabels={
    'auth.login':'登录','auth.logout':'退出','resource.apply':'应用资源','resource.create-or-action':'创建 / 操作','resource.update':'更新资源','resource.delete':'删除资源',
    'workload.image.update':'修改镜像','workload.scale':'副本伸缩','workload.rollout':'发布 / 重启','workload.state':'启动 / 停止','platform-user.manage':'用户管理',
    'platform-user.create':'创建用户','platform-user.update':'更新用户','platform-user.delete':'删除用户','platform-user.password.reset':'重置用户密码',
    'platform-user.unlock':'解除用户锁定','platform-user.totp.reset':'重置用户二次认证','platform-user.permission':'更新用户授权','platform-user.permission.update':'更新用户授权',
    'platform-group.create':'创建用户组','platform-group.update':'更新用户组','platform-group.delete':'删除用户组','platform-group.manage':'用户组管理',
    'platform-rbac-template.manage':'管理集群角色模板','platform-rbac-binding.create':'绑定 Kubernetes 权限','platform-rbac-binding.delete':'解绑 Kubernetes 权限',
    'platform-security.update':'更新安全策略','node.manage':'节点管理','helm.manage':'Helm 管理','port-forward.manage':'端口转发',
    'platform-user.security':'用户安全操作','cluster.manage':'集群管理','rbac.manage':'RBAC 管理','helm.repository':'Helm 仓库','container.exec':'容器命令',
    'container.file':'容器文件','container.shell.open':'容器 Shell 开始','container.shell.close':'容器 Shell 结束','cluster.shell.open':'集群控制台开始',
    'cluster.shell.close':'集群控制台结束','cluster.shell.command':'集群控制台命令','audit.export':'导出审计','audit.clear':'清理审计','audit.settings.update':'审计策略更新'
  };
  const labelOperation=value=>operationLabels[value]||value||'—';
  const resourceKindLabels={platformuser:'用户',platformusergroup:'用户组',platformuserpermission:'用户授权',kubernetesroletemplate:'集群角色模板',kubernetesrolebinding:'Kubernetes 权限绑定',platformsecurity:'安全策略',auditsettings:'审计策略',node:'节点',service:'服务',workload:'工作负载',deployment:'Deployment',statefulset:'StatefulSet',daemonset:'DaemonSet',pod:'Pod',configmap:'ConfigMap',secret:'Secret',namespace:'命名空间',cluster:'集群'};
  const roleLabels={admin:'平台管理员',editor:'可写用户',viewer:'只读用户'};
  const categoryFor=item=>{
    const operation=String(item.Operation||'');
    if(operation.startsWith('platform-user.')||operation.startsWith('platform-security.')||operation.startsWith('platform-rbac-'))return '用户与权限';
    if(operation.startsWith('workload.'))return '工作负载';
    if(operation.startsWith('auth.'))return '登录与会话';
    if(operation.startsWith('audit.'))return '审计管理';
    if(operation.startsWith('helm.'))return 'Helm';
    if(operation.startsWith('container.')||operation.startsWith('cluster.shell'))return '终端与文件';
    if(operation.startsWith('node.')||operation.startsWith('cluster.'))return '集群与节点';
    return '资源管理';
  };
  function actionFor(item){
    const operation=String(item.Operation||''),method=String(item.Method||'').toUpperCase(),path=String(item.Path||'');
    if(operation==='platform-user.manage')return method==='POST'?'创建用户':method==='DELETE'?'删除用户':method==='PUT'||method==='PATCH'?'更新用户':'用户管理';
    if(operation==='platform-user.security')return path.endsWith('/reset-password')?'重置用户密码':path.endsWith('/reset-totp')?'重置用户二次认证':path.endsWith('/unlock')?'解除用户锁定':'用户安全操作';
    if(operation==='resource.create-or-action'&&String(item.ResourceKind||'').toLowerCase()==='platformuser')return '创建用户';
    return labelOperation(operation);
  }
  function targetFor(item){
    const rawKind=String(item.ResourceKind||'').trim(),kind=resourceKindLabels[rawKind.toLowerCase()]||rawKind,name=String(item.ResourceName||'').trim();
    if(kind&&name)return `${kind} · ${name}`;
    return name||kind||'平台';
  }
  function resultFor(item){
    const status=Number(item.Status)||0,ok=status>0&&status<400;
    if(ok&&status===201)return {ok:true,label:'成功创建',detail:`HTTP ${status}`};
    if(ok&&status===204)return {ok:true,label:'操作成功',detail:'无返回内容'};
    if(ok)return {ok:true,label:'操作成功',detail:status?`HTTP ${status}`:'成功'};
    return {ok:false,label:'操作失败',detail:status?`HTTP ${status}`:'未返回状态'};
  }

  const auditView=()=>`<section data-admin-pane="audit" class="hidden">${filterBar('audit')}<article class="panel"><div class="table-wrap"><table class="resource-table audit-table"><thead><tr><th>时间</th><th>用户 / 来源</th><th>操作类型</th><th>目标资源</th><th>集群 / 命名空间</th><th>结果</th><th>耗时</th><th>操作</th></tr></thead><tbody id="auditRows"><tr><td colspan="8" class="empty-state">正在读取审计记录…</td></tr></tbody></table></div><div class="pagination" id="auditPagination"></div></article></section>`;
  function filterBar(prefix){
    const archive=prefix==='archiveAudit';
    return `<div class="module-filterbar audit-commandbar"><details class="audit-filter-popover"><summary><span>筛选条件</span><b id="${prefix}FilterCount"></b></summary><div class="audit-filter-panel"><label class="resource-search"><span>模糊检索</span><input id="${prefix}Search" placeholder="用户、API、资源或详情"></label><label class="resource-filter"><span>来源 IP</span><input id="${prefix}IP" placeholder="例如 10.0.0"></label><label class="resource-filter"><span>资源</span><input id="${prefix}Resource" placeholder="类型、名称或命名空间"></label><label class="resource-filter"><span>操作</span><input id="${prefix}Operation" list="${prefix}Operations" placeholder="例如 workload"></label><datalist id="${prefix}Operations">${Object.entries(operationLabels).map(([value,label])=>`<option value="${e(value)}">${e(label)}</option>`).join('')}</datalist><label class="resource-filter compact"><span>每页</span><select id="${prefix}PageSize">${[10,20,50,100].map(size=>`<option value="${size}" ${size===10?'selected':''}>${size}</option>`).join('')}</select></label><div class="audit-filter-actions"><button class="action-btn" type="button" data-audit-filter-clear="${prefix}">清空条件</button><button class="action-btn primary-action" type="button" data-audit-filter-apply="${prefix}">应用筛选</button></div></div></details><div class="audit-command-actions"><button class="action-btn" id="${prefix}Refresh" type="button">刷新</button>${archive?'':`<button class="action-btn" id="auditExport" type="button">导出 CSV</button>`}</div></div>`;
  }

  function updateFilterCount(prefix,state){
    const node=document.querySelector(`#${prefix}FilterCount`);if(!node)return;
    const count=['q','ip','resource','operation'].filter(key=>String(state[key]||'').trim()).length;
    node.textContent=count?`${count} 项`:'全部';node.classList.toggle('active',count>0);
  }

  const adminViewV60=adminView;
  adminView=function(){
    return adminViewV60().replace(/data-admin-tab="status">平台状态/g,'data-admin-tab="status">关于平台').replace(/<section data-admin-pane="audit"[\s\S]*?<\/section>/,auditView());
  };

  function params(state,exporting=false){
    const values={scope:state.scope,q:state.q,ip:state.ip,resource:state.resource,operation:state.operation,page:String(state.page),pageSize:String(state.pageSize)};
    const query=new URLSearchParams();Object.entries(values).forEach(([key,value])=>{if(value)query.set(key,value)});
    if(exporting){query.delete('page');query.delete('pageSize')}return query;
  }

  async function loadState(state,body){
    if(body)body.innerHTML='<tr><td colspan="8" class="empty-state">正在读取审计记录…</td></tr>';
    const result=await api(`/api/audit?${params(state)}`);
    Object.assign(state,result,{items:result.items||[]});
    return state;
  }

  window.loadPersistentAudit=async function(){
    const body=document.querySelector('#auditRows');if(!body)return;
    try{await loadState(auditState,body);renderAudit()}catch(cause){body.innerHTML=`<tr><td colspan="8" class="empty-state">审计读取失败：${e(cause.message)}</td></tr>`}
  };

  function auditRow(item,index,prefix='audit'){
    const result=resultFor(item),scope=[item.Cluster,item.Namespace].filter(Boolean).join(' / ')||'—';
    return `<tr><td>${e(new Date(item.Time).toLocaleString())}${item.ArchivedAt?`<small>归档 ${e(new Date(item.ArchivedAt).toLocaleString())}</small>`:''}</td><td><b>${e(item.Actor||'系统')}</b><small>${e(roleLabels[item.Role]||item.Role||'系统操作')} · ${e(item.SourceIP||'—')}</small></td><td><span class="audit-operation">${e(actionFor(item))}</span><small>${e(categoryFor(item))}</small></td><td><b>${e(targetFor(item))}</b></td><td>${e(scope)}</td><td>${result.ok?`<span class="state">${e(result.label)}</span>`:`<span class="state warn">${e(result.label)}</span>`}</td><td>${e(item.DurationMS)} ms</td><td><button class="action-btn audit-detail-button" type="button" data-audit-detail="${prefix}:${index}">查看详情</button></td></tr>`;
  }

  window.renderAudit=function(){
    const body=document.querySelector('#auditRows');if(!body)return;
    const storage=document.querySelector('#auditStorageState'),retention=document.querySelector('#auditRetentionText');
    if(storage){const persistent=auditState.storage==='database';storage.textContent=persistent?'数据库持久化':auditState.storage==='database-degraded'?'数据库降级 · 临时缓存':'临时保留';storage.className=persistent?'persistent':'temporary'}
    if(retention)retention.textContent=`当前记录保留 ${auditState.retentionDays} 天；归档记录保留 ${auditState.backRetentionDays} 天`;
    body.innerHTML=auditState.items.map((item,index)=>auditRow(item,index)).join('')||'<tr><td colspan="8" class="empty-state">没有匹配的审计记录</td></tr>';
    updateFilterCount('audit',auditState);
    renderPagination(document.querySelector('#auditPagination'),auditState,'auditPageChange');
  };

  function renderPagination(node,state,handler){
    if(!node)return;const pages=Math.max(1,Math.ceil((state.total||0)/state.pageSize));
    const start=Math.max(1,Math.min(state.page-2,pages-4)),end=Math.min(pages,start+4),numbers=[];
    for(let page=start;page<=end;page++)numbers.push(`<button type="button" class="${page===state.page?'on':''}" ${page===state.page?'aria-current="page"':''} onclick="${handler}(${page-state.page})">${page}</button>`);
    node.innerHTML=`<span>共 ${state.total||0} 条 · 每页 ${state.pageSize} 条</span><button type="button" title="首页" ${state.page<=1?'disabled':''} onclick="${handler}(${1-state.page})">«</button><button type="button" ${state.page<=1?'disabled':''} onclick="${handler}(-1)">上一页</button><div class="pagination-pages">${numbers.join('')}</div><button type="button" ${state.page>=pages?'disabled':''} onclick="${handler}(1)">下一页</button><button type="button" title="末页" ${state.page>=pages?'disabled':''} onclick="${handler}(${pages-state.page})">»</button>`;
  }
  window.auditPageChange=offset=>{auditState.page=Math.max(1,auditState.page+offset);loadPersistentAudit()};

  function openDetail(item){
    if(!item)return;const modal=document.createElement('div');modal.className='manage-modal';
    const action=actionFor(item),target=targetFor(item),result=resultFor(item),actor=item.Actor||'系统',time=new Date(item.Time).toLocaleString();
    const primary=[['操作时间',time],['操作者',actor],['用户角色',roleLabels[item.Role]||item.Role||'系统操作'],['来源地址',item.SourceIP||'—'],['目标集群',item.Cluster||'—'],['命名空间',item.Namespace||'不涉及'],['执行耗时',`${item.DurationMS} ms`]];
    const technical=[['记录 ID',item.ID],['内部操作代码',item.Operation||'—'],['HTTP 请求',`${item.Method||'—'} ${item.Path||'—'}`],['资源类型',item.ResourceKind||'—'],['资源名称',item.ResourceName||'—'],['用户 ID',item.ActorID||'—'],['请求详情',item.Details||'—'],['User-Agent',item.UserAgent||'—'],['归档时间',item.ArchivedAt?new Date(item.ArchivedAt).toLocaleString():'未归档']];
    modal.innerHTML=`<div class="manage-card audit-detail-card"><div class="manage-head"><div><h2>${e(action)}</h2><p>${e(target)}</p></div><button class="close" type="button">×</button></div><section class="audit-human-summary ${result.ok?'success':'failed'}"><div class="audit-summary-icon">${result.ok?'✓':'!'}</div><div><span>操作摘要</span><h3><b>${e(actor)}</b> ${e(action)} <b>${e(target)}</b></h3><p>${e(time)} · ${e(result.label)} · ${e(result.detail)}</p></div></section><div class="audit-detail-overview"><article><span>操作</span><b>${e(action)}</b></article><article><span>操作对象</span><b>${e(target)}</b></article><article><span>执行结果</span><b class="${result.ok?'ok':'error'}">${e(result.label)}</b></article></div><div class="detail-lines audit-detail-lines audit-primary-lines">${primary.map(([label,value])=>`<div><span>${e(label)}</span><b>${e(String(value))}</b></div>`).join('')}</div><details class="audit-technical-details"><summary>技术信息</summary><div class="detail-lines audit-detail-lines">${technical.map(([label,value])=>`<div><span>${e(label)}</span><b>${e(String(value))}</b></div>`).join('')}</div></details><div class="form-footer"><button class="action-btn primary-action close" type="button">关闭</button></div></div>`;
    document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};
  }

  function ensureAuditManagement(){
    if(window.kubemanagerCurrentUser?.role!=='admin')return;
    const grid=document.querySelector('[data-admin-pane="status"] .admin-grid');if(!grid||grid.querySelector('#auditPolicyCard'))return;
    const card=document.createElement('article');card.id='auditPolicyCard';card.className='panel audit-policy-card';
    card.innerHTML=`<div class="panel-head"><div><h2>审计策略与归档</h2><p>数据库持久化、自动保留与追溯查询</p></div><span id="auditPolicyStorage" class="badge info">读取中</span></div><div id="auditPolicyDetails" class="detail-lines"><div><span>当前审计</span><b>读取中…</b></div></div><div class="management-actions"><button class="action-btn" id="auditPolicyEdit" type="button">保留策略</button><button class="action-btn" id="auditArchiveOpen" type="button">查看归档审计</button><button class="action-btn danger" id="auditClear" type="button">清理当前审计</button></div>`;grid.append(card);
    card.querySelector('#auditPolicyEdit').onclick=openPolicyEditor;card.querySelector('#auditArchiveOpen').onclick=openArchive;card.querySelector('#auditClear').onclick=openAuditClear;loadAuditPolicyCard();
  }

  async function loadAuditPolicyCard(){
    const details=document.querySelector('#auditPolicyDetails'),storage=document.querySelector('#auditPolicyStorage');if(!details)return;
    try{const policy=await api('/api/audit/settings');auditState.retentionDays=policy.retentionDays;auditState.backRetentionDays=policy.backRetentionDays;auditState.shellCommandAudit=Boolean(policy.shellCommandAudit);if(storage){storage.textContent=policy.storage==='database'?'数据库持久化':'临时保留';storage.className=`badge ${policy.storage==='database'?'ok':'warning'}`}details.innerHTML=`<div><span>当前审计保留</span><b>${e(policy.retentionDays)} 天</b></div><div><span>归档审计保留</span><b>${e(policy.backRetentionDays)} 天</b></div><div><span>控制台命令审计</span><b>${policy.shellCommandAudit?'已开启':'未开启'}</b></div><div><span>维护方式</span><b>启动时检查 · 每 6 小时清理</b></div>`}catch(cause){details.innerHTML=`<div><span>读取失败</span><b>${e(cause.message)}</b></div>`}
  }

  function openPolicyEditor(){
    const modal=document.createElement('div');modal.className='manage-modal';modal.innerHTML=`<div class="manage-card audit-policy-editor"><div class="manage-head"><div><h2>审计保留策略</h2><p>控制审计留存与集群控制台命令记录</p></div><button class="close" type="button">×</button></div><div class="form-grid"><label>当前审计保留（天）<input id="auditRetentionDays" type="number" min="1" max="3650" value="${e(auditState.retentionDays)}"></label><label>归档审计保留（天）<input id="auditBackRetentionDays" type="number" min="1" max="3650" value="${e(auditState.backRetentionDays)}"></label><label class="inline-check full"><input id="auditShellCommandAudit" type="checkbox" ${auditState.shellCommandAudit?'checked':''}> 记录集群控制台执行的命令</label></div><div class="immutable-note">默认只记录控制台的打开与关闭。开启后会按回车提交的命令写入审计，密码、Token、Secret 等敏感参数会隐藏。</div><div id="auditPolicyError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action" id="auditPolicySave" type="button">保存策略</button></div></div>`;document.body.append(modal);const close=()=>modal.remove();modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};modal.querySelector('#auditPolicySave').onclick=async()=>{const button=modal.querySelector('#auditPolicySave'),error=modal.querySelector('#auditPolicyError'),retentionDays=Number(modal.querySelector('#auditRetentionDays').value),backRetentionDays=Number(modal.querySelector('#auditBackRetentionDays').value),shellCommandAudit=modal.querySelector('#auditShellCommandAudit').checked;if(!Number.isInteger(retentionDays)||!Number.isInteger(backRetentionDays)||retentionDays<1||backRetentionDays<1||retentionDays>3650||backRetentionDays>3650){error.textContent='保留时间需为 1-3650 天';error.classList.remove('hidden');return}button.disabled=true;try{await api('/api/audit/settings',{method:'PUT',body:JSON.stringify({retentionDays,backRetentionDays,shellCommandAudit})});auditState.retentionDays=retentionDays;auditState.backRetentionDays=backRetentionDays;auditState.shellCommandAudit=shellCommandAudit;close();await loadAuditPolicyCard();toast('审计策略已更新')}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false}};
  }

  async function loadArchive(){
    const body=archiveModal?.querySelector('#archiveAuditRows');if(!body)return;
    try{await loadState(archiveState,body);body.innerHTML=archiveState.items.map((item,index)=>auditRow(item,index,'archive')).join('')||'<tr><td colspan="8" class="empty-state">没有匹配的归档审计</td></tr>';updateFilterCount('archiveAudit',archiveState);renderPagination(archiveModal.querySelector('#archiveAuditPagination'),archiveState,'archiveAuditPageChange')}catch(cause){body.innerHTML=`<tr><td colspan="8" class="empty-state">归档读取失败：${e(cause.message)}</td></tr>`}
  }
  function openArchive(){
    if(archiveModal?.isConnected)return;archiveState=initialState('back');archiveModal=document.createElement('div');archiveModal.className='manage-modal archive-audit-modal';archiveModal.innerHTML=`<div class="manage-card archive-audit-card"><div class="manage-head"><div><h2>归档审计</h2><p>已清理或超过当前保留期的审计记录</p></div><button class="close" type="button">×</button></div>${filterBar('archiveAudit')}<div class="table-wrap"><table class="resource-table audit-table"><thead><tr><th>时间</th><th>用户 / 来源</th><th>操作类型</th><th>目标资源</th><th>集群 / 命名空间</th><th>结果</th><th>耗时</th><th>操作</th></tr></thead><tbody id="archiveAuditRows"><tr><td colspan="8" class="empty-state">正在读取归档审计…</td></tr></tbody></table></div><div class="pagination" id="archiveAuditPagination"></div><div class="form-footer"><button class="action-btn" id="archiveAuditExport" type="button">导出归档 CSV</button><button class="action-btn primary-action close" type="button">关闭</button></div></div>`;document.body.append(archiveModal);const close=()=>{archiveModal.remove();archiveModal=null};archiveModal.querySelectorAll('.close').forEach(button=>button.onclick=close);archiveModal.onclick=event=>{if(event.target===archiveModal)close()};archiveModal.querySelector('#archiveAuditRefresh').onclick=loadArchive;archiveModal.querySelector('#archiveAuditExport').onclick=()=>location.href=`/api/audit/export?${params(archiveState,true)}`;archiveModal.querySelector('#archiveAuditPageSize').onchange=event=>{archiveState.pageSize=Number(event.target.value)||10;archiveState.page=1};['Search','IP','Resource','Operation'].forEach(suffix=>{archiveModal.querySelector(`#archiveAudit${suffix}`).oninput=event=>{const key={Search:'q',IP:'ip',Resource:'resource',Operation:'operation'}[suffix];archiveState[key]=event.target.value;archiveState.page=1;updateFilterCount('archiveAudit',archiveState)}});loadArchive();
  }
  window.archiveAuditPageChange=offset=>{archiveState.page=Math.max(1,archiveState.page+offset);loadArchive()};

  function openAuditClear(){
    const modal=document.createElement('div');modal.className='manage-modal';modal.innerHTML=`<div class="manage-card audit-clear-card"><div class="manage-head"><div><h2>清理当前审计</h2><p>当前记录将转移到归档表，并继续保留 ${e(auditState.backRetentionDays)} 天。</p></div><button class="close" type="button">×</button></div><div class="platform-user-delete-warning"><b>操作本身会写入新的审计记录</b><span>输入 <code>清理审计</code> 确认；归档记录仍可从“关于平台”查询和导出。</span></div><label>确认文字<input id="auditClearConfirm" autocomplete="off" placeholder="清理审计"></label><div id="auditClearError" class="form-error hidden"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn danger" id="auditClearSubmit" type="button" disabled>清理并归档</button></div></div>`;document.body.append(modal);const close=()=>modal.remove(),input=modal.querySelector('#auditClearConfirm'),submit=modal.querySelector('#auditClearSubmit');modal.querySelectorAll('.close').forEach(button=>button.onclick=close);modal.onclick=event=>{if(event.target===modal)close()};input.oninput=()=>submit.disabled=input.value!=='清理审计';submit.onclick=async()=>{submit.disabled=true;try{const result=await api('/api/audit/clear',{method:'POST',body:'{}'});close();auditState.page=1;await Promise.allSettled([loadPersistentAudit(),loadAuditPolicyCard()]);toast(`已归档 ${result.archived||0} 条审计记录`)}catch(cause){const error=modal.querySelector('#auditClearError');error.textContent=cause.message;error.classList.remove('hidden');submit.disabled=false}};setTimeout(()=>input.focus(),0);
  }

  function applyFilter(prefix,state,load){state.page=1;load();document.querySelector(`#${prefix}FilterCount`)?.closest('details')?.removeAttribute('open')}
  function clearFilter(prefix,state,load){['q','ip','resource','operation'].forEach(key=>state[key]='');state.page=1;['Search','IP','Resource','Operation'].forEach(suffix=>{const input=document.querySelector(`#${prefix}${suffix}`);if(input)input.value=''});updateFilterCount(prefix,state);load()}
  document.addEventListener('click',event=>{const detail=event.target.closest('[data-audit-detail]');if(detail){const [source,index]=detail.dataset.auditDetail.split(':');openDetail((source==='archive'?archiveState:auditState).items[Number(index)]);return}const apply=event.target.closest('[data-audit-filter-apply]');if(apply){const archive=apply.dataset.auditFilterApply==='archiveAudit';applyFilter(apply.dataset.auditFilterApply,archive?archiveState:auditState,archive?loadArchive:loadPersistentAudit);return}const clear=event.target.closest('[data-audit-filter-clear]');if(clear){const archive=clear.dataset.auditFilterClear==='archiveAudit';clearFilter(clear.dataset.auditFilterClear,archive?archiveState:auditState,archive?loadArchive:loadPersistentAudit);return}if(event.target.id==='auditRefresh')loadPersistentAudit();if(event.target.id==='auditExport')location.href=`/api/audit/export?${params(auditState,true)}`});
  document.addEventListener('change',event=>{if(event.target.id==='auditPageSize'){auditState.pageSize=Number(event.target.value)||10;auditState.page=1}});
  document.addEventListener('input',event=>{const map={auditSearch:'q',auditIP:'ip',auditResource:'resource',auditOperation:'operation'},key=map[event.target.id];if(key){auditState[key]=event.target.value;auditState.page=1;updateFilterCount('audit',auditState)}});

  const loadAdminV60=loadAdmin;loadAdmin=async function(){await loadAdminV60();ensureAuditManagement();if((localStorage.getItem('kubemanager.adminTab')||'status')==='audit')await loadPersistentAudit()};
  const activateAdminPaneV60=window.activateAdminPane;window.activateAdminPane=function(tab){activateAdminPaneV60?.(tab);const selected=tab||localStorage.getItem('kubemanager.adminTab')||'status';if(selected==='audit')loadPersistentAudit();if(selected==='status'){ensureAuditManagement();loadAuditPolicyCard()}};
})();
