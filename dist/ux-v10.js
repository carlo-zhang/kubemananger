(() => {
  // Keep validation feedback beside the form that produced it. This is
  // especially important for Kubernetes strict-decoding and immutable errors.
  modal = function(title, body, save, label = '保存') {
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card"><div class="manage-head"><h2>${e(title)}</h2><button class="close" type="button" aria-label="关闭">×</button></div>${body}<div class="form-error hidden" role="alert"></div><div class="form-footer"><button class="action-btn close" type="button">取消</button><button class="action-btn primary-action ok" type="button">${e(label)}</button></div></div>`;
    document.body.appendChild(overlay);
    const card = overlay.querySelector('.manage-card');
    const errorBox = overlay.querySelector('.form-error');
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.onclick = event => { if (event.target === overlay) overlay.remove(); };
    const submit = overlay.querySelector('.ok');
    submit.onclick = async () => {
      const original = submit.textContent;
      submit.disabled = true; submit.textContent = '校验处理中…'; overlay.classList.add('is-busy');
      errorBox.classList.add('hidden'); errorBox.textContent = '';
      try {
        await save(overlay); overlay.remove(); await load(false); toast('操作成功');
      } catch (error) {
        submit.disabled = false; submit.textContent = original; overlay.classList.remove('is-busy');
        errorBox.textContent = error.message || '操作失败'; errorBox.classList.remove('hidden');
        errorBox.scrollIntoView({block:'nearest'});
      }
    };
    card.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); submit.click(); }
    });
    requestAnimationFrame(() => card.querySelector('input:not([disabled]),select:not([disabled]),textarea:not([disabled])')?.focus());
    return overlay;
  };

  document.addEventListener('click', event => {
    document.querySelectorAll('.status-menu[open]').forEach(menu => { if (!menu.contains(event.target)) menu.removeAttribute('open'); });
  });
})();
