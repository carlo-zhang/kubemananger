(() => {
  const workloadAPIKinds = {deployments:'deployment', statefulsets:'statefulset', daemonsets:'daemonset'};
  const workloadTitles = {deployments:'Deployment', statefulsets:'StatefulSet', daemonsets:'DaemonSet'};
  let activeNamespace = 'default';

  window.workloadFormEditV9 = window.workloadUnifiedEditor = function(key, namespace, name, options = {}) {
    const source = it(key).find(item => ns(item) === namespace && item.metadata.name === name);
    if (!source || !workloadAPIKinds[key]) return toast('工作负载已不存在');
    activeNamespace = namespace;
    let draft = structuredClone(source);
    const availableTabs = new Set(['basic', 'containers', 'storage', 'scheduling', 'review']);
    let tab = availableTabs.has(options.initialTab) ? options.initialTab : 'containers';
    let group = 'containers';
    let index = 0;
    let mountTarget = 'containers:0';
    let reviewDirty = false;
    let reviewReady = Promise.resolve();
    let reviewLoadError = null;
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card workload-editor-v43"><div class="manage-head"><div><h2>更新 ${e(workloadTitles[key])} · ${e(name)}</h2></div><button class="close" type="button">×</button></div><div class="workload-editor-tabs">${[['containers','容器'],['storage','配置与存储'],['basic','更新与元数据'],['scheduling','调度与 DNS'],['review','清单确认']].map(([value,label])=>`<button data-editor-tab="${value}" class="${tab===value?'on':''}">${label}</button>`).join('')}</div><div class="workload-editor-body" id="workloadEditorBody"></div><div class="form-error editor-error hidden" id="workloadEditorError"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn" id="editorReview" type="button">查看清单</button><button class="action-btn primary-action" id="editorSave" type="button">校验并更新</button></div></div>`;
    document.body.append(overlay);
    const body = overlay.querySelector('#workloadEditorBody');
    const error = overlay.querySelector('#workloadEditorError');
    const podSpec = () => draft.spec.template.spec;
    const containerList = () => podSpec()[group] || [];
    const currentContainer = () => containerList()[index];
    const render = () => {
      overlay.querySelectorAll('[data-editor-tab]').forEach(button => button.classList.toggle('on', button.dataset.editorTab === tab));
      if (tab === 'basic') renderBasic();
      if (tab === 'containers') renderContainers();
      if (tab === 'storage') renderStorage();
      if (tab === 'scheduling') renderScheduling();
      if (tab === 'review') renderReview();
    };

    function renderBasic() {
      const strategy = key === 'deployments' ? draft.spec.strategy || {type:'RollingUpdate'} : draft.spec.updateStrategy || {type:'RollingUpdate'};
      const rolling = strategy.rollingUpdate || {};
      const labels = {...(draft.spec.template.metadata?.labels || {})};
      Object.keys(draft.spec.selector?.matchLabels || {}).forEach(label => delete labels[label]);
      body.innerHTML = `<section class="editor-card"><div class="editor-card-head"><div><h4>运行与发布</h4></div></div><div class="form-grid">${key==='daemonsets'?'':`<label>副本数<input id="edReplicas" type="number" min="0" max="1000" value="${e(draft.spec.replicas ?? 1)}"></label>`}<label>更新策略<select id="edStrategy">${(key==='deployments'?['RollingUpdate','Recreate']:['RollingUpdate','OnDelete']).map(value=>`<option ${strategy.type===value?'selected':''}>${value}</option>`).join('')}</select></label>${key!=='statefulsets'?`<label data-rolling-field>最大不可用<input id="edUnavailable" value="${e(rolling.maxUnavailable ?? (key==='deployments'?'25%':'1'))}" placeholder="1 或 25%"></label>`:''}${key==='deployments'||key==='daemonsets'?`<label data-rolling-field>最大超额<input id="edSurge" value="${e(rolling.maxSurge ?? (key==='deployments'?'25%':'0'))}" placeholder="0、1 或 25%"></label>`:''}${key==='statefulsets'?`<label data-rolling-field>更新分区<input id="edPartition" type="number" min="0" value="${e(rolling.partition ?? 0)}" title="序号小于该值的 Pod 保留当前版本"></label>`:''}<label>历史版本保留<input id="edHistory" type="number" min="0" max="100" value="${e(draft.spec.revisionHistoryLimit ?? 10)}"></label><label>最短就绪秒数<input id="edReadySeconds" type="number" min="0" value="${e(draft.spec.minReadySeconds ?? 0)}"></label>${key==='deployments'?`<label>进度超时秒数<input id="edProgress" type="number" min="1" value="${e(draft.spec.progressDeadlineSeconds ?? 600)}"></label>`:''}<label>ServiceAccount<select id="edServiceAccount"><option value="">default</option>${serviceAccountOptions(namespace, podSpec().serviceAccountName)}</select></label></div></section><section class="editor-card"><div class="editor-card-head"><div><h4>工作负载元数据</h4><p>Deployment / StatefulSet / DaemonSet 对象自身的标签与注解</p></div></div><div class="form-grid"><label class="full">工作负载标签（每行 KEY=VALUE）<textarea id="edObjectLabels" class="mini-area">${e(mapLines(draft.metadata.labels||{}))}</textarea></label><label class="full">工作负载注解（每行 KEY=VALUE）<textarea id="edObjectAnnotations" class="mini-area">${e(mapLines(draft.metadata.annotations||{}))}</textarea></label></div></section><section class="editor-card"><div class="editor-card-head"><div><h4>Pod 元数据</h4><p>Selector 标签自动保留；其余标签与注解以表单内容为准</p></div></div><div class="form-grid"><label class="full">Pod 附加标签（每行 KEY=VALUE）<textarea id="edLabels" class="mini-area">${e(mapLines(labels))}</textarea></label><label class="full">Pod 注解（每行 KEY=VALUE）<textarea id="edAnnotations" class="mini-area">${e(mapLines(draft.spec.template.metadata?.annotations || {}))}</textarea></label></div></section>`;
      const syncStrategyVisibility = () => body.querySelectorAll('[data-rolling-field]').forEach(field => field.classList.toggle('hidden', body.querySelector('#edStrategy').value !== 'RollingUpdate'));
      body.querySelector('#edReplicas')?.addEventListener('input', event => draft.spec.replicas = clampInt(event.target.value, 0, 1000, 1));
      body.querySelector('#edStrategy').onchange = event => { const value=event.target.value;if(key==='deployments')draft.spec.strategy={type:value};else draft.spec.updateStrategy={type:value};syncStrategyVisibility(); };
      body.querySelector('#edUnavailable')?.addEventListener('input', event => setRolling('maxUnavailable', quantityValue(event.target.value)));
      body.querySelector('#edSurge')?.addEventListener('input', event => setRolling('maxSurge', quantityValue(event.target.value)));
      body.querySelector('#edPartition')?.addEventListener('input', event => setRolling('partition', clampInt(event.target.value, 0, 100000, 0)));
      body.querySelector('#edHistory').oninput = event => draft.spec.revisionHistoryLimit = clampInt(event.target.value,0,100,10);
      body.querySelector('#edReadySeconds').oninput = event => draft.spec.minReadySeconds = clampInt(event.target.value,0,86400,0);
      body.querySelector('#edProgress')?.addEventListener('input', event => draft.spec.progressDeadlineSeconds = clampInt(event.target.value,1,86400,600));
      body.querySelector('#edServiceAccount').onchange = event => { if(event.target.value)podSpec().serviceAccountName=event.target.value;else delete podSpec().serviceAccountName; };
      mountMetadataEditors();
      syncStrategyVisibility();
      function setRolling(field,value){const selected=body.querySelector('#edStrategy').value;if(selected!=='RollingUpdate')return;const target=key==='deployments'?(draft.spec.strategy ||= {type:'RollingUpdate'}):(draft.spec.updateStrategy ||= {type:'RollingUpdate'});target.rollingUpdate ||= {};target.rollingUpdate[field]=value;}
    }

    function mountMetadataEditors() {
      const selectorLabels = draft.spec.selector?.matchLabels || {};
      const extraPodLabels = Object.fromEntries(
        Object.entries(draft.spec.template.metadata?.labels || {}).filter(([label]) => !(label in selectorLabels))
      );
      const fields = [
        {id:'edObjectLabels', title:'工作负载标签', source:draft.metadata.labels || {}, apply:value => {
          if (Object.keys(value).length) draft.metadata.labels=value; else delete draft.metadata.labels;
        }},
        {id:'edObjectAnnotations', title:'工作负载注解', source:draft.metadata.annotations || {}, apply:value => {
          if (Object.keys(value).length) draft.metadata.annotations=value; else delete draft.metadata.annotations;
        }},
        {id:'edLabels', title:'Pod 附加标签', source:extraPodLabels, reservedKeys:Object.keys(selectorLabels), apply:value => {
          draft.spec.template.metadata ||= {};
          draft.spec.template.metadata.labels={...value,...selectorLabels};
        }},
        {id:'edAnnotations', title:'Pod 注解', source:draft.spec.template.metadata?.annotations || {}, apply:value => {
          draft.spec.template.metadata ||= {};
          if (Object.keys(value).length) draft.spec.template.metadata.annotations=value;
          else delete draft.spec.template.metadata.annotations;
        }}
      ];
      fields.forEach(mountKeyValueField);
    }

    function mountKeyValueField(field) {
        const old = field.element || body.querySelector('#' + field.id);
        if (!old) return;
        const section = document.createElement('div');
        section.className = 'editor-metadata-block full';
        section.innerHTML = '<div class="editor-metadata-toolbar"><strong></strong><button type="button" class="action-btn editor-metadata-add">＋ 添加</button></div><div class="editor-metadata-scroll"><table class="editor-metadata-table"><thead><tr><th>键</th><th>值</th><th>操作</th></tr></thead><tbody></tbody></table></div><div class="editor-metadata-error" aria-live="polite"></div>';
        section.querySelector('strong').textContent = field.title;
        section.querySelector('th:nth-child(2)').textContent = field.valueHeading || '值';
        const rows = section.querySelector('tbody');
        const feedback = section.querySelector('.editor-metadata-error');
        const addRow = (label='', value='') => {
          const row = document.createElement('tr');
          row.innerHTML = '<td><input data-kv-key autocomplete="off" placeholder="Key"></td><td><div class="editor-metadata-value"><textarea data-kv-value rows="1" wrap="off" spellcheck="false" placeholder="Value"></textarea><button type="button" class="action-btn editor-metadata-expand" data-kv-expand title="展开编辑" aria-label="展开编辑值">⤢</button></div></td><td><button type="button" class="editor-remove" data-kv-remove aria-label="删除此项">−</button></td>';
          row.querySelector('[data-kv-key]').value = label;
          row.querySelector('[data-kv-key]').setAttribute('aria-label', field.title + '键');
          row.querySelector('[data-kv-value]').value = String(value ?? '');
          row.querySelector('[data-kv-value]').setAttribute('aria-label', field.title + (field.valueHeading || '值'));
          rows.append(row);
          return row;
        };
        const entries = Object.entries(field.source);
        if (entries.length) entries.forEach(([label,value]) => addRow(label,value));
        else addRow();
        const sync = () => {
          const values = Object.create(null), seen = new Set();
          let issue = '';
          [...rows.rows].forEach(row => {
            row.classList.remove('invalid');
            const label = row.querySelector('[data-kv-key]').value.trim();
            const value = row.querySelector('[data-kv-value]').value;
            if (!label && value) issue ||= field.title + '存在未填写的键';
            if (label && field.reservedKeys?.includes(label)) issue ||= 'Selector 标签 ' + label + ' 不能在此修改';
            if (label && seen.has(label)) issue ||= field.title + '存在重复键：' + label;
            if ((!label && value) || (label && field.reservedKeys?.includes(label)) || (label && seen.has(label))) row.classList.add('invalid');
            if (label && !seen.has(label)) { values[label] = value; seen.add(label); }
          });
          field.apply(values);
          feedback.textContent = issue;
          if (!issue && !body.querySelector('.editor-metadata-error:not(:empty)') && error.textContent.startsWith('键值配置：')) error.classList.add('hidden');
        };
        rows.addEventListener('input', sync);
        section.querySelector('.editor-metadata-add').onclick = () => addRow().querySelector('[data-kv-key]').focus();
        rows.addEventListener('click', event => {
          const remove = event.target.closest('[data-kv-remove]');
          if (remove) {
            remove.closest('tr').remove();
            if (!rows.rows.length) addRow();
            sync();
            return;
          }
          const expand = event.target.closest('[data-kv-expand]');
          if (expand) {
            const row = expand.closest('tr');
            openMetadataValueEditor(row.querySelector('[data-kv-value]'), field.title, row.querySelector('[data-kv-key]').value.trim());
          }
        });
        old.closest('.editor-card')?.classList.add('editor-metadata-card');
        old.closest('label').replaceWith(section);
        return {
          set(value) {
            rows.replaceChildren();
            const entries=Object.entries(value || {});
            if (entries.length) entries.forEach(([label,item]) => addRow(label,item));
            else addRow();
            feedback.textContent='';
          },
          add(label,value) {
            const existing=[...rows.rows].find(row => row.querySelector('[data-kv-key]').value.trim() === label);
            const blank=[...rows.rows].find(row => !row.querySelector('[data-kv-key]').value.trim() && !row.querySelector('[data-kv-value]').value);
            const row=existing || blank || addRow();
            row.querySelector('[data-kv-key]').value=label;
            row.querySelector('[data-kv-value]').value=value;
            sync();
          }
        };
    }

    function openMetadataValueEditor(target, title, label) {
      const modal = document.createElement('div');
      modal.className = 'manage-modal';
      modal.innerHTML = '<div class="manage-card editor-metadata-dialog"><div class="manage-head"><h2></h2><button type="button" class="close" aria-label="关闭">×</button></div><textarea class="yaml-editor" spellcheck="false" aria-label="编辑值"></textarea><div class="form-footer"><button type="button" class="action-btn close">取消</button><button type="button" class="action-btn primary-action" data-kv-save>保存</button></div></div>';
      modal.querySelector('h2').textContent = title + (label ? ' · ' + label : '');
      modal.querySelector('textarea').value = target.value;
      modal.querySelectorAll('.close').forEach(button => button.onclick = () => modal.remove());
      modal.addEventListener('mousedown', event => { if (event.target === modal) modal.remove(); });
      modal.querySelector('[data-kv-save]').onclick = () => {
        target.value = modal.querySelector('textarea').value;
        target.dispatchEvent(new Event('input', {bubbles:true}));
        modal.remove();
      };
      document.body.append(modal);
      modal.querySelector('textarea').focus();
    }

    function validateMetadataEditors() {
      const issue = body.querySelector('.editor-metadata-error:not(:empty)');
      if (!issue) return true;
      error.textContent = '键值配置：' + issue.textContent;
      error.classList.remove('hidden');
      issue.closest('.editor-metadata-block')?.scrollIntoView({block:'center'});
      return false;
    }

    function renderContainers() {
      const working = podSpec().containers ||= [];
      const init = podSpec().initContainers ||= [];
      if (!containerList().length) { group='containers';index=0; }
      index=Math.max(0,Math.min(index,containerList().length-1));
      const container = currentContainer();
      if (!container) return;
      const gpu = gpuResource(container);
      body.innerHTML = `<div class="editor-two-pane"><aside class="editor-resource-list"><h4>工作容器</h4>${working.map((item,i)=>containerButton('containers',i,item)).join('')}<h4>InitContainers</h4>${init.map((item,i)=>containerButton('initContainers',i,item)).join('')||'<div class="editor-preserved">暂无 InitContainer</div>'}<div class="editor-resource-add"><button id="edAddContainer" type="button">＋ 容器</button><button id="edAddInit" type="button">＋ Init</button></div></aside><div><section class="editor-card"><div class="editor-card-head"><div><h4>${group==='initContainers'?'InitContainer':'工作容器'} · ${e(container.name)}</h4><p>镜像、命令、资源、安全上下文和网络端口</p></div>${group==='initContainers'||working.length>1?'<button class="action-btn danger" id="edRemoveContainer" type="button">删除容器</button>':''}</div><div class="form-grid"><label>容器名称<input id="edContainerName" value="${e(container.name)}"></label><label>镜像拉取策略<select id="edPull">${['IfNotPresent','Always','Never'].map(value=>`<option ${container.imagePullPolicy===value?'selected':''}>${value}</option>`).join('')}</select></label><label class="full">镜像<input id="edImage" value="${e(container.image || '')}"></label><label>工作目录<input id="edWorkingDir" value="${e(container.workingDir || '')}" placeholder="可选"></label>${commandSection(container)}<label class="full">启动参数 Args（每行一项）<textarea id="edArgs" class="mini-area">${e((container.args||[]).join('\n'))}</textarea></label><label>CPU Request<input id="edCpuReq" value="${e(container.resources?.requests?.cpu || '')}" placeholder="100m、1、1.5"></label><label>CPU Limit<input id="edCpuLim" value="${e(container.resources?.limits?.cpu || '')}" placeholder="500m、2"></label><label>内存 Request<input id="edMemReq" value="${e(container.resources?.requests?.memory || '')}" placeholder="128Mi、1Gi"></label><label>内存 Limit<input id="edMemLim" value="${e(container.resources?.limits?.memory || '')}" placeholder="512Mi、2Gi"></label><label>GPU 扩展资源键<input id="edGPUKey" list="edGPUKeys" value="${e(gpu.key)}" placeholder="nvidia.com/gpu"><datalist id="edGPUKeys"><option value="nvidia.com/gpu"><option value="amd.com/gpu"><option value="intel.com/gpu"></datalist></label><label>GPU 数量<input id="edGPUCount" type="number" min="0" step="1" value="${e(gpu.value)}" placeholder="不使用 GPU"><small>扩展资源的 Request 与 Limit 将保持一致</small></label><label>RunAsUser<input id="edRunAs" type="number" min="0" value="${e(container.securityContext?.runAsUser ?? '')}" placeholder="可选"></label><label class="inline-check"><input id="edPrivileged" type="checkbox" ${container.securityContext?.privileged?'checked':''}> 特权容器</label></div>${lifecycleSection(container)}</section>${portsSection(container)}${environmentSection(container)}${probeSection(container)}</div></div>`;
      body.querySelectorAll('[data-container-group]').forEach(button=>button.onclick=()=>{group=button.dataset.containerGroup;index=+button.dataset.containerIndex;render()});
      body.querySelector('#edAddContainer').onclick=()=>{working.push(newContainer(`sidecar-${working.length}`));group='containers';index=working.length-1;render()};
      body.querySelector('#edAddInit').onclick=()=>{init.push(newContainer(`init-${init.length+1}`,true));group='initContainers';index=init.length-1;render()};
      body.querySelector('#edRemoveContainer')?.addEventListener('click',()=>{containerList().splice(index,1);index=Math.max(0,index-1);if(group==='initContainers'&&!init.length){group='containers';index=0}render()});
      bindContainerBasics(container);
      bindCommandAndLifecycle(container);
      bindPorts(container);
      bindEnvironment(container);
      bindProbes(container);
    }

    function commandRow(value, row, scope) {
      const main = scope === 'main';
      const label = main ? '启动命令' : scope === 'postStart' ? '启动后命令' : '停止前命令';
      const field = main ? `data-command-index="${row}"` : `data-lifecycle-command="${scope}:${row}"`;
      const remove = main ? `data-command-remove="${row}"` : `data-lifecycle-remove="${scope}:${row}"`;
      return `<div class="editor-command-row"><span aria-hidden="true">${row+1}</span><input ${field} value="${e(value)}" aria-label="${label}第 ${row+1} 项" placeholder="命令或参数"><button class="editor-remove" ${remove} type="button" aria-label="删除${label}第 ${row+1} 项">−</button></div>`;
    }

    function commandSection(container) {
      const commands=Array.isArray(container.command)?container.command:[];
      return `<div class="editor-command-section full"><div class="editor-list-head"><strong>启动命令 Command</strong><button class="action-btn" id="edAddCommand" type="button">＋ 添加命令项</button></div><div id="edCommandRows">${commands.map((value,row)=>commandRow(value,row,'main')).join('')||'<div class="empty-mounts compact">使用镜像默认启动命令</div>'}</div></div>`;
    }

    function lifecycleSection(container) {
      return `<div class="editor-lifecycle-section"><h5>生命周期命令</h5><div class="editor-lifecycle-grid">${[['postStart','启动后命令','PostStart'],['preStop','停止前命令','PreStop']].map(([key,title,kind])=>{
        const handler=container.lifecycle?.[key];
        const preserved=Boolean(handler&&!handler.exec);
        const enabled=Boolean(handler?.exec);
        const commands=Array.isArray(handler?.exec?.command)?handler.exec.command:[];
        return `<div class="editor-lifecycle-card"><label class="inline-check editor-lifecycle-toggle"><span><strong>${title}</strong><small>${kind}</small></span><input type="checkbox" role="switch" data-lifecycle-toggle="${key}" aria-label="启用${title}" ${enabled?'checked':''} ${preserved?'disabled':''}></label>${preserved?'<p class="editor-preserved">现有非命令钩子将原样保留，可通过 YAML 修改。</p>':enabled?`<div class="editor-lifecycle-commands"><div>${commands.map((value,row)=>commandRow(value,row,key)).join('')||'<div class="empty-mounts compact">请添加至少一项命令</div>'}</div><button class="action-btn" data-lifecycle-add="${key}" type="button">＋ 添加命令项</button></div>`:''}</div>`;
      }).join('')}</div></div>`;
    }

    function bindCommandAndLifecycle(container) {
      body.querySelector('#edAddCommand').onclick=()=>{
        container.command||=[];
        container.command.push('');
        renderContainers();
        body.querySelector(`[data-command-index="${container.command.length-1}"]`)?.focus();
      };
      body.querySelectorAll('[data-command-index]').forEach(field=>field.oninput=()=>{container.command[+field.dataset.commandIndex]=field.value});
      body.querySelectorAll('[data-command-remove]').forEach(button=>button.onclick=()=>{
        container.command.splice(+button.dataset.commandRemove,1);
        if(!container.command.length)delete container.command;
        renderContainers();
      });
      body.querySelectorAll('[data-lifecycle-toggle]').forEach(field=>field.onchange=()=>{
        const key=field.dataset.lifecycleToggle;
        if(container.lifecycle?.[key]&&!container.lifecycle[key].exec)return;
        container.lifecycle||={};
        if(field.checked)container.lifecycle[key]={exec:{command:['']}};
        else{delete container.lifecycle[key];cleanObject(container,'lifecycle')}
        renderContainers();
        if(field.checked)body.querySelector(`[data-lifecycle-command="${key}:0"]`)?.focus();
      });
      body.querySelectorAll('[data-lifecycle-command]').forEach(field=>field.oninput=()=>{
        const [key,row]=field.dataset.lifecycleCommand.split(':');
        const commands=container.lifecycle?.[key]?.exec?.command;
        if(commands)commands[+row]=field.value;
      });
      body.querySelectorAll('[data-lifecycle-add]').forEach(button=>button.onclick=()=>{
        const key=button.dataset.lifecycleAdd;
        const exec=container.lifecycle?.[key]?.exec;
        if(!exec)return;
        const commands=exec.command ||= [];
        commands.push('');
        renderContainers();
        body.querySelector(`[data-lifecycle-command="${key}:${commands.length-1}"]`)?.focus();
      });
      body.querySelectorAll('[data-lifecycle-remove]').forEach(button=>button.onclick=()=>{
        const [key,row]=button.dataset.lifecycleRemove.split(':');
        container.lifecycle?.[key]?.exec?.command?.splice(+row,1);
        renderContainers();
      });
    }

    function portsSection(container) {
      const ports=container.ports ||= [];
      return `<section class="editor-card"><div class="editor-card-head"><div><h4>容器端口</h4><p>可配置多端口；端口名称在单个 Pod 内应唯一</p></div><button class="action-btn" id="edAddPort" type="button">＋ 添加端口</button></div><div id="edPortRows">${ports.map((port,i)=>`<div class="editor-port-row"><input data-port="${i}:name" value="${e(port.name||'')}" placeholder="名称"><input data-port="${i}:containerPort" type="number" value="${e(port.containerPort||'')}" placeholder="端口"><select data-port="${i}:protocol">${['TCP','UDP','SCTP'].map(value=>`<option ${port.protocol===value?'selected':''}>${value}</option>`).join('')}</select><button class="editor-remove" data-remove-port="${i}" type="button">−</button></div>`).join('')||'<div class="empty-mounts compact">没有配置容器端口</div>'}</div></section>`;
    }

    function environmentSection(container) {
      const literal=(container.env||[]).filter(item=>Object.prototype.hasOwnProperty.call(item,'value'));
      const refs=(container.env||[]).filter(item=>item.valueFrom?.configMapKeyRef||item.valueFrom?.secretKeyRef);
      const preserved=(container.env||[]).filter(item=>item.valueFrom&&!item.valueFrom.configMapKeyRef&&!item.valueFrom.secretKeyRef);
      const envFrom=container.envFrom||[];
      return `<section class="editor-card"><div class="editor-card-head"><div><h4>环境变量</h4><p>普通 Key/Value、单键引用和整份配置引用</p></div><div><button class="action-btn" id="edAddEnv" type="button">＋ 普通变量</button><button class="action-btn" id="edAddValueRef" type="button">＋ Key 引用</button><button class="action-btn" id="edAddEnvFrom" type="button">＋ envFrom</button></div></div><h5>普通变量</h5>${literal.map((item,i)=>`<div class="editor-kv-row"><input data-env="${i}:name" value="${e(item.name)}" placeholder="Key"><input data-env="${i}:value" value="${e(item.value)}" placeholder="Value"><span></span><button class="editor-remove" data-remove-env="${i}" type="button">−</button></div>`).join('')||'<div class="empty-mounts compact">没有普通环境变量</div>'}<h5>ConfigMap / Secret Key 引用</h5>${refs.map((item,i)=>valueRefRow(item,i)).join('')||'<div class="empty-mounts compact">没有 Key 引用</div>'}<h5>envFrom 整份引用</h5>${envFrom.map((item,i)=>envFromRow(item,i)).join('')||'<div class="empty-mounts compact">没有 envFrom 引用</div>'}${preserved.length?`<div class="editor-preserved">另有 ${preserved.length} 条 FieldRef / ResourceFieldRef 将原样保留。</div>`:''}</section>`;
    }

    function probeSection(container) {
      return `<section class="editor-card"><div class="editor-card-head"><div><h4>健康检查</h4><p>启动、存活和就绪检查均可独立配置</p></div></div>${['startup','liveness','readiness'].map(prefix=>probeCard(container,prefix)).join('')}</section>`;
    }

    function probeCard(container,prefix) {
      const key=prefix+'Probe',probe=container[key],kind=probeKind(probe),label={startup:'启动检查',liveness:'存活检查',readiness:'就绪检查'}[prefix];
      return `<div class="editor-volume-card" data-probe-card="${prefix}"><div class="editor-card-head"><div><h4>${label}</h4></div><label class="inline-check"><input type="checkbox" data-probe-enable="${prefix}" ${probe?'checked':''}> 启用</label></div>${probe?`<div class="editor-probe-grid"><label>检查方式<select data-probe="${prefix}:kind">${[['http','HTTP GET'],['tcp','TCP Socket'],['exec','容器命令'],['grpc','gRPC']].map(([value,text])=>`<option value="${value}" ${kind===value?'selected':''}>${text}</option>`).join('')}</select></label><label>路径 / 命令 / Service<input data-probe="${prefix}:value" value="${e(probeValue(probe,kind))}" placeholder="/healthz 或命令"></label><label>端口<input data-probe="${prefix}:port" value="${e(probePort(probe,kind))}" placeholder="80"></label><label>初始延迟<input data-probe="${prefix}:initialDelaySeconds" type="number" min="0" value="${e(probe.initialDelaySeconds ?? 0)}"></label><label>周期<input data-probe="${prefix}:periodSeconds" type="number" min="1" value="${e(probe.periodSeconds ?? 10)}"></label><label>超时<input data-probe="${prefix}:timeoutSeconds" type="number" min="1" value="${e(probe.timeoutSeconds ?? 1)}"></label><label>失败阈值<input data-probe="${prefix}:failureThreshold" type="number" min="1" value="${e(probe.failureThreshold ?? (prefix==='startup'?30:3))}"></label><label>成功阈值<input data-probe="${prefix}:successThreshold" type="number" min="1" value="${e(probe.successThreshold ?? 1)}"></label></div>`:'<div class="empty-mounts compact">未启用</div>'}</div>`;
    }

    function bindContainerBasics(container) {
      const rename=value=>{if(!value)return;container.name=value;renderContainers()};
      body.querySelector('#edContainerName').onchange=event=>rename(event.target.value.trim());
      body.querySelector('#edImage').oninput=event=>container.image=event.target.value.trim();
      body.querySelector('#edPull').onchange=event=>container.imagePullPolicy=event.target.value;
      body.querySelector('#edWorkingDir').oninput=event=>setOrDelete(container,'workingDir',event.target.value.trim());
      body.querySelector('#edArgs').oninput=event=>{const values=lines(event.target.value);if(values.length)container.args=values;else delete container.args};
      [['#edCpuReq','requests','cpu'],['#edCpuLim','limits','cpu'],['#edMemReq','requests','memory'],['#edMemLim','limits','memory']].forEach(([selector,bucket,resource])=>body.querySelector(selector).oninput=event=>setResource(container,bucket,resource,event.target.value.trim()));
      const syncGPU = () => {
        const previous = gpuResource(container).key;
        const key = body.querySelector('#edGPUKey').value.trim();
        const value = body.querySelector('#edGPUCount').value.trim();
        if (previous && previous !== key) { setResource(container, 'requests', previous, ''); setResource(container, 'limits', previous, ''); }
        if (key && value && Number(value) > 0) { setResource(container, 'requests', key, value); setResource(container, 'limits', key, value); }
        else if (key) { setResource(container, 'requests', key, ''); setResource(container, 'limits', key, ''); }
      };
      body.querySelector('#edGPUKey').onchange = syncGPU;
      body.querySelector('#edGPUCount').oninput = syncGPU;
      body.querySelector('#edRunAs').oninput=event=>{container.securityContext||={};if(event.target.value!=='')container.securityContext.runAsUser=+event.target.value;else delete container.securityContext.runAsUser;cleanObject(container,'securityContext')};
      body.querySelector('#edPrivileged').onchange=event=>{container.securityContext||={};if(event.target.checked)container.securityContext.privileged=true;else delete container.securityContext.privileged;cleanObject(container,'securityContext')};
    }

    function gpuResource(container) {
      const values = {...(container.resources?.requests || {}), ...(container.resources?.limits || {})};
      const configured = new Set((window.kubemanagerBrandingSettings?.gpuLabelRules || []).map(rule=>String(rule.resourceKey||'').trim()).filter(Boolean));
      const key = Object.keys(values).find(resource => configured.has(resource)) || Object.keys(values).find(resource => resource.toLowerCase().includes('gpu')) || '';
      return {key, value:key ? values[key] : ''};
    }

    function bindPorts(container) {
      body.querySelector('#edAddPort').onclick=()=>{(container.ports||=[]).push({name:`port-${container.ports.length+1}`,containerPort:8080,protocol:'TCP'});renderContainers()};
      body.querySelectorAll('[data-port]').forEach(field=>field.oninput=()=>{const [i,key]=field.dataset.port.split(':');container.ports[+i][key]=key==='containerPort'?+field.value:field.value});
      body.querySelectorAll('[data-remove-port]').forEach(button=>button.onclick=()=>{container.ports.splice(+button.dataset.removePort,1);if(!container.ports.length)delete container.ports;renderContainers()});
    }

    function bindEnvironment(container) {
      const literalIndexes=()=> (container.env||[]).map((item,index)=>Object.prototype.hasOwnProperty.call(item,'value')?index:-1).filter(index=>index>=0);
      const referenceIndexes=()=> (container.env||[]).map((item,index)=>(item.valueFrom?.configMapKeyRef||item.valueFrom?.secretKeyRef)?index:-1).filter(index=>index>=0);
      body.querySelector('#edAddEnv').onclick=()=>{container.env=[...(container.env||[]),{name:'NEW_VAR',value:''}];renderContainers()};
      body.querySelector('#edAddValueRef').onclick=()=>{container.env=[...(container.env||[]),{name:'CONFIG_VALUE',valueFrom:{configMapKeyRef:{name:'',key:'',optional:false}}}];renderContainers()};
      body.querySelector('#edAddEnvFrom').onclick=()=>{container.envFrom=[...(container.envFrom||[]),{configMapRef:{name:'',optional:false}}];renderContainers()};
      body.querySelectorAll('[data-env]').forEach(field=>field.oninput=()=>{const [i,key]=field.dataset.env.split(':'),item=container.env[literalIndexes()[+i]];if(item)item[key]=field.value});
      body.querySelectorAll('[data-remove-env]').forEach(button=>button.onclick=()=>{const originalIndex=literalIndexes()[+button.dataset.removeEnv];if(originalIndex!==undefined)container.env.splice(originalIndex,1);if(!container.env.length)delete container.env;renderContainers()});
      body.querySelectorAll('[data-value-ref]').forEach(field=>field.onchange=()=>{const [i,key]=field.dataset.valueRef.split(':'),item=container.env[referenceIndexes()[+i]];if(!item)return;const current=item.valueFrom.configMapKeyRef?'configmap':'secret';let redraw=false;if(key==='type'&&field.value!==current){item.valueFrom=field.value==='secret'?{secretKeyRef:{name:'',key:'',optional:false}}:{configMapKeyRef:{name:'',key:'',optional:false}};redraw=true}else if(key==='name')refObject(item).name=field.value;else if(key==='key')refObject(item).key=field.value;else if(key==='optional')refObject(item).optional=field.checked;else if(key==='env')item.name=field.value;if(redraw)renderContainers()});
      body.querySelectorAll('[data-remove-value-ref]').forEach(button=>button.onclick=()=>{const originalIndex=referenceIndexes()[+button.dataset.removeValueRef];if(originalIndex!==undefined)container.env.splice(originalIndex,1);if(!container.env.length)delete container.env;renderContainers()});
      body.querySelectorAll('[data-env-from]').forEach(field=>field.onchange=()=>{const [i,key]=field.dataset.envFrom.split(':'),item=container.envFrom[+i],current=item.secretRef?'secret':'configmap';if(key==='type'&&field.value!==current){container.envFrom[+i]=field.value==='secret'?{secretRef:{name:'',optional:false}}:{configMapRef:{name:'',optional:false}};renderContainers()}else if(key==='name')envFromObject(item).name=field.value;else if(key==='optional')envFromObject(item).optional=field.checked});
      body.querySelectorAll('[data-remove-env-from]').forEach(button=>button.onclick=()=>{container.envFrom.splice(+button.dataset.removeEnvFrom,1);if(!container.envFrom.length)delete container.envFrom;renderContainers()});
    }

    function bindProbes(container) {
      body.querySelectorAll('[data-probe-enable]').forEach(field=>field.onchange=()=>{const key=field.dataset.probeEnable+'Probe';if(field.checked)container[key]={httpGet:{path:'/',port:80},initialDelaySeconds:0,periodSeconds:10,timeoutSeconds:1,failureThreshold:3,successThreshold:1};else delete container[key];renderContainers()});
      body.querySelectorAll('[data-probe]').forEach(field=>field.onchange=()=>{const [prefix,key]=field.dataset.probe.split(':'),probe=container[prefix+'Probe'];if(key==='kind'){const oldValue=probeValue(probe,probeKind(probe)),oldPort=probePort(probe,probeKind(probe));['httpGet','tcpSocket','exec','grpc'].forEach(name=>delete probe[name]);if(field.value==='http')probe.httpGet={path:oldValue||'/',port:toPort(oldPort||80)};if(field.value==='tcp')probe.tcpSocket={port:toPort(oldPort||80)};if(field.value==='exec')probe.exec={command:oldValue?oldValue.split(',').map(x=>x.trim()).filter(Boolean):['/bin/sh','-c','true']};if(field.value==='grpc')probe.grpc={port:+oldPort||80,service:oldValue||''};renderContainers();return}if(key==='value')setProbeValue(probe,probeKind(probe),field.value);else if(key==='port')setProbePort(probe,probeKind(probe),field.value);else probe[key]=clampInt(field.value,key==='initialDelaySeconds'?0:1,86400,key==='initialDelaySeconds'?0:1)});
    }

    function renderStorage() {
      const targets=[...(podSpec().containers||[]).map((item,i)=>({value:`containers:${i}`,label:`容器 · ${item.name}`})),...(podSpec().initContainers||[]).map((item,i)=>({value:`initContainers:${i}`,label:`Init · ${item.name}`}))];
      if(!targets.some(item=>item.value===mountTarget))mountTarget=targets[0]?.value||'containers:0';
      const volumes=podSpec().volumes ||= [];
      body.innerHTML=`<div class="editor-inline-toolbar"><label>配置挂载的容器<select id="edMountTarget">${targets.map(item=>`<option value="${e(item.value)}" ${item.value===mountTarget?'selected':''}>${e(item.label)}</option>`).join('')}</select></label><button class="action-btn" id="edAddVolume" type="button">＋ 添加卷</button></div><div class="editor-volume-list">${volumes.map((volume,i)=>volumeCard(volume,i)).join('')||'<div class="empty-mounts">尚未配置数据卷</div>'}</div>`;
      volumes.forEach((volume,i)=>{
        const element=body.querySelector(`[data-volume-input="${i}:items"]`);
        const source=volume.configMap||volume.secret;
        if(!element||!source)return;
        mountKeyValueField({element,title:'键到文件',valueHeading:'文件路径',source:Object.fromEntries((source.items||[]).map(item=>[item.key,item.path])),apply:value=>{
          const originals=new Map((source.items||[]).map(item=>[item.key,item]));
          const items=Object.entries(value).map(([key,path])=>({...originals.get(key),key,path}));
          if(items.length)source.items=items;else delete source.items;
        }});
      });
      body.querySelector('#edMountTarget').onchange=event=>{mountTarget=event.target.value;renderStorage()};
      body.querySelector('#edAddVolume').onclick=()=>{const number=volumes.length+1,name=`volume-${number}`;volumes.push({name,emptyDir:{}});const target=mountContainer();target.volumeMounts=[...(target.volumeMounts||[]),{name,mountPath:`/data/${number}`}];renderStorage()};
      body.querySelectorAll('[data-volume]').forEach(field=>field.onchange=()=>updateVolumeField(field,volumes[+field.dataset.volume.split(':')[0]]));
      body.querySelectorAll('[data-volume-input]').forEach(field=>field.oninput=()=>updateVolumeField(field,volumes[+field.dataset.volumeInput.split(':')[0]],true));
      body.querySelectorAll('[data-remove-volume]').forEach(button=>button.onclick=()=>{const volume=volumes[+button.dataset.removeVolume];[...(podSpec().containers||[]),...(podSpec().initContainers||[])].forEach(container=>{container.volumeMounts=(container.volumeMounts||[]).filter(item=>item.name!==volume.name);if(!container.volumeMounts.length)delete container.volumeMounts});volumes.splice(+button.dataset.removeVolume,1);if(!volumes.length)delete podSpec().volumes;renderStorage()});
    }

    function volumeCard(volume,i) {
      const type=volumeType(volume),mount=mountFor(volume.name),source=volumeSourceFields(volume,type,i);
      return `<div class="editor-volume-card"><div class="editor-card-head"><div><h4>${e(volume.name)}</h4><p>${e(volumeTypeLabel(type))}</p></div><button class="action-btn danger" data-remove-volume="${i}" type="button">删除</button></div><div class="form-grid"><label>卷名称<input data-volume-input="${i}:name" value="${e(volume.name)}"></label><label>卷来源<select data-volume="${i}:type">${[['pvc','已有 PVC'],['configmap','ConfigMap'],['secret','Secret'],['emptydir','EmptyDir'],['shm','内存 EmptyDir / SHM'],['hostpath','HostPath'],['nfs','NFS']].map(([value,label])=>`<option value="${value}" ${type===value?'selected':''}>${label}</option>`).join('')}</select></label>${source}<label>挂载路径<input data-volume-input="${i}:mountPath" value="${e(mount?.mountPath||'')}" placeholder="/data"></label><label>挂载子路径<input data-volume-input="${i}:subPath" value="${e(mount?.subPath||'')}" placeholder="可选"></label><label class="inline-check"><input data-volume="${i}:readOnly" type="checkbox" ${mount?.readOnly?'checked':''}> 只读挂载</label></div></div>`;
    }

    function renderScheduling() {
      const affinity=readAffinity(podSpec().affinity||{}),taints=[...new Map(it('nodes').flatMap(node=>(node.spec.taints||[]).map(item=>[`${item.key}|${item.effect}|${item.value||''}`,item]))).values()],labelMap=nodeLabelMap();
      const gpuSettings=window.kubemanagerBrandingSettings||{},legacyGPUKey=gpuSettings.gpuLabelKey||'gpu-mode';
      const legacyGPURules=String(gpuSettings.gpuLabelValues||'nvidia-gpu:NVIDIA GPU').split(/\r?\n/).map(line=>{const at=line.indexOf(':');const labelValue=(at<0?line:line.slice(0,at)).trim(),type=(at<0?line:line.slice(at+1)).trim()||labelValue;return labelValue?{type,labelKey:legacyGPUKey,labelValue}:null}).filter(Boolean);
      const gpuRules=(Array.isArray(gpuSettings.gpuLabelRules)&&gpuSettings.gpuLabelRules.length?gpuSettings.gpuLabelRules:legacyGPURules).map(rule=>({type:String(rule.type||'').trim(),labelKey:String(rule.labelKey||'').trim(),labelValue:String(rule.labelValue||'').trim()})).filter(rule=>rule.type&&rule.labelKey&&rule.labelValue);
      const selectedGPURule=gpuRules.find(rule=>(podSpec().nodeSelector||{})[rule.labelKey]===rule.labelValue);
      body.innerHTML=`<section class="editor-card"><div class="editor-card-head"><div><h4>节点选择</h4><p>支持指定节点或引用现有节点标签</p></div></div><div class="form-grid"><label>直接指定节点<select id="edNodeName"><option value="">不指定</option>${it('nodes').map(node=>`<option value="${e(node.metadata.name)}" ${podSpec().nodeName===node.metadata.name?'selected':''}>${e(node.metadata.name)}</option>`).join('')}</select></label><div class="editor-inline-toolbar full"><label>引用标签键<select id="edSelectorKey"><option value="">选择节点标签</option>${Object.keys(labelMap).map(value=>`<option value="${e(value)}">${e(value)}</option>`).join('')}</select></label><label>标签值<select id="edSelectorValue"><option value="">先选择标签键</option></select></label><button class="action-btn" id="edAddSelector" type="button">＋ 加入 NodeSelector</button></div><label class="full">NodeSelector（每行 KEY=VALUE）<textarea id="edNodeSelector" class="mini-area">${e(mapLines(podSpec().nodeSelector||{}))}</textarea></label></div></section><section class="editor-card"><div class="editor-card-head"><div><h4>亲和性与反亲和性</h4><p>表单覆盖常用单标签规则；选择“保留”不会改动现有复杂规则</p></div></div><div class="form-grid"><label>节点亲和规则<select id="edNodeAffinity"><option value="preserve" ${affinity.nodeMode==='preserve'?'selected':''}>保留现有配置</option><option value="none" ${affinity.nodeMode==='none'?'selected':''}>不配置</option><option value="required" ${affinity.nodeMode==='required'?'selected':''}>必须满足</option><option value="preferred" ${affinity.nodeMode==='preferred'?'selected':''}>尽量满足</option></select></label><label>节点标签键<input id="edNodeAffinityKey" value="${e(affinity.nodeKey)}" list="edNodeLabelKeys"></label><label>标签值（逗号分隔）<input id="edNodeAffinityValues" value="${e(affinity.nodeValues.join(','))}"></label><label>Pod 亲和规则<select id="edPodAffinity"><option value="preserve" ${affinity.podMode==='preserve'?'selected':''}>保留现有配置</option><option value="none" ${affinity.podMode==='none'?'selected':''}>不配置</option><option value="required" ${affinity.podMode==='required'?'selected':''}>Pod 强制亲和</option><option value="preferred" ${affinity.podMode==='preferred'?'selected':''}>Pod 优先亲和</option><option value="anti-required" ${affinity.podMode==='anti-required'?'selected':''}>Pod 强制反亲和</option><option value="anti-preferred" ${affinity.podMode==='anti-preferred'?'selected':''}>Pod 优先反亲和</option></select></label><label>Pod 标签键<input id="edPodAffinityKey" value="${e(affinity.podKey)}"></label><label>Pod 标签值<input id="edPodAffinityValue" value="${e(affinity.podValue)}"></label></div><datalist id="edNodeLabelKeys">${nodeLabelKeys().map(value=>`<option value="${e(value)}">`).join('')}</datalist></section><section class="editor-card"><div class="editor-card-head"><div><h4>污点容忍</h4><p>可从当前节点污点引用，也可直接编辑结构化文本</p></div><div><select id="edTaintRef"><option value="">选择节点污点</option>${taints.map((item,i)=>`<option value="${i}">${e(item.key)}${item.value?'='+e(item.value):''}:${e(item.effect)}</option>`).join('')}</select><button class="action-btn" id="edAddTaint" type="button">＋ 引用</button></div></div><label class="full">Tolerations（每行 KEY|OPERATOR|VALUE|EFFECT|SECONDS）<textarea id="edTolerations" class="mini-area">${e(tolerationLines(podSpec().tolerations||[]))}</textarea></label></section>`;
      const nodeNameLabel=body.querySelector('#edNodeName')?.closest('label');
      if(nodeNameLabel&&gpuRules.length)nodeNameLabel.insertAdjacentHTML('afterend',`<label>GPU 节点类型<select id="edGPUNodeType"><option value="">不限定 GPU 类型</option>${gpuRules.map(rule=>{const encoded=`${rule.labelKey}\u0000${rule.labelValue}`;return `<option value="${e(encoded)}" ${selectedGPURule?.labelKey===rule.labelKey&&selectedGPURule?.labelValue===rule.labelValue?'selected':''}>${e(rule.type)} · ${e(rule.labelKey)}=${e(rule.labelValue)}</option>`}).join('')}</select></label>`);
      const selectorEditor=mountKeyValueField({id:'edNodeSelector',title:'节点选择器',source:podSpec().nodeSelector||{},apply:value=>{
        if(Object.keys(value).length)podSpec().nodeSelector=value;else delete podSpec().nodeSelector;
        const gpuSelect=body.querySelector('#edGPUNodeType');
        const matchingRule=gpuRules.find(rule=>value[rule.labelKey]===rule.labelValue);
        if(gpuSelect)gpuSelect.value=matchingRule?matchingRule.labelKey+'\u0000'+matchingRule.labelValue:'';
      }});
      const dns=podSpec().dnsConfig||{};
      const aliases=(podSpec().hostAliases||[]).map(item=>`${item.ip||''}|${(item.hostnames||[]).join(',')}`).join('\n');
      body.insertAdjacentHTML('beforeend',`<section class="editor-card dns-config-section"><div class="editor-card-head"><div><h4>Pod DNS 与主机解析</h4><p>配置 PodSpec.dnsPolicy、dnsConfig 与 hostAliases；不会错误写入 Service 资源。</p></div></div><div class="form-grid"><label>DNS 策略<select id="edDnsPolicy">${['ClusterFirst','Default','ClusterFirstWithHostNet','None'].map(value=>`<option value="${value}" ${(podSpec().dnsPolicy||'ClusterFirst')===value?'selected':''}>${value}</option>`).join('')}</select></label><label class="full">域名服务器（每行一个 IP）<textarea id="edDnsNameservers" class="mini-area">${e((dns.nameservers||[]).join('\n'))}</textarea></label><label class="full">搜索域（每行一个）<textarea id="edDnsSearches" class="mini-area">${e((dns.searches||[]).join('\n'))}</textarea></label><label class="full">解析选项（每行 NAME 或 NAME=VALUE）<textarea id="edDnsOptions" class="mini-area">${e((dns.options||[]).map(item=>item.value===undefined?item.name:`${item.name}=${item.value}`).join('\n'))}</textarea></label><label class="full">主机别名（每行 IP|HOST1,HOST2）<textarea id="edHostAliases" class="mini-area">${e(aliases)}</textarea></label></div></section>`);
      body.querySelector('#edDnsPolicy').onchange=event=>podSpec().dnsPolicy=event.target.value;
      body.querySelector('#edDnsNameservers').oninput=event=>setDnsList('nameservers',event.target.value);
      body.querySelector('#edDnsSearches').oninput=event=>setDnsList('searches',event.target.value);
      body.querySelector('#edDnsOptions').oninput=event=>{const values=lines(event.target.value).map(value=>{const at=value.indexOf('=');const item={name:(at<0?value:value.slice(0,at)).trim()};if(at>=0&&value.slice(at+1).trim())item.value=value.slice(at+1).trim();return item}).filter(item=>item.name);setDnsValue('options',values)};
      body.querySelector('#edHostAliases').oninput=event=>{const values=lines(event.target.value).map(value=>{const [ip,hosts='']=value.split('|');return {ip:ip.trim(),hostnames:hosts.split(',').map(item=>item.trim()).filter(Boolean)}}).filter(item=>item.ip&&item.hostnames.length);if(values.length)podSpec().hostAliases=values;else delete podSpec().hostAliases};
      body.querySelector('#edNodeName').onchange=event=>setOrDelete(podSpec(),'nodeName',event.target.value);
      body.querySelector('#edGPUNodeType')?.addEventListener('change',event=>{const selectors={...(podSpec().nodeSelector||{})};gpuRules.forEach(rule=>delete selectors[rule.labelKey]);if(event.target.value){const [key,value]=event.target.value.split('\u0000');if(key&&value)selectors[key]=value}if(Object.keys(selectors).length)podSpec().nodeSelector=selectors;else delete podSpec().nodeSelector;selectorEditor?.set(podSpec().nodeSelector||{})});
      body.querySelector('#edSelectorKey').onchange=event=>{const values=labelMap[event.target.value]||[];body.querySelector('#edSelectorValue').innerHTML='<option value="">选择标签值</option>'+values.map(value=>`<option value="${e(value)}">${e(value)}</option>`).join('')};
      body.querySelector('#edAddSelector').onclick=()=>{const key=body.querySelector('#edSelectorKey').value,value=body.querySelector('#edSelectorValue').value;if(!key||!value)return;selectorEditor?.add(key,value)};
      body.querySelector('#edTolerations').oninput=event=>setTolerations(event.target.value);
      body.querySelector('#edAddTaint').onclick=()=>{const selected=taints[+body.querySelector('#edTaintRef').value];if(!selected)return;const linesValue=body.querySelector('#edTolerations').value.split('\n').filter(Boolean);linesValue.push([selected.key,'Equal',selected.value||'',selected.effect||'',''].join('|'));body.querySelector('#edTolerations').value=[...new Set(linesValue)].join('\n');setTolerations(body.querySelector('#edTolerations').value)};
      ['#edNodeAffinity','#edNodeAffinityKey','#edNodeAffinityValues','#edPodAffinity','#edPodAffinityKey','#edPodAffinityValue'].forEach(selector=>body.querySelector(selector).onchange=applyAffinityForm);
      function setTolerations(value){const result=lines(value).map(line=>{const [key,operator='Equal',val='',effect='',seconds='']=line.split('|'),item={key,operator};if(val)item.value=val;if(effect)item.effect=effect;if(seconds)item.tolerationSeconds=+seconds;return item}).filter(item=>item.key||item.operator==='Exists');if(result.length)podSpec().tolerations=result;else delete podSpec().tolerations}
      function setDnsList(key,value){setDnsValue(key,lines(value))}
      function setDnsValue(key,value){podSpec().dnsConfig||={};if(value.length)podSpec().dnsConfig[key]=value;else delete podSpec().dnsConfig[key];if(!Object.keys(podSpec().dnsConfig).length)delete podSpec().dnsConfig}
      function applyAffinityForm(){const nodeMode=body.querySelector('#edNodeAffinity').value,podMode=body.querySelector('#edPodAffinity').value;if(nodeMode==='preserve'&&podMode==='preserve')return;const next=nodeMode==='preserve'?structuredClone(podSpec().affinity||{}):{};if(nodeMode!=='preserve'){delete next.nodeAffinity;const values=body.querySelector('#edNodeAffinityValues').value.split(',').map(x=>x.trim()).filter(Boolean),key=body.querySelector('#edNodeAffinityKey').value.trim();if(nodeMode!=='none'&&key&&values.length){const term={matchExpressions:[{key,operator:'In',values}]};next.nodeAffinity=nodeMode==='required'?{requiredDuringSchedulingIgnoredDuringExecution:{nodeSelectorTerms:[term]}}:{preferredDuringSchedulingIgnoredDuringExecution:[{weight:100,preference:term}]}}}if(podMode!=='preserve'){delete next.podAffinity;delete next.podAntiAffinity;const key=body.querySelector('#edPodAffinityKey').value.trim(),value=body.querySelector('#edPodAffinityValue').value.trim(),anti=podMode.startsWith('anti'),preferred=podMode.endsWith('preferred');if(podMode!=='none'&&key&&value){const term={labelSelector:{matchExpressions:[{key,operator:'In',values:[value]}]},topologyKey:'kubernetes.io/hostname'},bucket=anti?'podAntiAffinity':'podAffinity';next[bucket]=preferred?{preferredDuringSchedulingIgnoredDuringExecution:[{weight:100,podAffinityTerm:term}]}:{requiredDuringSchedulingIgnoredDuringExecution:[term]}}}if(Object.keys(next).length)podSpec().affinity=next;else delete podSpec().affinity}
    }

    function renderReview() {
      body.innerHTML=`<div class="immutable-note editor-sticky-note">提交时会执行 Kubernetes Server Dry-Run 与字段校验。</div><textarea id="edManifest" class="yaml-editor editor-manifest" spellcheck="false" disabled placeholder="正在生成 YAML…"></textarea>`;
      const textarea=body.querySelector('#edManifest');
      let hydrating=true;
      reviewLoadError=null;
      textarea.oninput=()=>{if(!hydrating)reviewDirty=true};
      reviewReady=window.kubemanagerManifestTools.formatDocument(JSON.stringify(cleanManifest(draft)),'yaml').then(value=>{
        if(!textarea.isConnected)return;
        textarea.value=value;
        textarea.disabled=false;
        textarea.dispatchEvent(new Event('input',{bubbles:true}));
        hydrating=false;
      }).catch(cause=>{
        if(!textarea.isConnected)return;
        textarea.disabled=false;
        hydrating=false;
        reviewLoadError=cause;
        error.textContent=`YAML 生成失败：${cause.message}`;
        error.classList.remove('hidden');
      });
    }

    async function syncReview(){
      try{await reviewReady;if(reviewLoadError)throw reviewLoadError;if(!reviewDirty)return true;draft=await window.kubemanagerManifestTools.parseOne(body.querySelector('#edManifest').value);reviewDirty=false;error.classList.add('hidden');return true}
      catch(cause){error.textContent=`清单格式错误：${cause.message}`;error.classList.remove('hidden');return false}
    }

    function validateCommandFields(manifest) {
      const spec=manifest.spec?.template?.spec || {};
      for(const container of [...(spec.containers || []),...(spec.initContainers || [])]) {
        const name=container.name || '未命名容器';
        if(Array.isArray(container.command)&&container.command.length&&!String(container.command[0] ?? '').trim())return `容器 ${name} 的启动命令第一项不能为空`;
        for(const [key,label] of [['postStart','启动后命令'],['preStop','停止前命令']]) {
          const exec=container.lifecycle?.[key]?.exec;
          if(exec&&(!Array.isArray(exec.command)||!exec.command.length||!String(exec.command[0] ?? '').trim()))return `容器 ${name} 的${label}至少需要第一项可执行命令`;
        }
      }
      return '';
    }

    overlay.querySelectorAll('.close').forEach(button=>button.onclick=()=>overlay.remove());
    overlay.querySelectorAll('[data-editor-tab]').forEach(button=>button.onclick=async()=>{if(!validateMetadataEditors())return;if(tab==='review'&&!(await syncReview()))return;tab=button.dataset.editorTab;reviewDirty=false;render()});
    overlay.querySelector('#editorReview').onclick=()=>{if(!validateMetadataEditors())return;tab='review';reviewDirty=false;render()};
    overlay.querySelector('#editorSave').onclick=async()=>{const button=overlay.querySelector('#editorSave');if(!validateMetadataEditors())return;if(tab==='review'&&!(await syncReview()))return;const manifest=cleanManifest(draft);if(!manifest.spec?.template?.spec?.containers?.length){error.textContent='至少需要一个工作容器';error.classList.remove('hidden');return}const commandError=validateCommandFields(manifest);if(commandError){error.textContent=commandError;error.classList.remove('hidden');return}button.disabled=true;button.textContent='校验中…';error.classList.add('hidden');try{const yaml=await window.kubemanagerManifestTools.formatDocument(JSON.stringify(manifest),'yaml');await api('/api/apply',{method:'POST',headers:{'Content-Type':'text/yaml'},body:yaml});overlay.remove();await load(false);toast(`${workloadTitles[key]} 已更新`)}catch(cause){error.textContent=cause.message;error.classList.remove('hidden');button.disabled=false;button.textContent='校验并更新'}};
    render();

    function containerButton(nextGroup,nextIndex,item){return `<button data-container-group="${nextGroup}" data-container-index="${nextIndex}" class="${group===nextGroup&&index===nextIndex?'on':''}" type="button"><span>${e(item.name)}</span><small>${nextGroup==='initContainers'?'Init':'Container'}</small></button>`}
    function mountContainer(){const [nextGroup,nextIndex]=mountTarget.split(':');return podSpec()[nextGroup]?.[+nextIndex]||podSpec().containers[0]}
    function mountFor(name){return (mountContainer().volumeMounts||[]).find(item=>item.name===name)}
    function updateVolumeField(field,volume,input=false){const raw=(input?field.dataset.volumeInput:field.dataset.volume).split(':'),key=raw[1],target=mountContainer();if(key==='name'){const old=volume.name,next=field.value.trim();if(!next)return;volume.name=next;[...(podSpec().containers||[]),...(podSpec().initContainers||[])].forEach(container=>(container.volumeMounts||[]).forEach(mount=>{if(mount.name===old)mount.name=next}));return}if(key==='type'){setVolumeType(volume,field.value);renderStorage();return}if(['mountPath','subPath','readOnly'].includes(key)){target.volumeMounts||=[];let mount=target.volumeMounts.find(item=>item.name===volume.name);if(!mount){mount={name:volume.name,mountPath:''};target.volumeMounts.push(mount)}const value=field.type==='checkbox'?field.checked:field.value;if(key==='mountPath')mount.mountPath=value;if(key==='subPath')setOrDelete(mount,'subPath',value.trim());if(key==='readOnly'){if(value)mount.readOnly=true;else delete mount.readOnly}return}setVolumeSource(volume,key,field.type==='checkbox'?field.checked:field.value)}
  };

  const previousManage = window.workloadManage;
  if (previousManage) window.workloadManage = function(key,namespace,name){previousManage(key,namespace,name);const card=[...document.querySelectorAll('.workload-manage-card')].at(-1);if(!card)return;[...card.querySelectorAll('.management-actions button')].filter(button=>button.textContent.trim()==='命令与环境').forEach(button=>button.remove());const update=card.querySelector('#manageUpdate');if(update)update.textContent='统一编辑配置'};

  function serviceAccountOptions(namespace,current){const accounts=new Set(['default',current].filter(Boolean));(it('serviceaccounts')||[]).filter(item=>ns(item)===namespace).forEach(item=>accounts.add(item.metadata.name));return [...accounts].map(value=>`<option value="${e(value)}" ${value===current?'selected':''}>${e(value)}</option>`).join('')}
  function mapLines(object){return Object.entries(object||{}).map(([key,value])=>`${key}=${value}`).join('\n')}
  function parseLines(value){return Object.fromEntries(lines(value).map(line=>{const at=line.indexOf('=');return at>0?[line.slice(0,at).trim(),line.slice(at+1)]:null}).filter(Boolean))}
  function lines(value){return String(value||'').split('\n').map(item=>item.trim()).filter(Boolean)}
  function quantityValue(value){const text=String(value).trim();return /^\d+$/.test(text)?+text:text}
  function clampInt(value,min,max,fallback){const number=Number(value);return Number.isFinite(number)?Math.max(min,Math.min(max,Math.trunc(number))):fallback}
  function setOrDelete(object,key,value){if(value!==''&&value!==undefined&&value!==null)object[key]=value;else delete object[key]}
  function cleanObject(object,key){if(object[key]&&!Object.keys(object[key]).length)delete object[key]}
  function setResource(container,bucket,key,value){container.resources||={};container.resources[bucket]||={};if(value)container.resources[bucket][key]=value;else delete container.resources[bucket][key];cleanObject(container.resources,bucket);if(!Object.keys(container.resources).length)delete container.resources}
  function newContainer(name,init=false){return{name,image:'busybox:1.36',imagePullPolicy:'IfNotPresent',command:['/bin/sh'],args:['-c',init?'echo init complete':'sleep infinity'],resources:{}}}
  function valueRefRow(item,i){const secret=Boolean(item.valueFrom.secretKeyRef),ref=secret?item.valueFrom.secretKeyRef:item.valueFrom.configMapKeyRef;return `<div class="editor-ref-row"><input data-value-ref="${i}:env" value="${e(item.name)}" placeholder="环境变量"><select data-value-ref="${i}:type"><option value="configmap" ${secret?'':'selected'}>ConfigMap</option><option value="secret" ${secret?'selected':''}>Secret</option></select><select data-value-ref="${i}:name"><option value="">选择资源</option>${resourceOptions(secret?'secrets':'configmaps',ref.name)}</select><input data-value-ref="${i}:key" value="${e(ref.key||'')}" placeholder="Key"><button class="editor-remove" data-remove-value-ref="${i}" type="button">−</button></div>`}
  function envFromRow(item,i){const secret=Boolean(item.secretRef),ref=secret?item.secretRef:item.configMapRef;return `<div class="editor-ref-row"><select data-env-from="${i}:type"><option value="configmap" ${secret?'':'selected'}>ConfigMap</option><option value="secret" ${secret?'selected':''}>Secret</option></select><select data-env-from="${i}:name"><option value="">选择资源</option>${resourceOptions(secret?'secrets':'configmaps',ref.name)}</select><label class="inline-check"><input data-env-from="${i}:optional" type="checkbox" ${ref.optional?'checked':''}> optional</label><span></span><button class="editor-remove" data-remove-env-from="${i}" type="button">−</button></div>`}
  function refObject(item){return item.valueFrom.secretKeyRef||item.valueFrom.configMapKeyRef}
  function envFromObject(item){return item.secretRef||item.configMapRef}
  function resourceOptions(key,current){return it(key).filter(item=>ns(item)===activeNamespace).map(item=>`<option value="${e(item.metadata.name)}" ${item.metadata.name===current?'selected':''}>${e(item.metadata.name)}</option>`).join('')}
  function probeKind(probe){if(!probe)return'http';if(probe.tcpSocket)return'tcp';if(probe.exec)return'exec';if(probe.grpc)return'grpc';return'http'}
  function probeValue(probe,kind){if(!probe)return'';if(kind==='http')return probe.httpGet?.path||'/';if(kind==='exec')return(probe.exec?.command||[]).join(', ');if(kind==='grpc')return probe.grpc?.service||'';return''}
  function probePort(probe,kind){if(!probe)return'';if(kind==='http')return probe.httpGet?.port||'';if(kind==='tcp')return probe.tcpSocket?.port||'';if(kind==='grpc')return probe.grpc?.port||'';return''}
  function setProbeValue(probe,kind,value){if(kind==='http')probe.httpGet.path=value||'/';if(kind==='exec')probe.exec.command=value.split(',').map(item=>item.trim()).filter(Boolean);if(kind==='grpc')setOrDelete(probe.grpc,'service',value.trim())}
  function setProbePort(probe,kind,value){if(kind==='http')probe.httpGet.port=toPort(value);if(kind==='tcp')probe.tcpSocket.port=toPort(value);if(kind==='grpc')probe.grpc.port=+value||80}
  function toPort(value){return /^\d+$/.test(String(value))?+value:String(value)}
  function volumeType(volume){if(volume.persistentVolumeClaim)return'pvc';if(volume.configMap)return'configmap';if(volume.secret)return'secret';if(volume.hostPath)return'hostpath';if(volume.nfs)return'nfs';if(volume.emptyDir?.medium==='Memory')return'shm';return'emptydir'}
  function volumeTypeLabel(type){return{pvc:'PersistentVolumeClaim',configmap:'ConfigMap',secret:'Secret',emptydir:'EmptyDir',shm:'Memory EmptyDir / SHM',hostpath:'HostPath',nfs:'NFS'}[type]||type}
  function setVolumeType(volume,type){const name=volume.name;Object.keys(volume).forEach(key=>delete volume[key]);volume.name=name;if(type==='pvc')volume.persistentVolumeClaim={claimName:''};if(type==='configmap')volume.configMap={name:''};if(type==='secret')volume.secret={secretName:''};if(type==='emptydir')volume.emptyDir={};if(type==='shm')volume.emptyDir={medium:'Memory',sizeLimit:'64Mi'};if(type==='hostpath')volume.hostPath={path:'/data',type:'DirectoryOrCreate'};if(type==='nfs')volume.nfs={server:'',path:'/exports'}}
  function volumeSourceFields(volume,type,i){if(type==='pvc')return `<label>PVC<select data-volume="${i}:claimName"><option value="">选择 PVC</option>${resourceOptions('persistentvolumeclaims',volume.persistentVolumeClaim.claimName)}</select></label>`;if(type==='configmap')return `<label>ConfigMap<select data-volume="${i}:sourceName"><option value="">选择 ConfigMap</option>${resourceOptions('configmaps',volume.configMap.name)}</select></label><label class="full">键到文件（每行 KEY=PATH）<textarea data-volume-input="${i}:items" class="mini-area">${e(itemsLines(volume.configMap.items))}</textarea></label>`;if(type==='secret')return `<label>Secret<select data-volume="${i}:sourceName"><option value="">选择 Secret</option>${resourceOptions('secrets',volume.secret.secretName)}</select></label><label class="full">键到文件（每行 KEY=PATH）<textarea data-volume-input="${i}:items" class="mini-area">${e(itemsLines(volume.secret.items))}</textarea></label>`;if(type==='shm')return `<label>大小限制<input data-volume-input="${i}:sizeLimit" value="${e(volume.emptyDir.sizeLimit||'64Mi')}"></label>`;if(type==='hostpath')return `<label>HostPath<input data-volume-input="${i}:path" value="${e(volume.hostPath.path||'')}"></label><label>Path 类型<select data-volume="${i}:pathType">${['','Directory','DirectoryOrCreate','File','FileOrCreate','Socket','CharDevice','BlockDevice'].map(value=>`<option value="${value}" ${volume.hostPath.type===value?'selected':''}>${value||'不指定'}</option>`).join('')}</select></label>`;if(type==='nfs')return `<label>NFS Server<input data-volume-input="${i}:server" value="${e(volume.nfs.server||'')}"></label><label>NFS Path<input data-volume-input="${i}:path" value="${e(volume.nfs.path||'')}"></label>`;return''}
  function setVolumeSource(volume,key,value){const type=volumeType(volume);if(type==='pvc'&&key==='claimName')volume.persistentVolumeClaim.claimName=value;if(type==='configmap'){if(key==='sourceName')volume.configMap.name=value;if(key==='items')volume.configMap.items=parseItems(value)}if(type==='secret'){if(key==='sourceName')volume.secret.secretName=value;if(key==='items')volume.secret.items=parseItems(value)}if(type==='shm'&&key==='sizeLimit')setOrDelete(volume.emptyDir,'sizeLimit',value);if(type==='hostpath'){if(key==='path')volume.hostPath.path=value;if(key==='pathType')setOrDelete(volume.hostPath,'type',value)}if(type==='nfs'){if(key==='server')volume.nfs.server=value;if(key==='path')volume.nfs.path=value}}
  function parseItems(value){return lines(value).map(line=>{const at=line.indexOf('=');return at>0?{key:line.slice(0,at).trim(),path:line.slice(at+1).trim()}:null}).filter(Boolean)}
  function itemsLines(items){return(items||[]).map(item=>`${item.key}=${item.path}`).join('\n')}
  function tolerationLines(items){return items.map(item=>[item.key||'',item.operator||'Equal',item.value||'',item.effect||'',item.tolerationSeconds??''].join('|')).join('\n')}
  function nodeLabelKeys(){return[...new Set(it('nodes').flatMap(node=>Object.keys(node.metadata.labels||{})))].sort()}
  function nodeLabelMap(){const result={};it('nodes').forEach(node=>Object.entries(node.metadata.labels||{}).forEach(([key,value])=>{result[key]||=new Set();result[key].add(value)}));return Object.fromEntries(Object.entries(result).sort(([a],[b])=>a.localeCompare(b)).map(([key,values])=>[key,[...values].sort()]))}
  function readAffinity(affinity){const nodeReq=affinity.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms?.[0]?.matchExpressions?.[0],nodePref=affinity.nodeAffinity?.preferredDuringSchedulingIgnoredDuringExecution?.[0]?.preference?.matchExpressions?.[0],nodeExpr=nodeReq||nodePref;let podMode='none',podTerm=null;if(affinity.podAffinity?.requiredDuringSchedulingIgnoredDuringExecution){podMode='required';podTerm=affinity.podAffinity.requiredDuringSchedulingIgnoredDuringExecution[0]}else if(affinity.podAffinity?.preferredDuringSchedulingIgnoredDuringExecution){podMode='preferred';podTerm=affinity.podAffinity.preferredDuringSchedulingIgnoredDuringExecution[0]?.podAffinityTerm}else if(affinity.podAntiAffinity?.requiredDuringSchedulingIgnoredDuringExecution){podMode='anti-required';podTerm=affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution[0]}else if(affinity.podAntiAffinity?.preferredDuringSchedulingIgnoredDuringExecution){podMode='anti-preferred';podTerm=affinity.podAntiAffinity.preferredDuringSchedulingIgnoredDuringExecution[0]?.podAffinityTerm}const podExpr=podTerm?.labelSelector?.matchExpressions?.[0],complex=Object.keys(affinity).length&&(!nodeExpr&&podMode==='none');return{nodeMode:complex?'preserve':nodeReq?'required':nodePref?'preferred':'none',nodeKey:nodeExpr?.key||'',nodeValues:nodeExpr?.values||[],podMode:complex?'preserve':podMode,podKey:podExpr?.key||'',podValue:podExpr?.values?.[0]||''}}
  function cleanManifest(value){const result=structuredClone(value);delete result.status;if(result.metadata){['managedFields','resourceVersion','uid','generation','creationTimestamp','selfLink'].forEach(key=>delete result.metadata[key]);if(result.metadata.annotations)delete result.metadata.annotations['deployment.kubernetes.io/revision']}return result}
})();
