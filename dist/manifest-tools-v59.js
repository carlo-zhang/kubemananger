(() => {
  const endpoint = '/api/manifest-format';
  const detectFormat = value => /^[\s\r\n]*[\[{]/.test(String(value || '')) ? 'json' : 'yaml';

  async function formatDocument(value, output) {
    const target = String(output || '').toLowerCase();
    if (!['yaml', 'json'].includes(target)) throw Error('清单格式只能是 YAML 或 JSON');
    const result = await api(`${endpoint}?output=${target}`, {
      method: 'POST',
      headers: {'Content-Type': 'text/yaml'},
      body: String(value || '')
    });
    return result.output;
  }

  async function parseOne(value) {
    const converted = JSON.parse(await formatDocument(value, 'json'));
    if (Array.isArray(converted)) throw Error('此处只能更新一个资源对象，不能包含多个 YAML 文档');
    if (!converted || typeof converted !== 'object') throw Error('清单根节点必须是资源对象');
    return converted;
  }

  function updateMode(shell, mode) {
    if (!shell) return;
    shell.dataset.manifestFormat = mode;
    shell.querySelectorAll('[data-manifest-output]').forEach(button => {
      const active = button.dataset.manifestOutput === mode;
      button.classList.toggle('on', active);
      button.setAttribute('aria-pressed', String(active));
    });
  }

  async function convertTextarea(textarea, output, options = {}) {
    const shell = textarea.closest('.manifest-editor-shell');
    const original = textarea.value;
    if (!original.trim()) throw Error('请先输入资源清单');
    shell?.classList.add('busy');
    shell?.querySelectorAll('.manifest-tools button').forEach(button => button.disabled = true);
    try {
      const formatted = await formatDocument(original, output);
      if (options.guardValue && textarea.value !== original) return textarea.value;
      textarea.value = formatted;
      updateMode(shell, output);
      textarea.dispatchEvent(new Event('input', {bubbles: true}));
      if (!options.quiet && typeof toast === 'function') toast(output === 'yaml' ? '已转换并格式化为 YAML' : '已转换并格式化为 JSON');
      return formatted;
    } catch (cause) {
      if (!options.quiet && typeof toast === 'function') toast(cause.message);
      throw cause;
    } finally {
      shell?.classList.remove('busy');
      shell?.querySelectorAll('.manifest-tools button').forEach(button => button.disabled = false);
    }
  }

  function attach(textarea) {
    if (textarea.dataset.manifestTools || textarea.readOnly || textarea.dataset.manifestTools === 'off') return;
    textarea.dataset.manifestTools = 'true';
    const shell = document.createElement('div');
    shell.className = 'manifest-editor-shell';
    const toolbar = document.createElement('div');
    toolbar.className = 'manifest-tools';
    toolbar.innerHTML = `<span>清单格式</span><div class="manifest-format-switch"><button type="button" data-manifest-output="yaml" aria-pressed="false">YAML</button><button type="button" data-manifest-output="json" aria-pressed="false">JSON</button></div><button class="manifest-format-action" type="button" data-manifest-format>格式化</button>`;
    const existingStatus = textarea.nextElementSibling?.classList.contains('yaml-auto-status') ? textarea.nextElementSibling : null;
    textarea.before(shell);
    shell.append(toolbar, textarea);
    if (existingStatus) shell.append(existingStatus);
    updateMode(shell, detectFormat(textarea.value));

    toolbar.querySelectorAll('[data-manifest-output]').forEach(button => button.onclick = () => {
      convertTextarea(textarea, button.dataset.manifestOutput).catch(() => {});
    });
    toolbar.querySelector('[data-manifest-format]').onclick = () => {
      convertTextarea(textarea, detectFormat(textarea.value)).catch(() => {});
    };
    textarea.addEventListener('input', () => updateMode(shell, detectFormat(textarea.value)));

    if (textarea.value.trim() && detectFormat(textarea.value) === 'json') {
      convertTextarea(textarea, 'yaml', {quiet: true, guardValue: true}).catch(() => {});
    }
  }

  const scan = root => {
    if (root.matches?.('textarea.yaml-editor')) attach(root);
    root.querySelectorAll?.('textarea.yaml-editor').forEach(attach);
  };
  new MutationObserver(records => records.forEach(record => record.addedNodes.forEach(node => {
    if (node.nodeType === 1) scan(node);
  }))).observe(document.body, {childList: true, subtree: true});
  scan(document);

  window.kubemanagerManifestTools = {formatDocument, parseOne, convertTextarea, detectFormat};
})();
