(() => {
  if (!window.Terminal || !window.FitAddon?.FitAddon) return;

  window.podTerminal = function(namespace, pod) {
    const containers = podContainers(namespace, pod);
    if (!containers.length) return toast('该 Pod 没有可连接的容器');
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card terminal-xterm-card"><div class="manage-head"><div><h2>容器控制台 · ${e(pod)}</h2><p>${e(namespace)} · 交互式 TTY</p></div><button class="close" type="button" aria-label="关闭终端">×</button></div><div class="terminal-toolbar"><label>容器<select id="xtermContainer">${containers.map(item => `<option value="${e(item.name)}">${e(item.name)}</option>`).join('')}</select></label><label>Shell<select id="xtermShell"><option value="/bin/sh">/bin/sh</option><option value="/bin/bash">/bin/bash</option></select></label><button class="action-btn primary-action" id="xtermConnect" type="button">重新连接</button><span class="terminal-session-status" id="xtermStatus">准备连接</span></div><div class="xterm-shell" id="xtermHost" aria-label="交互式容器终端"></div><div class="terminal-filebar"><input id="xtermRemotePath" value="/tmp/" aria-label="容器上传或下载路径"><input id="xtermFile" type="file" class="hidden"><button class="action-btn" id="xtermUpload" type="button">上传文件</button><button class="action-btn" id="xtermDownload" type="button">下载文件</button></div><div class="terminal-transfer-state" id="xtermTransfer"></div></div>`;
    document.body.append(overlay);

    const host = overlay.querySelector('#xtermHost');
    const status = overlay.querySelector('#xtermStatus');
    const transfer = overlay.querySelector('#xtermTransfer');
    const containerSelect = overlay.querySelector('#xtermContainer');
    const shellSelect = overlay.querySelector('#xtermShell');
    const terminal = new Terminal({
      allowTransparency: false,
      convertEol: true,
      cursorBlink: true,
      cursorStyle: 'block',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 14,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: {background:'#05090e',foreground:'#d2f4de',cursor:'#52e6eb',cursorAccent:'#05090e',selectionBackground:'#2a657888',black:'#111821',red:'#ff7b72',green:'#71dca2',yellow:'#e8c56b',blue:'#70a5ff',magenta:'#c78cff',cyan:'#5de2e7',white:'#e6edf3'}
    });
    const fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    fit.fit();

    let socket = null;
    let closed = false;
    const setStatus = (text, state = '') => {
      status.textContent = text;
      status.className = `terminal-session-status ${state}`.trim();
    };
    const setTransfer = (text, state = '') => {
      transfer.textContent = text;
      transfer.className = `terminal-transfer-state ${state}`.trim();
    };
    const closeSocket = () => {
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close(1000, 'reconnect');
      socket = null;
    };
    const connect = () => {
      closeSocket();
      terminal.reset();
      terminal.write(`\x1b[38;5;45m正在连接 ${namespace}/${pod}/${containerSelect.value}…\x1b[0m\r\n`);
      setStatus('连接中…');
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      const params = new URLSearchParams({cluster:currentClusterId, namespace, pod, container: containerSelect.value, shell: shellSelect.value, cols: String(terminal.cols), rows: String(terminal.rows)});
      socket = new WebSocket(`${protocol}://${location.host}/api/terminal?${params}`);
      socket.binaryType = 'arraybuffer';
      socket.onopen = () => {
        if (closed) return socket.close();
        terminal.reset();
        setStatus(`已连接 · ${containerSelect.value}`, 'connected');
        terminal.focus();
      };
      socket.onmessage = event => terminal.write(typeof event.data === 'string' ? event.data : new Uint8Array(event.data));
      socket.onerror = () => setStatus('连接异常', 'error');
      socket.onclose = event => {
        if (!closed) {
          setStatus('已断开', event.code === 1000 ? '' : 'error');
          terminal.write(`\r\n\x1b[90m[会话已断开${event.reason ? `：${event.reason}` : ''}]\x1b[0m\r\n`);
        }
      };
    };
    terminal.onData(value => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(value);
    });
    const observer = new ResizeObserver(() => {
      try { fit.fit(); } catch (_) {}
    });
    observer.observe(host);

    overlay.querySelector('#xtermConnect').onclick = connect;
    containerSelect.onchange = connect;
    shellSelect.onchange = connect;
    host.addEventListener('click', () => terminal.focus());
    overlay.querySelector('.close').onclick = () => {
      closed = true;
      closeSocket();
      observer.disconnect();
      terminal.dispose();
      overlay.remove();
    };

    const fileInput = overlay.querySelector('#xtermFile');
    overlay.querySelector('#xtermUpload').onclick = () => fileInput.click();
    fileInput.onchange = () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const button = overlay.querySelector('#xtermUpload');
      const form = new FormData();
      form.append('file', file);
      form.append('namespace', namespace);
      form.append('pod', pod);
      form.append('container', containerSelect.value);
      form.append('path', overlay.querySelector('#xtermRemotePath').value.trim() || '/tmp/');
      const xhr = new XMLHttpRequest();
      button.disabled = true;
      setTransfer(`上传 ${file.name} · 0%`);
      xhr.upload.onprogress = event => {
        if (event.lengthComputable) setTransfer(`上传 ${file.name} · ${Math.round(event.loaded / event.total * 100)}%`);
      };
      xhr.onload = () => {
        button.disabled = false;
        if (xhr.status >= 200 && xhr.status < 300) setTransfer(`${file.name} 上传完成`, 'success');
        else setTransfer(`上传失败：${xhr.responseText || xhr.statusText}`, 'error');
      };
      xhr.onerror = () => { button.disabled = false; setTransfer('上传连接中断', 'error'); };
      xhr.open('POST', '/api/file');
      xhr.setRequestHeader('X-Kubemanager-Cluster', currentClusterId);
      xhr.send(form);
    };
    overlay.querySelector('#xtermDownload').onclick = async () => {
      const path = overlay.querySelector('#xtermRemotePath').value.trim();
      if (!path || path.endsWith('/')) return setTransfer('请填写需要下载的完整文件路径', 'error');
      const button = overlay.querySelector('#xtermDownload');
      button.disabled = true;
      setTransfer(`正在下载 ${path}…`);
      try {
        const params = new URLSearchParams({namespace, pod, container: containerSelect.value, path});
        const response = await fetch(`/api/file?${params}`, {headers:{'X-Kubemanager-Cluster':currentClusterId}});
        if (!response.ok) throw Error(await response.text() || response.statusText);
        const blob = await response.blob();
        const href = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = href;
        link.download = path.split('/').filter(Boolean).at(-1) || 'download';
        link.click();
        setTimeout(() => URL.revokeObjectURL(href), 1000);
        setTransfer(`${link.download} 下载完成`, 'success');
      } catch (cause) {
        setTransfer(`下载失败：${cause.message}`, 'error');
      } finally {
        button.disabled = false;
      }
    };

    requestAnimationFrame(() => { fit.fit(); connect(); terminal.focus(); });
  };
})();
