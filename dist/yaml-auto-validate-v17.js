(() => {
  const selectors = '.yaml-editor';
  function attach(textarea) {
    if (textarea.dataset.autoValidated) return;
    textarea.dataset.autoValidated = 'true';
    const card = textarea.closest('.manage-card');
    card?.querySelector('#validateOnly')?.remove();
    let status = card?.querySelector('.yaml-auto-status');
    if (!status) { status = document.createElement('div'); status.className = 'yaml-auto-status'; textarea.after(status); }
    let timer = 0, revision = 0;
    const validate = (immediate = false) => {
      clearTimeout(timer); const current = ++revision;
      const text = textarea.value.trim();
      if (!text) { status.className = 'yaml-auto-status hidden'; status.textContent = ''; return; }
      let jsonHasHeader = false;
      if (text.startsWith('{') || text.startsWith('[')) {
        try {
          const parsed = JSON.parse(text);
          const documents = Array.isArray(parsed) ? parsed : [parsed];
          jsonHasHeader = documents.length > 0 && documents.every(document => document && document.apiVersion && document.kind && document.metadata);
        } catch (_) {}
      }
      const hasHeader = jsonHasHeader || (/(^|\n)apiVersion\s*:\s*\S+/.test(text) && /(^|\n)kind\s*:\s*\S+/.test(text) && /(^|\n)metadata\s*:/.test(text));
      status.className = 'yaml-auto-status checking'; status.textContent = hasHeader ? '结构检查通过，正在校验 Kubernetes 字段…' : '缺少 apiVersion、kind 或 metadata';
      if (!hasHeader) { status.className = 'yaml-auto-status error'; return; }
      const runServerValidation = async () => {
        try {
          const result = await api('/api/validate', {method:'POST', headers:{'Content-Type':'text/yaml'}, body:textarea.value});
          if (current !== revision || !textarea.isConnected) return;
          let count = textarea.value.split(/^---\s*$/m).filter(part => part.trim()).length;
          if (/^[\s\r\n]*\[/.test(textarea.value)) { try { const documents=JSON.parse(textarea.value);if(Array.isArray(documents))count=documents.length } catch (_) {} }
          status.className = 'yaml-auto-status success'; status.textContent = `校验通过 · ${count} 个 YAML 文档${result.output ? ' · Server Dry-Run' : ''}`;
        } catch (error) {
          if (current !== revision || !textarea.isConnected) return;
          status.className = 'yaml-auto-status error'; status.textContent = error.message;
        }
      };
      if (immediate) runServerValidation(); else timer = setTimeout(runServerValidation, 300);
    };
    textarea.addEventListener('input', () => validate(false));
    textarea.addEventListener('paste', () => setTimeout(() => validate(true), 0));
    validate();
  }
  const scan = root => { if (root.matches?.(selectors)) attach(root); root.querySelectorAll?.(selectors).forEach(attach); };
  new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => node.nodeType === 1 && scan(node)))).observe(document.body, {childList:true,subtree:true});
  scan(document);
})();
