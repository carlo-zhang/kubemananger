(() => {
  window.listPagerMarkup = ({total, page, size, id}) => {
    const pages = Math.max(1, Math.ceil(total / size));
    return `<span>共 ${Number(total)} 项</span>
      <label>每页<select id="${id}" aria-label="每页显示条数">${[10,20,50,100].map(n =>
        `<option value="${n}" ${n === size ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
      <button class="action-btn" type="button" data-delta="-1" ${page <= 1 ? 'disabled' : ''}>上一页</button>
      <b>${Number(page)} / ${pages}</b>
      <button class="action-btn" type="button" data-delta="1" ${page >= pages ? 'disabled' : ''}>下一页</button>`;
  };

  window.renderListPager = (node, options) => {
    const {change,resize} = options;
    node.classList.remove('pagination');
    node.classList.add('resource-pager-v65','list-pager');
    node.innerHTML = listPagerMarkup(options);
    node.querySelector('select').onchange = event => resize(Number(event.target.value));
    const [prev,next] = node.querySelectorAll('button');
    prev.onclick = () => change(-1);
    next.onclick = () => change(1);
  };
})();
