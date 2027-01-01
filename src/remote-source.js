/** Where a `?url=` link gets its source. Only this site's own files load without asking. */
export function remoteSource(value,page){
  const url=new URL(value,page);
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('This link names an address that cannot be loaded.');
  return {href:url.href,host:url.host,own:url.origin===new URL(page).origin};
}
let open=null;
/** Ask before fetching from another site. Resolves true only when the reader presses Load. */
export function askToLoad({href,host},document=globalThis.document){
  open?.close();
  const dialog=open=document.createElement('dialog'),element=(tag,properties)=>Object.assign(document.createElement(tag),properties);
  dialog.id='remote-source';dialog.setAttribute('aria-labelledby','remote-source-title');
  const load=element('button',{type:'button',id:'remote-source-load',textContent:'Load from '+host}),cancel=element('button',{type:'button',textContent:'Cancel',autofocus:true});
  dialog.append(element('h2',{id:'remote-source-title',textContent:'Load this scene from another site?'}),
    element('p',{textContent:'The link keeps its source at '+href+'. That site will see your visit, and it can change the source at any time.'}),
    element('p',{textContent:'To share work without this step, use Share or Save to HashBin.'}),load,' ',cancel);
  dialog.querySelectorAll('p').forEach(paragraph=>{paragraph.style.overflowWrap='anywhere';});
  return new Promise(resolve=>{let accepted=false;
    load.onclick=()=>{accepted=true;dialog.close();};cancel.onclick=()=>dialog.close();
    dialog.addEventListener('close',()=>{dialog.remove();if(open===dialog)open=null;resolve(accepted);},{once:true});
    document.body.append(dialog);dialog.showModal();
  });
}
