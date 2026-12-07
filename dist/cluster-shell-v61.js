(() => {
  if (!window.Terminal || !window.FitAddon?.FitAddon) return;

  window.openClusterShell = function() {
    if (window.kubemanagerCurrentUser?.role !== 'admin') return toast('仅平台管理员可以使用集群控制台');
    const cluster = (window.kubemanagerClusters?.() || []).find(item => item.id === currentClusterId);
    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card terminal-xterm-card cluster-shell-card"><div class="manage-head"><div><h2>集群控制台 · ${e(cluster?.name || currentClusterId)}</h2><p>${e(currentClusterId)} · 使用当前集群凭据</p></div><button class="close" type="button" aria-label="关闭集群控制台">×</button></div><div class="terminal-toolbar cluster-shell-toolbar"><div class="cluster-shell-warning"><b>管理员会话</b><span>会话的打开与关闭会写入操作审计。</span></div><button class="action-btn primary-action" id="clusterShellReconnect" type="button">重新连接</button><span class="terminal-session-status" id="clusterShellStatus">准备连接</span></div><div class="xterm-shell" id="clusterShellHost" aria-label="交互式集群控制台"></div></div>`;
    document.body.append(overlay);
    const host = overlay.querySelector('#clusterShellHost');
    const status = overlay.querySelector('#clusterShellStatus');
    const terminal = new Terminal({convertEol:true,cursorBlink:true,cursorStyle:'block',fontFamily:'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',fontSize:14,lineHeight:1.2,scrollback:8000,theme:{background:'#05090e',foreground:'#d2f4de',cursor:'#52e6eb',selectionBackground:'#2a657888',red:'#ff7b72',green:'#71dca2',yellow:'#e8c56b',blue:'#70a5ff',magenta:'#c78cff',cyan:'#5de2e7',white:'#e6edf3'}});
    const fit = new FitAddon.FitAddon();
    terminal.loadAddon(fit); terminal.open(host); fit.fit();
    let socket = null, closed = false;
    const setStatus = (text,state='') => {status.textContent=text;status.className=`terminal-session-status ${state}`.trim()};
    const disconnect = () => {if(socket && socket.readyState<WebSocket.CLOSING)socket.close(1000,'close');socket=null};
    const connect = () => {
      disconnect(); terminal.reset(); terminal.write(`\x1b[38;5;45m正在连接 ${cluster?.name||currentClusterId}…\x1b[0m\r\n`); setStatus('连接中…');
      const protocol=location.protocol==='https:'?'wss':'ws',params=new URLSearchParams({cluster:currentClusterId,cols:String(terminal.cols),rows:String(terminal.rows)});
      socket=new WebSocket(`${protocol}://${location.host}/api/cluster-terminal?${params}`);socket.binaryType='arraybuffer';
      socket.onopen=()=>{if(closed)return socket.close();terminal.reset();setStatus('已连接','connected');terminal.focus()};
      socket.onmessage=event=>terminal.write(typeof event.data==='string'?event.data:new Uint8Array(event.data));
      socket.onerror=()=>setStatus('连接异常','error');
      socket.onclose=event=>{if(!closed){setStatus('已断开',event.code===1000?'':'error');terminal.write(`\r\n\x1b[90m[集群控制台已断开${event.reason?`：${event.reason}`:''}]\x1b[0m\r\n`)}};
    };
    terminal.onData(value=>{if(socket?.readyState===WebSocket.OPEN)socket.send(value)});
    // Xterm's textarea lives inside the shell host. Capture Tab before its
    // browser focus-navigation default and send the terminal key only once.
    host.addEventListener('keydown', event => {
      if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || !host.contains(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (socket?.readyState === WebSocket.OPEN) socket.send(event.shiftKey ? '\x1b[Z' : '\t');
      terminal.focus();
    }, true);
    const observer=new ResizeObserver(()=>{try{fit.fit()}catch(_){}});observer.observe(host);
    host.addEventListener('click',()=>terminal.focus());overlay.querySelector('#clusterShellReconnect').onclick=()=>{connect();terminal.focus()};
    overlay.querySelector('.close').onclick=()=>{closed=true;disconnect();observer.disconnect();terminal.dispose();overlay.remove()};
    requestAnimationFrame(()=>{fit.fit();connect();terminal.focus()});
  };

  window.openClusterConsole = window.openClusterShell;
})();
