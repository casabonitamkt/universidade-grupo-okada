(() => {
  if (globalThis.okadaCopilotListenerInstalled) return;
let matchedHistory;
let matchedContactDetails;
const chatIdPattern=/^\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter)$/;
const canonicalChatId=id=>id.replace(/@s\.whatsapp\.net$/,'@c.us');
const phoneFromChatId=id=>id.match(/^(\d{10,15})@(?:c\.us|s\.whatsapp\.net)$/)?.[1];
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
      let label='';
      for(const element of profile){
        if(element.childElementCount||!element.getClientRects().length)continue;
        const value=element.textContent.trim();
        if(labels.has(value))label=value;
        if(/^\+\d[\d() -]{8,21}\d$/.test(value)){
          const digits=value.replace(/\D/g,'');
          if(digits.length>=10&&digits.length<=15)phones.add(digits);
        }
      }
      if(label&&phones.size)return phones.size===1?{phone:[...phones][0],panel,label}:{reason:'ambiguous'};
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
  const details=readContactDetails(row);
  if(details?.reason)return {reason:details.reason};
  const detailsPhone=details?.phone;
  const selectedIds=row?conversationRowIds(row).filter(id=>chatIdPattern.test(id||'')):[];
  if(!label){
    if(!detailsPhone)return {reason:'no-chat'};
    const rowPhones=selectedIds.map(phoneFromChatId).filter(Boolean);
    if(rowPhones.some(phone=>phone!==detailsPhone))return {reason:'changing'};
    const privateIds=[...new Set(selectedIds.filter(id=>/^\d+@lid$/.test(id)))];
    if(privateIds.length>1)return {reason:'changing'};
    const [privateId]=privateIds;
    // The old details can remain visible while the row changes or loses its private ID.
    if((privateId||!rowPhones.length)&&matchedContactDetails?.panel===details.panel&&
      matchedContactDetails.phone===detailsPhone&&matchedContactDetails.privateId!==privateId){
      return {reason:'changing'};
    }
    matchedContactDetails=privateId?{panel:details.panel,phone:detailsPhone,privateId}:null;
    return {phone:detailsPhone,label:details.label};
  }
  const rowTitles=row?[...row.querySelectorAll('[title]')].map(node=>node.getAttribute('title')).filter(Boolean):[];
  const rowMatches=rowTitles.includes(label);
  if(selected.length>1||(rowTitles.length>0&&!rowMatches))return {reason:'changing'};
  const rowIds=rowMatches?selectedIds:[];
  const rowKeys=rowIds.map(canonicalChatId);
  const messages=[...main.querySelectorAll('[data-id]')];
  const remoteIds=messages.map(node=>node.getAttribute('data-id')?.match(/^(?:(?:true|false)_)?(\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter))(?:_|$)/)?.[1]).filter(Boolean);
  const remoteKeys=remoteIds.map(canonicalChatId);
  // Reused rows can keep the same title while switching to a different chat.
  const rowIdentityChanged=matchedHistory?.rowKeys.size&&rowKeys.length&&
    !rowKeys.some(id=>matchedHistory.rowKeys.has(id));
  const selectionChanged=matchedHistory&&(matchedHistory.label!==label||rowIdentityChanged||
    (row&&matchedHistory.row&&row!==matchedHistory.row));
  const oldHistory=selectionChanged?remoteKeys.filter(id=>matchedHistory.ids.has(id)):[];
  if(oldHistory.length){
    const currentRowHasHistory=rowKeys.some(id=>remoteKeys.includes(id));
    const sameRowIdentity=rowKeys.some(id=>matchedHistory.rowKeys.has(id));
    // The new row and its first message can appear before the old cards are removed.
    if(!currentRowHasHistory||(!sameRowIdentity&&oldHistory.some(id=>!rowKeys.includes(id))))
      return {reason:'changing'};
  }
  const ids=[...new Set([...rowIds,...remoteIds])];
  if(ids.some(id=>/@(?:g\.us|broadcast|newsletter)$/.test(id)))return {reason:'unsupported'};
  const phones=new Set(ids.map(phoneFromChatId).filter(Boolean));
  if(/^\+?[\d() -]{10,23}$/.test(label)){
    const digits=label.replace(/\D/g,'');
    if(digits.length>=10&&digits.length<=15)phones.add(digits);
  }
  for(const anchor of header.querySelectorAll('a[href^="tel:"], a[href^="https://wa.me/"]')){
    const destination=anchor.getAttribute('href').match(/^(?:tel:|https:\/\/wa\.me\/)(\+?[\d() -]{10,23})$/)?.[1];
    const digits=destination?.replace(/\D/g,'');
    if(digits?.length>=10&&digits.length<=15)phones.add(digits);
  }
  if(detailsPhone&&rowMatches&&details.label===label)phones.add(detailsPhone);
  const privateIds=ids.filter(id=>/^\d+@lid$/.test(id));
  if(phones.size===0&&privateIds.length===1){
    if(remoteKeys.length)matchedHistory={label,row,ids:new Set(remoteKeys),rowKeys:new Set(rowKeys)};
    return {reason:'private-id',privateId:privateIds[0],label};
  }
  if(phones.size!==1){
    if(phones.size||privateIds.length)return {reason:'ambiguous'};
    return {reason:'no-phone',label};
  }
  const [phone]=phones;
  // An empty conversation can still show the previous phone in its header.
  if(!remoteKeys.length&&rowIdentityChanged&&matchedHistory.phone===phone&&
    !rowIds.some(id=>phoneFromChatId(id)===phone)){
    return {reason:'changing'};
  }
  if(remoteKeys.length||(rowKeys.length&&(selectionChanged||!matchedHistory?.ids.size))){
    matchedHistory={label,row,phone,ids:new Set(remoteKeys),rowKeys:new Set(rowKeys)};
  }
  return {phone,...(rowMatches||selected.length===0?{label}:{})};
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
function conversationRowIds(row){
  // A typed identifier on the selected row can be available even with an empty history.
  return [...[row,...row.querySelectorAll('[data-id]')].map(node=>node.getAttribute('data-id')),
    ...[row,...row.querySelectorAll('[data-jid]')].map(node=>node.getAttribute('data-jid'))];
}

