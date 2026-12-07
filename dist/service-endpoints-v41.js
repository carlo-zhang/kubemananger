(() => {
  window.serviceDetail = function(namespace, name) {
    const service = it('services').find(item => ns(item) === namespace && item.metadata.name === name);
    if (!service) return toast('Service 已不存在');
    const selector = service.spec.selector || {};
    const hasSelector = Object.keys(selector).length > 0;
    const pods = hasSelector ? it('pods').filter(pod => ns(pod) === namespace && Object.entries(selector).every(([key, value]) => pod.metadata?.labels?.[key] === value)) : [];
    const slices = it('endpointslices.discovery.k8s.io').filter(slice => ns(slice) === namespace && slice.metadata?.labels?.['kubernetes.io/service-name'] === name);
    const endpoints = slices.length ? sliceEndpoints(slices) : legacyEndpoints(namespace, name);
    const ready = endpoints.filter(item => item.state === 'ready').length;
    const notReady = endpoints.filter(item => item.state === 'not-ready').length;
    const terminating = endpoints.filter(item => item.state === 'terminating').length;

    const overlay = document.createElement('div');
    overlay.className = 'manage-modal';
    overlay.innerHTML = `<div class="manage-card service-detail-card"><div class="manage-head"><div><h2>${e(name)}</h2><p>${e(namespace)} · ${slices.length ? `${slices.length} 个 EndpointSlice` : 'Endpoints 兼容视图'}</p></div><button class="close" type="button">×</button></div><div class="detail-metrics"><div><span>类型</span><b>${e(service.spec.type)}</b></div><div><span>Cluster IP</span><b>${e((service.spec.clusterIPs || [service.spec.clusterIP]).filter(Boolean).join(', ') || '—')}</b></div><div><span>${hasSelector ? '关联 Pod' : '选择器'}</span><b>${hasSelector ? pods.length : '无'}</b></div><div><span>后端地址</span><b>${endpoints.length}</b></div></div><div class="endpoint-health-grid"><div class="healthy"><span>Ready</span><b>${ready}</b></div><div class="unhealthy"><span>未就绪</span><b>${notReady}</b></div><div><span>终止中</span><b>${terminating}</b></div><div><span>地址族</span><b>${e([...new Set(endpoints.map(item => item.addressType))].join(' / ') || '—')}</b></div></div><div class="detail-grid"><section class="section-box"><h4>端口与选择器</h4><div class="detail-lines">${(service.spec.ports || []).map(port => `<div><span>${e(port.name || port.protocol)}</span><b>${e(port.port)} → ${e(port.targetPort)} / ${e(port.protocol)}</b></div>`).join('') || '<div>无端口</div>'}${Object.entries(selector).map(([key,value]) => `<div><span>${e(key)}</span><b>${e(value)}</b></div>`).join('') || '<div>无选择器</div>'}</div></section><section class="section-box"><h4>流量策略</h4><div class="detail-lines"><div><span>会话亲和</span><b>${e(service.spec.sessionAffinity || 'None')}</b></div><div><span>内部流量</span><b>${e(service.spec.internalTrafficPolicy || 'Cluster')}</b></div><div><span>外部流量</span><b>${e(service.spec.externalTrafficPolicy || '—')}</b></div><div><span>IP Family</span><b>${e((service.spec.ipFamilies || []).join(', ') || '—')}</b></div></div></section></div><section class="section-box"><div class="container-head"><div><h4>EndpointSlice 后端</h4><small>Ready / Serving / Terminating、节点与 Zone</small></div><span class="badge info">${endpoints.length} 个地址</span></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>地址</th><th>状态</th><th>目标</th><th>节点 / Zone</th><th>端口</th><th>地址族</th></tr></thead><tbody>${endpoints.map(endpointRow).join('') || '<tr><td colspan="6" class="empty-state">当前没有发现后端地址</td></tr>'}</tbody></table></div></section>${hasSelector ? `<section class="section-box"><div class="container-head"><div><h4>关联 Pods</h4><small>根据 Service selector 匹配</small></div><span class="badge info">${pods.length} 个</span></div><div class="table-wrap"><table class="resource-table"><thead><tr><th>Pod</th><th>状态</th><th>Pod IP</th><th>节点</th><th>操作</th></tr></thead><tbody>${pods.map(pod => `<tr><td class="resource-name clickable-name" onclick="podDetail('${e(namespace)}','${e(pod.metadata.name)}')"><b>${e(pod.metadata.name)}</b><span>${e((pod.spec.containers || []).map(item => item.name).join(', '))}</span></td><td>${badge(pod.status.phase === 'Running', pod.status.phase)}</td><td>${e(pod.status.podIP || '—')}</td><td>${e(pod.spec.nodeName || '—')}</td><td><div class="row-actions"><button onclick="podLogsV3('${e(namespace)}','${e(pod.metadata.name)}')">日志</button><button onclick="podTerminal('${e(namespace)}','${e(pod.metadata.name)}')">终端</button><button onclick="yaml('pod','${e(namespace)}','${e(pod.metadata.name)}')">YAML</button></div></td></tr>`).join('') || '<tr><td colspan="5" class="empty-state">没有匹配选择器的 Pod</td></tr>'}</tbody></table></div></section>` : ''}<div class="form-footer"><button class="action-btn port-forward-entry" id="serviceForward">端口转发</button><button class="action-btn" id="serviceEdit">表单更新</button><button class="action-btn" id="serviceYaml">查看 / 修改 YAML</button><button class="action-btn primary-action close">关闭</button></div></div>`;
    document.body.append(overlay);
    mergeBackendSections(overlay, namespace);
    overlay.querySelectorAll('.close').forEach(button => button.onclick = () => overlay.remove());
    overlay.querySelector('#serviceForward').onclick = () => servicePortForward(namespace, name);
    overlay.querySelector('#serviceEdit').onclick = () => { overlay.classList.add('operation-context-parent'); serviceUpdateForm(namespace, name); };
    overlay.querySelector('#serviceYaml').onclick = () => yaml('service', namespace, name);
  };

  function mergeBackendSections(overlay, namespace) {
    const sections = [...overlay.querySelectorAll(".section-box")];
    const endpointsSection = sections.find(section => section.querySelector("h4")?.textContent === "EndpointSlice 后端");
    const podsSection = sections.find(section => section.querySelector("h4")?.textContent === "关联 Pods");
    if (!endpointsSection) return;

    const table = endpointsSection.querySelector("table");
    const body = table?.tBodies?.[0];
    if (!table || !body) return;
    endpointsSection.classList.add("service-backend-section");
    endpointsSection.querySelector("h4").textContent = "后端";
    const hint = endpointsSection.querySelector(".container-head small");
    if (hint) hint.textContent = "EndpointSlice 地址与关联 Pod";
    const addressCount = [...body.rows].filter(row => !row.querySelector(".empty-state")).length;
    const podRows = [...(podsSection?.querySelectorAll("tbody tr") || [])].filter(row => !row.querySelector(".empty-state"));
    const podByName = new Map(it("pods").filter(pod => ns(pod) === namespace).map(pod => [pod.metadata.name, pod]));
    const podByIP = new Map([...podByName.values()].flatMap(pod =>
      [pod.status?.podIP, ...(pod.status?.podIPs || []).map(item => item.ip)]
        .filter(Boolean).map(address => [address, pod])
    ));
    const seen = new Set();
    const header = document.createElement("th");
    header.textContent = "操作";
    table.tHead?.rows[0]?.append(header);

    for (const row of [...body.rows]) {
      const empty = row.querySelector(".empty-state");
      if (empty) { empty.colSpan = 7; continue; }
      const address = row.cells[0]?.querySelector("code")?.textContent?.trim();
      const targetName = row.cells[2]?.querySelector("b")?.textContent?.trim();
      const targetKind = row.cells[2]?.querySelector("small")?.textContent?.trim();
      const pod = (targetKind === "Pod" && podByName.get(targetName)) || podByIP.get(address);
      if (pod) {
        seen.add(pod.metadata.name);
        const target = row.cells[2]?.querySelector("b");
        if (target) {
          const link = document.createElement("button");
          link.type = "button";
          link.className = "service-backend-pod";
          link.textContent = pod.metadata.name;
          link.title = pod.metadata.name;
          link.onclick = () => podDetail(namespace, pod.metadata.name);
          target.replaceWith(link);
        }
      }
      row.append(podActionCell(namespace, pod));
    }

    for (const sourceRow of podRows) {
      const podName = sourceRow.cells[0]?.querySelector("b")?.textContent?.trim();
      if (!podName || seen.has(podName)) continue;
      const pod = podByName.get(podName);
      if (!pod) continue;
      seen.add(podName);
      const row = body.insertRow();
      row.className = "service-backend-unlisted";
      const address = pod.status?.podIP || "—";
      const identity = row.insertCell();
      const code = document.createElement("code");
      code.textContent = address;
      identity.append(code);
      const state = row.insertCell();
      [...sourceRow.cells[1].childNodes].forEach(node => state.append(node.cloneNode(true)));
      const target = row.insertCell();
      const link = document.createElement("button");
      link.type = "button";
      link.className = "service-backend-pod";
      link.textContent = podName;
      link.title = podName;
      link.onclick = () => podDetail(namespace, podName);
      target.append(link);
      const note = document.createElement("small");
      note.textContent = "Pod · 未进入 EndpointSlice";
      target.append(note);
      row.insertCell().textContent = pod.spec?.nodeName || "—";
      row.insertCell().textContent = "—";
      row.insertCell().textContent = address === "—" ? "—" : address.includes(":") ? "IPv6" : "IPv4";
      row.append(podActionCell(namespace, pod));
    }

    if (seen.size && addressCount === 0) body.querySelector(".empty-state")?.closest("tr")?.remove();
    const count = endpointsSection.querySelector(".container-head .badge");
    if (count) count.textContent = addressCount + " 个地址 · " + seen.size + " 个 Pod";
    podsSection?.remove();
  }

  function podActionCell(namespace, pod) {
    const cell = document.createElement("td");
    if (!pod) { cell.textContent = "—"; return cell; }
    const actions = document.createElement("div");
    actions.className = "row-actions service-backend-actions";
    for (const [label, open] of [
      ["日志", () => podLogsV3(namespace, pod.metadata.name)],
      ["终端", () => podTerminal(namespace, pod.metadata.name)],
      ["YAML", () => yaml("pod", namespace, pod.metadata.name)]
    ]) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.onclick = open;
      actions.append(button);
    }
    cell.append(actions);
    return cell;
  }

  function sliceEndpoints(slices) {
    return slices.flatMap(slice => {
      const ports = (slice.ports || []).map(port => `${port.name || port.protocol || 'port'}:${port.port || '—'}/${port.protocol || 'TCP'}`).join(', ');
      return (slice.endpoints || []).flatMap(endpoint => {
        const state = endpoint.conditions?.terminating === true ? 'terminating' : endpoint.conditions?.ready === false || endpoint.conditions?.serving === false ? 'not-ready' : 'ready';
        const zones = [endpoint.zone, ...(endpoint.hints?.forZones || []).map(item => item.name)].filter(Boolean);
        return (endpoint.addresses || []).map(address => ({address, addressType:slice.addressType || 'IP', state, serving:endpoint.conditions?.serving, target:endpoint.targetRef, node:endpoint.nodeName, zones:[...new Set(zones)], ports}));
      });
    });
  }

  function legacyEndpoints(namespace, name) {
    const resource = it('endpoints').find(item => ns(item) === namespace && item.metadata.name === name);
    return (resource?.subsets || []).flatMap(subset => {
      const ports = (subset.ports || []).map(port => `${port.name || port.protocol || 'port'}:${port.port || '—'}/${port.protocol || 'TCP'}`).join(', ');
      const make = (address, state) => ({address:address.ip, addressType:address.ip?.includes(':') ? 'IPv6' : 'IPv4', state, serving:state === 'ready', target:address.targetRef, node:address.nodeName, zones:[], ports});
      return [...(subset.addresses || []).map(item => make(item, 'ready')), ...(subset.notReadyAddresses || []).map(item => make(item, 'not-ready'))];
    });
  }

  function endpointRow(item) {
    const state = item.state === 'ready' ? ['Ready',''] : item.state === 'terminating' ? ['Terminating','warning'] : ['NotReady','warning'];
    return `<tr><td><div class="endpoint-addresses"><code>${e(item.address)}</code></div></td><td><span class="badge ${state[1]}">${state[0]}</span>${item.serving === true && item.state !== 'ready' ? '<br><small>Serving</small>' : ''}</td><td><div class="endpoint-target"><b>${e(item.target?.name || '—')}</b><small>${e(item.target?.kind || '未关联对象')}</small></div></td><td>${e(item.node || '—')}<br><small>${e(item.zones.join(', ') || '—')}</small></td><td>${e(item.ports || '—')}</td><td>${e(item.addressType)}</td></tr>`;
  }
})();
