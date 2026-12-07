(() => {
  const adminViewV35 = adminView;
  adminView = function() {
    const base = adminViewV35();
    return base.replace(
      '<button data-admin-tab="audit">操作审计</button>',
      '<button data-admin-tab="audit">操作审计</button><button data-admin-tab="forwards">GPU 与端口转发</button>'
    ) + `<section data-admin-pane="forwards" class="hidden">
      <div class="module-filterbar"><div class="forward-session-summary"><b id="forwardSessionCount">0</b><span>个活动会话</span></div><button class="action-btn" id="forwardSessionRefresh" type="button">刷新</button></div>
      <article class="panel"><div class="table-wrap"><table class="resource-table human-table"><thead><tr><th>Service</th><th>命名空间</th><th>端口</th><th>启动时间</th><th>访问地址</th><th>操作</th></tr></thead><tbody id="forwardSessionRows"><tr><td colspan="6" class="empty-state">正在读取端口转发会话…</td></tr></tbody></table></div></article>
      <article class="panel forward-gpu-config-v72">
        <div class="forward-gpu-heading-v73"><h2>GPU 资源识别</h2><p>按节点标签识别 GPU 类型，并可关联 Kubernetes 扩展资源键。</p></div>
        <form id="forwardGPUForm" class="forward-gpu-form-v73">
          <div class="forward-gpu-rules-head-v74"><span>GPU 类型显示名</span><span>节点标签键</span><span>节点标签值</span><span>扩展资源键（可选）</span><span></span></div>
          <div id="forwardGPURules" class="forward-gpu-rules-v74"></div>
          <div class="forward-gpu-actions-v73"><span id="forwardGPUMessage"></span><button class="action-btn" id="forwardGPUAddRule" type="button">＋ 添加规则</button><button class="action-btn primary-action" type="submit">保存 GPU 配置</button></div>
        </form>
      </article>
    </section>`;
  };

  const loadAdminV35 = loadAdmin;
  loadAdmin = async function() {
    await loadAdminV35();
    await Promise.allSettled([loadForwardGPUSettings(), loadForwardSessions()]);
  };

  async function readBrandingSettings() {
    const response = await fetch('/api/platform-branding', {headers:{Accept:'application/json'}});
    const settings = await response.json();
    if (!response.ok) throw new Error(settings.error || 'GPU 配置读取失败');
    return settings;
  }

  function legacyGPURules(settings) {
    const key = String(settings.gpuLabelKey || 'gpu-mode').trim() || 'gpu-mode';
    const resourceKey = value => /nvidia/i.test(value) ? 'nvidia.com/gpu' : /amd/i.test(value) ? 'amd.com/gpu' : /intel/i.test(value) ? 'gpu.intel.com/i915' : '';
    const rules = String(settings.gpuLabelValues || 'nvidia-gpu:NVIDIA GPU').split(/\r?\n/).map(line => {
      const separator = line.indexOf(':');
      const labelValue = (separator < 0 ? line : line.slice(0, separator)).trim();
      const type = (separator < 0 ? line : line.slice(separator + 1)).trim() || labelValue;
      return labelValue ? {type, labelKey:key, labelValue, resourceKey:resourceKey(`${type} ${labelValue}`)} : null;
    }).filter(Boolean);
    return rules.length ? rules : [
      {type:'NVIDIA GPU', labelKey:'gpu-mode', labelValue:'nvidia-gpu', resourceKey:'nvidia.com/gpu'}
    ];
  }

  function gpuRules(settings) {
    const rules = Array.isArray(settings?.gpuLabelRules) ? settings.gpuLabelRules : [];
    return rules.length ? rules.map(rule => ({
      type:String(rule.type || '').trim(), labelKey:String(rule.labelKey || '').trim(),
      labelValue:String(rule.labelValue || '').trim(), resourceKey:String(rule.resourceKey || '').trim()
    })) : legacyGPURules(settings || {});
  }

  function renderGPURules(rules) {
    const host = document.querySelector('#forwardGPURules');
    if (!host) return;
    host.innerHTML = rules.map((rule, index) => `<div class="forward-gpu-rule-v74" data-gpu-rule="${index}">
      <label><span>GPU 类型显示名</span><input data-gpu-field="type" maxlength="80" value="${e(rule.type)}" placeholder="NVIDIA GPU" required></label>
      <label><span>节点标签键</span><input data-gpu-field="labelKey" maxlength="253" value="${e(rule.labelKey)}" placeholder="gpu-mode" required></label>
      <label><span>节点标签值</span><input data-gpu-field="labelValue" maxlength="63" value="${e(rule.labelValue)}" placeholder="nvidia-gpu" required></label>
      <label><span>扩展资源键（可选）</span><input data-gpu-field="resourceKey" maxlength="253" value="${e(rule.resourceKey)}" placeholder="nvidia.com/gpu"></label>
      <button class="icon-btn danger" data-remove-gpu-rule="${index}" type="button" title="删除规则" aria-label="删除 GPU 规则">−</button>
    </div>`).join('') || '<div class="empty-state forward-gpu-empty-v74">尚未配置 GPU 识别规则</div>';
  }

  function collectGPURules(form) {
    return [...form.querySelectorAll('[data-gpu-rule]')].map(row => ({
      type:row.querySelector('[data-gpu-field="type"]').value.trim(),
      labelKey:row.querySelector('[data-gpu-field="labelKey"]').value.trim(),
      labelValue:row.querySelector('[data-gpu-field="labelValue"]').value.trim(),
      resourceKey:row.querySelector('[data-gpu-field="resourceKey"]').value.trim()
    }));
  }

  window.loadForwardGPUSettings = async function() {
    const form = document.querySelector('#forwardGPUForm');
    if (!form) return;
    const message = form.querySelector('#forwardGPUMessage');
    try {
      const settings = await readBrandingSettings();
      window.kubemanagerBrandingSettings = settings;
      renderGPURules(gpuRules(settings));
      message.textContent = '';
      message.classList.remove('error');
    } catch (cause) {
      message.textContent = cause.message;
      message.classList.add('error');
    }
  };

  async function saveForwardGPUSettings(form) {
    const button = form.querySelector('button[type="submit"]');
    const message = form.querySelector('#forwardGPUMessage');
    button.disabled = true;
    message.textContent = '';
    message.classList.remove('error');
    try {
      const current = await readBrandingSettings();
      const rules = collectGPURules(form);
      if (!rules.length) throw new Error('至少保留一条 GPU 识别规则');
      const legacyKey = rules[0].labelKey || 'gpu-mode';
      const payload = {
        ...current,
        gpuLabelRules: rules,
        gpuLabelKey: legacyKey,
        gpuLabelValues: rules.filter(rule => rule.labelKey === legacyKey).map(rule => `${rule.labelValue}:${rule.type}`).join('\n')
      };
      delete payload.updatedAt;
      const result = await api('/api/platform-branding', {method:'PUT', body:JSON.stringify(payload)});
      const settings = result.settings || payload;
      window.kubemanagerBrandingSettings = settings;
      document.dispatchEvent(new CustomEvent('kubemanager:brandingchange', {detail:settings}));
      message.textContent = '已保存';
      toast('GPU 识别配置已保存');
    } catch (cause) {
      message.textContent = cause.message;
      message.classList.add('error');
    } finally {
      button.disabled = false;
    }
  }

  window.loadForwardSessions = async function() {
    const body = document.querySelector('#forwardSessionRows');
    if (!body) return;
    try {
      const result = await api('/api/port-forward');
      const items = (result.items || []).sort((a,b) => new Date(b.startedAt) - new Date(a.startedAt));
      const count = document.querySelector('#forwardSessionCount');
      if (count) count.textContent = items.length;
      body.innerHTML = items.map(item => {
        const absolute = new URL(item.url, location.origin).href;
        return `<tr><td><b>${e(item.service)}</b></td><td>${e(item.namespace)}</td><td>${e(item.port)}</td><td>${e(new Date(item.startedAt).toLocaleString())}</td><td><code class="forward-session-url" title="${e(absolute)}">${e(absolute)}</code></td><td><div class="row-actions"><button onclick="window.open('${e(item.url)}','_blank','noopener')">打开</button><button onclick="copyForwardSession('${e(absolute)}')">复制</button><button class="danger" onclick="stopForwardSession('${e(item.id)}')">停止</button></div></td></tr>`;
      }).join('') || '<tr><td colspan="6" class="empty-state">当前没有活动的端口转发会话</td></tr>';
    } catch (cause) {
      body.innerHTML = `<tr><td colspan="6" class="empty-state">读取失败：${e(cause.message)}</td></tr>`;
    }
  };

  window.copyForwardSession = async url => {
    try { await navigator.clipboard.writeText(url); toast('访问地址已复制'); }
    catch (_) { toast('浏览器未允许写入剪贴板'); }
  };
  window.stopForwardSession = async id => {
    const accepted = window.platformConfirmAction
      ? await platformConfirmAction({title:'停止端口转发', context:id, heading:'连接将立即中断', description:'使用该访问地址的会话会立即失效。', warning:true, submitLabel:'停止会话'})
      : window.confirm('确认停止这个端口转发会话？');
    if (!accepted) return;
    try { await api(`/api/port-forward?id=${encodeURIComponent(id)}`, {method:'DELETE'}); await loadForwardSessions(); toast('端口转发已停止'); }
    catch (cause) { toast(cause.message); }
  };

  document.addEventListener('submit', event => {
    if (event.target.id !== 'forwardGPUForm') return;
    event.preventDefault();
    saveForwardGPUSettings(event.target);
  });
  document.addEventListener('click', event => {
    if (event.target.id === 'forwardSessionRefresh') loadForwardSessions();
    if (event.target.id === 'forwardGPUAddRule') {
      const form = event.target.closest('form');
      const rules = collectGPURules(form);
      rules.push({type:'', labelKey:'', labelValue:'', resourceKey:''});
      renderGPURules(rules);
      form.querySelector('[data-gpu-rule]:last-child input')?.focus();
    }
    const remove = event.target.closest('[data-remove-gpu-rule]');
    if (remove) {
      const form = remove.closest('form');
      const rules = collectGPURules(form);
      rules.splice(Number(remove.dataset.removeGpuRule), 1);
      renderGPURules(rules);
    }
    if (event.target.dataset.adminTab === 'forwards' || event.target.dataset.admin === 'forwards') {
      Promise.allSettled([loadForwardGPUSettings(), loadForwardSessions()]);
    }
  });
})();