function contactInfoControl(header,title,label){
  const controls=header?.querySelectorAll('button[aria-label], [role="button"][aria-label]')||[];
  for(const control of controls){
    const name=control.getAttribute('aria-label');
    if(name===control.getAttribute('title') && ['Informa\u00e7\u00f5es de contato','Contact info'].includes(name))return control;
    if(name==='Informações de contato '+label||name==='Contact info '+label)return control;
  }
  return title;
}

function newProbe(row,label,main,privateId){
  const anchor=main?.querySelector('[data-id]');
  return {row,label,privateId,anchor,anchorId:anchor?.getAttribute?.('data-id'),phone:null};
}

function sameSelection(probe,row,label,main){
  if(!row||probe.row!==row||!rowHasTitle(row,probe.label)||(label&&label!==probe.label))return false;
  if(probe.privateId&&!conversationRowIds(row).includes(probe.privateId))return false;
  // A narrow details drawer may temporarily replace #main.
  return !main||!probe.anchorId||
    (main.contains(probe.anchor)&&probe.anchor.getAttribute('data-id')===probe.anchorId);
}

function closeProbedDetails(panel,row){
  for(let node=panel;node&&node!==document.body;node=node.parentElement){
    if(node.contains(row)||node.querySelector('#pane-side')||node.contains(document.querySelector('#main')))break;
    const close=node.querySelector('button[aria-label="Fechar"], button[aria-label="Close"], [role="button"][aria-label="Fechar"], [role="button"][aria-label="Close"]');
    if(close){close.click();return true;}
  }
  return false;
}

