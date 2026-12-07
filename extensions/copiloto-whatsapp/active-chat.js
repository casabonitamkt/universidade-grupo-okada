(() => {
  if (globalThis.okadaCopilotListenerInstalled) return;
function* visibleContactHeadings(){
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  for(let heading=walker.nextNode();heading;heading=walker.nextNode()){
    if(!['Dados do contato','Contact info'].includes(heading.nodeValue.trim()))continue;
    if(heading.parentElement.getClientRects().length)yield heading.parentElement;
  }
}

// The contact details view can replace the chat area on narrow windows.
function readContactDetails(row){
  if(!row)return null;
  const labels=new Set([...row.querySelectorAll('[title]')].map(node=>node.getAttribute('title')));
  if(!labels.size)return null;
  for(const heading of visibleContactHeadings()){
    let panel=heading;
    for(let depth=0;panel&&depth<8;depth++,panel=panel.parentElement){
      if(panel===document.body||panel.contains(row)||panel.querySelector('#pane-side'))break;
      const profile=panel.querySelectorAll('span, div, h1, h2, h3');
      const phones=new Set();
      let hasName=false;
      for(const element of profile){
        if(element.childElementCount||!element.getClientRects().length)continue;
        const value=element.textContent.trim();
        if(labels.has(value))hasName=true;
        if(/^\+\d[\d() -]{8,21}\d$/.test(value)){
          const digits=value.replace(/\D/g,'');
          if(digits.length>=10&&digits.length<=15)phones.add(digits);
        }
      }
      if(hasName&&phones.size)return phones.size===1?{phone:[...phones][0],panel}:null;
    }
  }
  return null;
}

// Reads identifiers from the active conversation, never message text.
function readActiveChat(){
  const main=document.querySelector('#main');
  const header=main?.querySelector('header');
  const title=header?.querySelector('[data-testid="conversation-info-header-chat-title"], span[title][dir="auto"]');
  const label=(title?.getAttribute('title')||title?.textContent||'').trim();
  const selected=[...document.querySelectorAll('#pane-side [aria-selected="true"]')];
  const row=selected.length===1?selected[0]:null;
  const detailsPhone=readContactDetails(row)?.phone;
  if(!label)return detailsPhone?{phone:detailsPhone}:{reason:'no-chat'};
  const rowMatches=row&&[...row.querySelectorAll('[title]')].some(node=>node.getAttribute('title')===label);
  const rowIds=rowMatches?[row,...row.querySelectorAll('[data-id]')].map(node=>node.getAttribute('data-id')):[];
  // A typed identifier on the selected row can be available even with an empty history.
  if(rowMatches){
    for(const element of [row,...row.querySelectorAll('[data-jid]')]){
      rowIds.push(element.getAttribute('data-jid'));
    }
  }
  const messages=[...main.querySelectorAll('[data-id]')];
  const remoteIds=messages.map(node=>node.getAttribute('data-id')?.match(/^(?:(?:true|false)_)?(\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter))(?:_|$)/)?.[1]);
  const ids=[...new Set([...rowIds,...remoteIds].filter(id=>/^\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter)$/.test(id||'')))];
  if(ids.some(id=>/@(?:g\.us|broadcast|newsletter)$/.test(id)))return {reason:'unsupported'};
  const phones=new Set(ids.map(id=>id.match(/^(\d{10,15})@(?:c\.us|s\.whatsapp\.net)$/)?.[1]).filter(Boolean));
  if(/^\+?[\d() -]{10,23}$/.test(label)){
    const digits=label.replace(/\D/g,'');
    if(digits.length>=10&&digits.length<=15)phones.add(digits);
  }
  for(const anchor of header.querySelectorAll('a[href^="tel:"], a[href^="https://wa.me/"]')){
    const destination=anchor.getAttribute('href').match(/^(?:tel:|https:\/\/wa\.me\/)(\+?[\d() -]{10,23})$/)?.[1];
    const digits=destination?.replace(/\D/g,'');
    if(digits?.length>=10&&digits.length<=15)phones.add(digits);
  }
  if(detailsPhone&&rowMatches)phones.add(detailsPhone);
  const privateIds=ids.filter(id=>/^\d+@lid$/.test(id));
  if(phones.size===0&&privateIds.length===1)return {reason:'private-id',privateId:privateIds[0],label};
  if(phones.size!==1){
    if(phones.size||privateIds.length)return {reason:'ambiguous'};
    return {reason:'no-phone',label};
  }
  return {phone:[...phones][0]};
}

