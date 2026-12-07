(() => {
  const previousClusters=clusters;
  clusters=function(){
    const html=previousClusters();
    setTimeout(()=>document.querySelectorAll('#moduleView tbody tr').forEach(row=>{
      const name=row.querySelector('.resource-name b')?.textContent;
      const node=it('nodes').find(item=>item.metadata.name===name);
      const badge=row.children[3]?.querySelector('.badge');
      if(!node||!badge)return;
      badge.classList.add('node-label-count');
      badge.title=Object.entries(node.metadata.labels||{}).map(([key,value])=>`${key}=${value}`).join('\n');
    }),0);
    return html;
  };
})();