function followActiveChat(allowProbe=true){
  const chat=readActiveChat();
  const row=selectedChatRow();
  const main=document.querySelector('#main');
  const title=document.querySelector('#main header [data-testid="conversation-info-header-chat-title"], #main header span[title][dir="auto"]');
  const label=(title?.getAttribute('title')||title?.textContent||chat.label||'').trim();
  if(contactProbe&&!sameSelection(contactProbe,row,label,main)){
    contactProbe=null;
    probeStatus='not_attempted';
  }
  if(chat.phone){
    if(row&&label&&rowHasTitle(row,label)){
      contactProbe??=newProbe(row,label,main);
      contactProbe.phone=chat.phone;
    }
    return chat;
  }
  if(!['no-phone','private-id'].includes(chat.reason)||!row||!label){
    if(!main&&chat.reason==='no-chat'&&contactProbe&&probeStatus==='opening')return chat;
    contactProbe=null;
    return chat;
  }
  if(contactProbe?.phone&&!visibleContactHeadings().next().done){
    contactProbe=null;
    return chat;
  }
  if(contactProbe)return contactProbe.phone?{phone:contactProbe.phone,label:contactProbe.label}:chat;
  if(!allowProbe)return chat;
  if(!rowHasTitle(row,label)){
    probeStatus='selected_title_mismatch';
    return chat;
  }

  if(!visibleContactHeadings().next().done){
    probeStatus='details_already_open';
    return chat;
  }
  const privateId=chat.reason==='private-id'?chat.privateId:undefined;
  if(privateId&&!conversationRowIds(row).includes(privateId)){
    probeStatus='private_id_not_in_selected_row';
    return chat;
  }
  const probe=newProbe(row,label,main,privateId);
  contactProbe=probe;
  probeStatus='opening';
  contactInfoControl(main?.querySelector('header'),title,label).click();
  const deadline=Date.now()+1600;
  function finish(){
    if(contactProbe!==probe||!sameSelection(probe,selectedChatRow(),'',document.querySelector('#main'))){
      if(contactProbe===probe){contactProbe=null;probeStatus='selection_changed';}
      return;
    }
    const details=readContactDetails(row);
    if(details?.phone&&details.label===label&&readActiveChat().phone===details.phone){
      probe.phone=details.phone;
      // Close only the contact details that this attempt opened.
      probeStatus=closeProbedDetails(details.panel,row)?'close_requested':'phone_found_without_close_control';
    }else if(Date.now()<deadline){
      setTimeout(finish,80);
    }else{
      probeStatus='no_phone_after_title_click';
      // No number to retain. Let the existing name-confirmation flow handle this row.
      probe.anchorId=null;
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
  if(event.target?.closest?.('#pane-side')){
    visibleConversation=null;
    contactProbe=null;
    probeStatus='not_attempted';
  }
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
// Top-level message wrappers of the open conversation. Quoted messages keep
// their own data-id inside a bubble and are not separate conversation turns.
// Only nesting inside another ENVELOPE element (true_/false_ id)
// disqualifies a node: that is the quoted-message case, and a duplicate
// envelope wrapper keeps the outer element, which carries the same id.
// The real WhatsApp Web nests each message's envelope inside ancestors
// that also carry a data-id (the row wrapper repeats the envelope id,
// and grouping containers carry their own ids). Excluding every node
// with ANY data-id ancestor — the previous version of this filter —
// returned an empty list on the real page while passing the flat test
// fixtures: the panel then saw no visible messages and no activity at
// all (the homologation failures of 21/12/2026).
const messageEnvelopePattern=/^(true|false)_/;
function messageNodes(main=document.querySelector('#main')){
  if(!main)return [];
  const nodes=[];
  for(const node of main.querySelectorAll('[data-id]')){
    const id=node.getAttribute('data-id')||'';
    if(!messageEnvelopePattern.test(id))continue;
    let nested=false;
    for(let parent=node.parentElement;parent&&parent!==main;parent=parent.parentElement){
      if(messageEnvelopePattern.test(parent.getAttribute?.('data-id')||'')){nested=true;break;}
    }
    if(!nested)nodes.push(node);
  }
  return nodes;
}

// Fingerprint of the rendered conversation, built only from message
// identifiers and directions. A new incoming message changes the tail.
function readConversationActivity(){
  const main=document.querySelector('#main');
  const nodes=messageNodes(main);
  // A conversa aberta e vazia já é uma referência para a primeira resposta.
  if(!nodes.length&&!main?.querySelector('header'))return null;
  const incomingIds=nodes.map(node=>node.getAttribute('data-id')).filter(id=>id.startsWith('false_'));
  return {incoming:incomingIds.length,lastIncomingId:incomingIds.at(-1)||null,
    previousIncomingIds:incomingIds.slice(-21,-1),total:nodes.length,
    lastId:nodes.at(-1)?.getAttribute('data-id')||null};
}

function messageContentParts(root,id,selector){
  return [...root.querySelectorAll(selector)].filter(part=>{
    // A duplicate wrapper for this message can contain its actual content.
    for(let node=part;node&&node!==root;node=node.parentElement){
      const nestedId=node.getAttribute?.('data-id')||'';
      if(nestedId!==id&&messageEnvelopePattern.test(nestedId))return false;
    }
    return true;
  });
}

// Visible messages of the open conversation, oldest first. The panel uses
// them only when the CRM has no synchronized history for the contact yet,
// so a substantive first message from the client is never answered with a
// generic opening.
function readConversationMessages(limit=20){
  const messages=[];
  for(const node of messageNodes()){
    const id=node.getAttribute('data-id');
    const direction=id.startsWith('false_')?'entrada':'saida';
    const parts=selector=>messageContentParts(node,id,selector);
    let body=parts('span.selectable-text').map(part=>part.textContent||'').join('').trim();
    if(!body)body=(parts('[data-testid="msg-text"]')[0]?.textContent||'').trim();
    let kind='text';
    if(parts('video').length)kind='video';
    else if(parts('audio, [data-testid="audio-play"]').length)kind='audio';
    else if(parts('[data-testid="document-thumb"], [data-testid="doc-thumb"]').length)kind='document';
    else if(parts('img').length)kind='image';
    if(!body&&kind==='text')continue;
    messages.push({id,direction,kind,body:body.slice(0,1000)});
  }
  return messages.slice(-limit);
}

function withActivity(chat){
  if(!chat||typeof chat!=='object'||chat.reason==='changing')return chat;
  const activity=readConversationActivity();
  return activity?{...chat,activity}:chat;
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  if(message?.type==='okada-follow-chat')reply(withActivity(scopeNameConfirmation(followActiveChat())));
  if(message?.type==='okada-verify-chat')reply(withActivity(scopeNameConfirmation(followActiveChat(false))));
  if(message?.type==='okada-active-chat')reply(withActivity(scopeNameConfirmation(readActiveChat())));
  if(message?.type==='okada-conversation-messages'){
    const chat=readActiveChat();
    reply({messages:chat.reason==='changing'?[]:readConversationMessages()});
  }
  if(message?.type==='okada-chat-diagnostic')reply(readChatDiagnostic());
});
function notifyChatChange(){
  if(!document.hidden)chrome.runtime.sendMessage?.({type:'okada-selection-changing'})?.catch(()=>{});
}
const chatRowSelector='#pane-side [role="row"], #pane-side [role="listitem"]';
function isSelectedRow(row){
  const selected=selectedChatRow();
  return selected&&(selected===row||selected.contains(row)||row.contains(selected));
}
document.addEventListener('click',event=>{
  const row=event.target?.closest?.(chatRowSelector);
  if(row&&!isSelectedRow(row))notifyChatChange();
},true);
// Notify the panel as soon as a new incoming message is rendered, so a
// stale draft is dropped even before the consultant tries to copy it.
let lastNotifiedActivity=readConversationActivity(),activityCheckTimer=null;
function checkIncomingNotification(){
  activityCheckTimer=null;
  const activity=readConversationActivity();
  if(!activity)return;
  const previous=lastNotifiedActivity;
  lastNotifiedActivity=activity;
  if(previous&&activity.lastIncomingId&&activity.lastIncomingId!==previous.lastIncomingId&&
    !previous.previousIncomingIds.includes(activity.lastIncomingId)&&
    (activity.incoming>=previous.incoming||activity.previousIncomingIds.includes(previous.lastIncomingId))){
    chrome.runtime.sendMessage?.({type:'okada-incoming-message'})?.catch(()=>{});
  }
}
if(typeof MutationObserver==='function'){
  new MutationObserver(()=>{
    if(activityCheckTimer)return;
    activityCheckTimer=setTimeout(checkIncomingNotification,250);
  }).observe(document.documentElement,{subtree:true,childList:true});
}
if(typeof MutationObserver==='function'){
  new MutationObserver(records=>{
    if(records.some(({target,attributeName,oldValue})=>{
      const current=target.getAttribute(attributeName);
      if(oldValue===current)return false;
      if(attributeName==='aria-selected'){
        return (oldValue==='true'||current==='true')&&Boolean(target.closest?.('#pane-side'));
      }
      if(!target.closest?.('#pane-side [aria-selected="true"]'))return false;
      return chatIdPattern.test(current||'')&&canonicalChatId(current)!==canonicalChatId(oldValue||'');
    }))notifyChatChange();
  }).observe(document.documentElement,{subtree:true,attributes:true,attributeOldValue:true,
    attributeFilter:['aria-selected','data-jid','data-id']});
}
document.addEventListener('pointerdown',event=>{
  const row=event.target?.closest?.(chatRowSelector);
  if(!row||!isSelectedRow(row))resetNameConfirmation(event);
},true);
document.addEventListener('keydown',resetNameConfirmation,true);

  globalThis.okadaCopilotListenerInstalled = true;
})();