// Retain a verified number only for the current visible selection.
let contactProbe;
let probeStatus='not_attempted';
let visibleConversation;
function selectedChatRow(){
  const rows=document.querySelectorAll('#pane-side [aria-selected="true"]');
  return rows.length===1?rows[0]:null;
}

function rowHasTitle(row,label){
  return [...row.querySelectorAll('[title]')].some(node=>node.getAttribute('title')===label);
}

function followActiveChat(){
  const chat=readActiveChat();
  const row=selectedChatRow();
  const title=document.querySelector('#main header [data-testid="conversation-info-header-chat-title"], #main header span[title][dir="auto"]');
  const label=(title?.getAttribute('title')||title?.textContent||'').trim();
  if(contactProbe&&(contactProbe.row!==row||!rowHasTitle(row,contactProbe.label)||(label&&contactProbe.label!==label))){
    contactProbe=null;
    probeStatus='not_attempted';
  }
  if(chat.phone||chat.reason!=='no-phone'||!row||!label)return chat;
  if(contactProbe)return contactProbe.phone?{phone:contactProbe.phone}:chat;
  if(!rowHasTitle(row,label)){
    probeStatus='selected_title_mismatch';
    return chat;
  }

  if(!visibleContactHeadings().next().done){
    probeStatus='details_already_open';
    return chat;
  }
  const probe={row,label,phone:null};
  contactProbe=probe;
  probeStatus='opening';
  title.click();
  const deadline=Date.now()+1600;
  function finish(){
    if(contactProbe!==probe||selectedChatRow()!==row||!rowHasTitle(row,label)){
      if(contactProbe===probe)probeStatus='selection_changed';
      return;
    }
    const details=readContactDetails(row);
    if(details){
      probe.phone=details.phone;
      // Close only the contact details that this attempt opened.
      const close=details.panel.querySelector('button[aria-label="Fechar"], button[aria-label="Close"], [role="button"][aria-label="Fechar"], [role="button"][aria-label="Close"]');
      probeStatus=close?'close_requested':'phone_found_without_close_control';
      close?.click();
    }else if(Date.now()<deadline){
      setTimeout(finish,80);
    }else{
      probeStatus='no_phone_after_title_click';
    }
  }
  setTimeout(finish,80);
  return chat;
}

function scopeNameConfirmation(chat){
  const row=selectedChatRow();
  const main=document.querySelector('#main');
  if(chat.reason!=='no-phone'||!chat.label||!row||!main||!rowHasTitle(row,chat.label)||probeStatus==='opening'){
    visibleConversation=null;
    return chat;
  }
  // Keep a confirmation only while the same selection and visible message anchor remain.
  // The key is random and neither the anchor nor the confirmation is stored.
  const current=visibleConversation;
  if(current?.row===row&&current.main===main&&current.label===chat.label&&
    main.contains(current.anchor)&&current.anchor.getAttribute('data-id')===current.anchorId){
    return {...chat,contextKey:current.key};
  }
  const anchor=main.querySelector('[data-id]');
  const anchorId=anchor?.getAttribute('data-id');
  visibleConversation=anchorId?{row,main,label:chat.label,anchor,anchorId,key:crypto.randomUUID()}:null;
  return visibleConversation?{...chat,contextKey:visibleConversation.key}:chat;
}

function resetNameConfirmation(event){
  if(event.target?.closest?.('#pane-side'))visibleConversation=null;
}

function readChatDiagnostic(){
  const main=document.querySelector('#main');
  const header=main?.querySelector('header');
  const signals=(root,selector)=>root?.querySelectorAll(selector).length||0;
  return {
    status:readActiveChat().reason||'phone',
    header:Boolean(header),
    titleCandidates:signals(header,'[title], [dir="auto"]'),
    headerLinks:signals(header,'a[href^="tel:"], a[href*="wa.me/"]'),
    messageIds:signals(main,'[data-id]'),
    envelopeIds:signals(main,'[data-id^="true_"], [data-id^="false_"]'),
    probeStatus,
    selectedRows:signals(document,'#pane-side [aria-selected="true"]'),
  };
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  if(message?.type==='okada-follow-chat')reply(scopeNameConfirmation(followActiveChat()));
  if(message?.type==='okada-active-chat')reply(scopeNameConfirmation(readActiveChat()));
  if(message?.type==='okada-chat-diagnostic')reply(readChatDiagnostic());
});
document.addEventListener('pointerdown',resetNameConfirmation,true);
document.addEventListener('keydown',resetNameConfirmation,true);

  globalThis.okadaCopilotListenerInstalled = true;
})();
