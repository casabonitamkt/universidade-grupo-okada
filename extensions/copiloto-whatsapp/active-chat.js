(() => {
  if (globalThis.okadaCopilotListenerInstalled) return;
let matchedHistory;
let matchedContactDetails;
const chatIdPattern=/^\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter)$/;
const canonicalChatId=id=>id.replace(/@s\.whatsapp\.net$/,'@c.us');
const phoneFromChatId=id=>id.match(/^(\d{10,15})@(?:c\.us|s\.whatsapp\.net)$/)?.[1];
// WhatsApp Web renders emoji inside names as <img alt="❤️">, and textContent
// does NOT include the alt. Deriving a display string the same way on every
// side (attribute title, else text pieces + image alts in document order)
// keeps the header label, the selected row titles and the contact-details
// name comparable. Symbols are stripped only for COMPARISON (identityText),
// never for the label that is displayed or matched against the CRM.
function elementText(node){
  if(!node)return '';
  const attribute=node.getAttribute?.('title');
  if(attribute)return attribute;
  let text=node.textContent||'';
  const alts=[...(node.querySelectorAll?.('img[alt]')||[])].map(img=>img.getAttribute?.('alt')||'').filter(Boolean);
  if(alts.length){
    const pieces=text?[text]:[];
    for(const alt of alts)if(!text.includes(alt))pieces.push(alt);
    text=pieces.join(' ');
  }
  return text;
}
const identityText=value=>String(value||'').normalize('NFC').toLocaleLowerCase('pt-BR')
  .replace(/[^\p{L}\p{N}\s]/gu,' ').replace(/\s+/g,' ').trim();
const sameIdentityText=(a,b)=>{const left=identityText(a);return Boolean(left)&&left===identityText(b);};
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
  const labels=new Set([...row.querySelectorAll('[title]')].map(elementText).filter(Boolean));
  if(!labels.size)return null;
  for(const heading of visibleContactHeadings()){
    let panel=heading;
    for(let depth=0;panel&&depth<8;depth++,panel=panel.parentElement){
      if(panel===document.body||panel.contains(row)||panel.querySelector('#pane-side'))break;
      const profile=panel.querySelectorAll('span, div, h1, h2, h3');
      const phones=new Set();
      let label='';
      for(const element of profile){
        if(!element.getClientRects().length)continue;
        // The name element is not always a leaf: an emoji in the name is an
        // <img> child. It still identifies the panel when its derived text
        // matches the selected row — and only that match authorizes the
        // phone found beside it (a homonym's open panel never matches).
        const value=elementText(element).trim();
        if(value&&[...labels].some(candidate=>sameIdentityText(candidate,value)))label=value;
        if(element.childElementCount)continue;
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
  const label=elementText(title).trim();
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
  const rowTitles=row?[...row.querySelectorAll('[title]')].map(elementText).filter(Boolean):[];
  // Normalized comparison (same derivation on both sides): the gate itself
  // stays — a row whose titles do not identify the header conversation is
  // still 'changing'. Only the string form stopped deciding identity.
  const rowMatches=rowTitles.some(candidate=>sameIdentityText(candidate,label));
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
  const oldHistory=selectionChanged&&remoteKeys.some(id=>matchedHistory.ids.has(id));
  if(oldHistory&&!rowKeys.some(id=>remoteKeys.includes(id)))return {reason:'changing'};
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
  // The details phone enters only when the open panel was itself matched
  // to this conversation: readContactDetails required the panel's name to
  // match the selected row, the row must match the header, and the panel
  // name must match the header label — all under the same normalized
  // comparison. A homonym's panel satisfies none of this and its phone is
  // never adopted here.
  if(detailsPhone&&rowMatches&&sameIdentityText(details.label,label))phones.add(detailsPhone);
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
  return [...row.querySelectorAll('[title]')].some(node=>sameIdentityText(elementText(node),label));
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
  if(!row||probe.row!==row||!rowHasTitle(row,probe.label)||(label&&!sameIdentityText(label,probe.label)))return false;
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
  const label=(elementText(title)||chat.label||'').trim();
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
  if(contactProbe)return contactProbe.phone?{phone:contactProbe.phone,label:contactProbe.label,
    // The probe phone was verified on this very conversation's details
    // panel, so the private ID of the same selection travels with it: the
    // panel may persist the @lid link automatically from this verified
    // association — and from no other source.
    ...(contactProbe.privateId?{privateId:contactProbe.privateId,reason:'private-id'}:{})}:chat;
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
    if(details?.phone&&sameIdentityText(details.label,label)&&readActiveChat().phone===details.phone){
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
    bareAnchor=null;
  }
}

// Horário via data-pre-plain-text (0.3.83, F7): parser fail-closed sobre a
// forma fechada [HH:MM, DD/MM/AAAA]. Qualquer desvio => null, sem estimativa.
function parsePrePlainTime(value){
  if(typeof value!=='string')return null;
  const match=value.match(/^\[(\d{2}):(\d{2}), (\d{2})\/(\d{2})\/(\d{4})\] /);
  if(!match)return null;
  const [,hh,mm,dd,mo,yyyy]=match;
  const hour=Number(hh),minute=Number(mm),day=Number(dd),month=Number(mo),year=Number(yyyy);
  if(hour>23||minute>59||month<1||month>12||day<1||day>31)return null;
  const probe=new Date(Date.UTC(year,month-1,day));
  if(probe.getUTCFullYear()!==year||probe.getUTCMonth()!==month-1||probe.getUTCDate()!==day)return null;
  return {time:hh+':'+mm,date:yyyy+'-'+mo+'-'+dd};
}
function prePlainShapeOf(value){
  if(typeof value!=='string'||!value)return 'noBracket';
  if(/^\[\d{2}:\d{2}, \d{2}\/\d{2}\/\d{4}\]/.test(value))return parsePrePlainTime(value)?'bracketTimeDate':'unparseable';
  if(/^\[\d{2}:\d{2}[,\]]/.test(value))return 'bracketTimeOnly';
  if(value.startsWith('['))return 'otherBracket';
  return 'noBracket';
}
function copyableOf(node){
  try{return node?.querySelector?.('.copyable-text')||null;}catch{return null;}
}
function prePlainOf(node){
  const copyable=copyableOf(node);
  if(!copyable)return {copyable:false,value:null};
  let value=null;
  try{value=copyable.getAttribute?.('data-pre-plain-text')||null;}catch{}
  return {copyable:true,value};
}
function messageKindOf(node){
  if(node.querySelector?.('video'))return 'video';
  if(node.querySelector?.('audio, [data-testid="audio-play"]'))return 'audio';
  if(node.querySelector?.('img'))return 'image';
  if(node.querySelector?.('[data-testid="document-thumb"], [data-testid="doc-thumb"]'))return 'document';
  return 'text';
}
// Censo de horário (0.3.83): só inteiros e formas fechadas — nunca a string
// do atributo, nunca nome de remetente (só a classe same/different/empty).
function computeTimeCensus(main,entries,chatLabel){
  const census={units:entries.length,unitsWithCopyable:0,unitsWithPrePlain:0,
    shapes:{bracketTimeDate:0,bracketTimeOnly:0,otherBracket:0,noBracket:0,unparseable:0},
    timeParseOk:0,senderNameClasses:{same:0,different:0,empty:0},
    monotonicWindows:0,monotonicOk:0,lastIncomingHasTime:0,
    kindsWithPrePlain:{text:0,video:0,audio:0,image:0,document:0,other:0}};
  const stamps=[];
  let lastIncomingTime=false;
  for(const entry of entries){
    const {copyable,value}=prePlainOf(entry.node);
    if(copyable)census.unitsWithCopyable++;
    if(value){
      census.unitsWithPrePlain++;
      const shape=prePlainShapeOf(value);
      census.shapes[shape]++;
      const kind=messageKindOf(entry.node);
      census.kindsWithPrePlain[['text','video','audio','image','document'].includes(kind)?kind:'other']++;
      const senderMatch=value.match(/^\[[^\]]*\] ([\s\S]*?):\s*$/);
      const sender=senderMatch?senderMatch[1].trim():'';
      if(!sender)census.senderNameClasses.empty++;
      else if(chatLabel&&sender===chatLabel)census.senderNameClasses.same++;
      else census.senderNameClasses.different++;
    }
    const parsed=parsePrePlainTime(value);
    if(parsed){census.timeParseOk++;stamps.push(parsed.date+'T'+parsed.time);}
    if(entry.direction==='entrada')lastIncomingTime=Boolean(parsed);
  }
  census.lastIncomingHasTime=lastIncomingTime?1:0;
  if(stamps.length){census.monotonicWindows=1;census.monotonicOk=stamps.every((s,i)=>i===0||s>=stamps[i-1])?1:0;}
  return census;
}

function readChatDiagnostic(){
  const main=document.querySelector('#main');
  const header=main?.querySelector('header');
  const signals=(root,selector)=>root?.querySelectorAll(selector).length||0;
  const entries=messageEntries(main);
  const shapes=computeIdShapes(main);
  return {
    status:readActiveChat().reason||'phone',
    header:Boolean(header),
    titleCandidates:signals(header,'[title], [dir="auto"]'),
    headerLinks:signals(header,'a[href^="tel:"], a[href*="wa.me/"]'),
    messageIds:signals(main,'[data-id]'),
    envelopeIds:signals(main,'[data-id^="true_"], [data-id^="false_"]'),
    // How many visible messages the prefix-less reader can read with a
    // safely determined direction. Count only — never content — so the
    // live retest can prove the new reading from the diagnostic alone
    // (envelopeIds:0 with plainReadable>0 is the fixed state).
    plainReadable:entries.filter(entry=>entry.plain).length,
    // Anonymous structural shape of the visible [data-id] values and
    // per-stage counters of the prefix-less reader (0.3.78). Both are
    // built only from closed class alphabets and integer counts —
    // never from substrings of an id, a phone or message text — so a
    // failed retest now says WHERE the reader stopped instead of
    // returning another blind zero.
    idShapes:shapes.idShapes,
    shapesOverflow:shapes.shapesOverflow,
    plainStages:lastPlainStages||emptyPlainStages(),
    // Direction census (0.3.79): integer counts of root relations and
    // of each direction signal per unit, plus whole-#main counts — a
    // failed retest now says which signals exist in the real tree.
    directionCensus:lastDirectionCensus||emptyDirectionCensus(),
    ...(entries.length?{timeCensus:computeTimeCensus(main,entries,readActiveChat().label||null)}:{}),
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
function messageNodes(main=document.querySelector('#main')){
  return messageEntries(main).map(entry=>entry.node);
}

// Prefix-less message ids. The live session of 24/12/2026 proved the
// current WhatsApp Web DOM exposes the messages of the open
// conversation in [data-id] elements where NO element carries the
// true_/false_ envelope prefix (diagnostic: messageIds 10,
// envelopeIds 0, in three different conversations) — the envelope-only
// reader returned an empty list and generation stayed blocked.
// 0.3.77 guessed the prefix-less form "<chat-id>_<stanza>" (F2 below);
// the live retest of 27/12/2026 read 0 of 43 real nodes with it
// (messageIds:43, envelopeIds:0, plainReadable:0). Public sources for
// the current DOM (see pesquisa-0.3.78.md) document a second form:
// the bare stanza id, with no chat id and no prefix (F3 below). The
// 0.3.78 reader accepts both forms, each under its own window proof,
// and keeps every rejection fail-closed.
const plainIdPattern=/^(\d+(?:-\d+)?@(?:c\.us|s\.whatsapp\.net|lid|g\.us|broadcast|newsletter))(?:_|$)/;
// F3 — bare stanza: 8–64 chars, uppercase hex only, at least one digit
// and at least one A–F letter (D2: strict hex, by design — a stanza
// outside this alphabet is rejected visibly via idShapes, never read).
const bareStanzaPattern=/^(?=.*\d)(?=.*[A-F])[0-9A-F]{8,64}$/;
// D1' — absence-as-received v2 (0.3.79), behind this single constant:
// in the documented msg-container variant a received message carries
// NO direction signal at all, while a sent one is marked by SOME
// adopted signal. The Architecture gates it with A1'–A5' in
// resolveDirection/messageEntries below; flipping this constant
// disables the rule without a redesign.
const ABSENCE_AS_RECEIVED=true;
// 0.3.79 direction signals (arquitetura-0.3.79.md §2/§4): exact class
// tokens, tail testids, status icons (data-icon OR data-testid forms)
// and bubble geometry, combined by unanimity of the votes present.
// The geometry cutoffs are named constants (D3') — recalibration only
// with census evidence, in a future round.
const GEO_OUT_MAX_GAP=80;
const GEO_IN_MAX_LEFT_GAP=80;
const GEO_IN_MIN_RIGHT_GAP=200;
const GEO_WIDE_RATIO=0.92;
const GEO_MIN_PANEL_WIDTH=320;
// Closed identifier sets (§2.2): icon value -> semantic class.
const ICON_BY_ICON=new Map([['msg-check','check'],['msg-dblcheck','dblcheck'],
  ['msg-dblcheck-ack','dblcheckAck'],['msg-time','time']]);
const ICON_BY_TESTID=new Map([...ICON_BY_ICON,['status-dblcheck','dblcheck']]);
let bareAnchor=null;
let lastPlainStages=null;
let lastDirectionCensus=null;

function emptyPlainStages(){
  return {
    candidates:{envelope:0,legacy:0,bare:0,other:0},
    rejected:{nested:0,window:0,group:0,gate:0,directionNone:0,directionConflict:0},
    readable:{legacy:0,bare:0},
    distinctChats:{cus:0,lid:0,gus:0,broadcast:0,newsletter:0},
    absenceUsed:0,
  };
}

// Direction census (0.3.79, §5): integer counts only — per surviving
// message candidate, which root relation and which signals its unit
// carries, plus whole-#main element counts. No field ever carries a
// string, an id fragment or a measurement: gap values are counted by
// closed band only. It exists so a failed live retest says WHICH
// signals exist in the real tree instead of returning another zero.
function emptyDirectionCensus(){
  return {
    units:0,
    rootAncestor:0,rootDescendant:0,rootRow:0,rootNone:0,rootAmbiguous:0,
    classIn:0,classOut:0,classBoth:0,classNone:0,
    classSubIn:0,classSubOut:0,
    tailIn:0,tailOut:0,tailBoth:0,tailNone:0,
    iconByIcon:0,iconByTestid:0,iconAny:0,
    iconCheck:0,iconDblcheck:0,iconDblcheckAck:0,iconTime:0,
    gapOut:0,gapIn:0,gapAmbiguous:0,gapUnavailable:0,
    gapBandLe80:0,gapBand81to199:0,gapBandGe200:0,
    votesAgree:0,votesConflict:0,votesNone:0,
    mainMsgContainers:0,mainClassIn:0,mainClassOut:0,
    mainTailIn:0,mainTailOut:0,
  };
}

function isCandidateId(id){
  return /^(true|false)_/.test(id)||plainIdPattern.test(id)||bareStanzaPattern.test(id);
}
function isDescendantOf(node,ancestor){
  for(let parent=node?.parentElement;parent;parent=parent.parentElement){
    if(parent===ancestor)return true;
  }
  return false;
}

// Anonymous shape of one data-id segment (diagnostic, 0.3.78). Built
// ONLY by classification into a closed alphabet — no substring of the
// id is ever copied into the output: digits become classes, a JID
// becomes a class plus a domain from the closed public set (any other
// domain becomes 'other-domain'), and length becomes one of six bands.
function shapeSegment(segment){
  if(segment==='true'||segment==='false')return 'bool';
  let shape;
  if(segment.includes('@')){
    const at=segment.indexOf('@');
    const local=segment.slice(0,at);
    const domain=segment.slice(at+1);
    const localShape=/^\d+$/.test(local)?'num':/^\d+-\d+$/.test(local)?'num-num':'alpha';
    const domainShape=['c.us','s.whatsapp.net','lid','g.us','broadcast','newsletter'].includes(domain)?domain:'other-domain';
    shape=`${localShape}@${domainShape}`;
  }
  else if(/^\d+$/.test(segment))shape='num';
  else if(/^[0-9A-F]+$/.test(segment)&&/[A-F]/.test(segment))shape='hexU';
  else if(/^[0-9A-Z]+$/.test(segment)&&/[A-Z]/.test(segment))shape='alnumU';
  else if(/^[0-9A-Za-z]+$/.test(segment)&&/[a-z]/.test(segment))shape='alnumMix';
  else if(segment.includes('-'))shape='hyph';
  else shape='other';
  const length=segment.length;
  const band=length<=4?'len1-4':length<=8?'len5-8':length<=16?'len9-16':length<=24?'len17-24':length<=40?'len25-40':'len41+';
  return `${shape}:${band}`;
}
function shapeOf(id){
  const segments=String(id||'').split('_');
  const shown=segments.slice(0,5).map(shapeSegment).join('_');
  return segments.length>5?`${shown}+${segments.length-5}`:shown;
}
function computeIdShapes(main){
  const counts=new Map();
  for(const node of main?.querySelectorAll('[data-id]')||[]){
    const sig=shapeOf(node.getAttribute('data-id')||'');
    counts.set(sig,(counts.get(sig)||0)+1);
  }
  const sorted=[...counts.entries()].map(([sig,n])=>({sig,n}))
    .sort((a,b)=>b.n-a.n||(a.sig<b.sig?-1:a.sig>b.sig?1:0));
  return {idShapes:sorted.slice(0,6),
    shapesOverflow:sorted.slice(6).reduce((sum,entry)=>sum+entry.n,0)};
}

function scanClassTokens(element,found){
  const value=element?.getAttribute?.('class');
  if(typeof value!=='string')return;
  for(const token of value.split(/\s+/)){
    if(token==='message-in')found.add('entrada');
    else if(token==='message-out')found.add('saida');
  }
}

// Legacy direction (0.3.77 classDirection, preserved byte-for-byte in
// behaviour): node + descendants + ancestors up to #main, exact tokens,
// unanimous or nothing. Used when the node has no row unit (R4' legacy
// mode) — the flat fixtures of the 0.3.77 reading suite live here, and
// the absence rule NEVER applies in this mode.
function legacyDirection(node,main){
  const found=new Set();
  scanClassTokens(node,found);
  for(const descendant of node.querySelectorAll?.('.message-in, .message-out')||[])scanClassTokens(descendant,found);
  for(let parent=node.parentElement;parent&&parent!==main;parent=parent.parentElement)scanClassTokens(parent,found);
  return {tokens:found,direction:found.size===1?[...found][0]:null,conflict:found.size>1,scoped:false,root:null};
}

// Defensive query (§1.4): a selector the environment does not know, or
// a query that throws, degrades to "signal unavailable" — never an
// exception. This is what lets older harnesses (no geometry, no new
// selectors) run the new parser unchanged.
function safeQueryAll(root,selector){
  try{
    if(!root||typeof root.querySelectorAll!=='function')return [];
    return [...(root.querySelectorAll(selector)||[])];
  }catch{return [];}
}

// Pruning (§4.1, generalized from the 0.3.78 quote rule to every
// presence signal): a signal element is ignored when it IS another
// candidate, or sits inside another candidate's subtree (an embedded
// quote or a duplicate shell) — it belongs to that candidate, never to
// the one being evaluated. `boundary` is the unit root in scoped mode,
// the node itself otherwise; ancestors at/above it are not inspected.
function prunedByOtherCandidate(element,node,boundary){
  if(isCandidateId(element?.getAttribute?.('data-id')||''))return true;
  for(let parent=element?.parentElement;parent&&parent!==boundary;parent=parent.parentElement){
    if(parent!==node&&isCandidateId(parent.getAttribute?.('data-id')||''))return true;
  }
  return false;
}

// Unit root v2 (§3): the search goes UP and DOWN, in this exact order —
// R-a nearest ancestor-or-self [data-testid="msg-container"]; R-b the
// single strict-descendant msg-container (the data-id node can be the
// shell/row that CONTAINS the unit — the case closest() could never
// see), pruned when it belongs to another candidate, ambiguous at 2+;
// R-c nearest ancestor-or-self div[role="row"]; R-d none. The climb
// stops below #main; the descent never leaves the node's own subtree.
function unitRootV2(node,main,candidateNodes){
  for(let current=node;current&&current!==main;current=current.parentElement){
    if(current.getAttribute?.('data-testid')==='msg-container'){
      return {root:current,rootRelation:'ancestor'};
    }
  }
  const descendants=safeQueryAll(node,'[data-testid="msg-container"]')
    .filter(element=>element!==node)
    .filter(element=>{
      for(const other of candidateNodes||[]){
        if(other===node)continue;
        if(element===other||isDescendantOf(element,other))return false;
      }
      return true;
    });
  if(descendants.length===1)return {root:descendants[0],rootRelation:'descendant'};
  if(descendants.length>=2)return {root:null,rootRelation:'ambiguous'};
  for(let current=node;current&&current!==main;current=current.parentElement){
    if(current.getAttribute?.('role')==='row'){
      const tag=current.tagName||current.nodeName;
      if(!tag||String(tag).toUpperCase()==='DIV')return {root:current,rootRelation:'row'};
    }
  }
  return {root:null,rootRelation:'none'};
}

// Geometry vote (§4.4): gap of the measured element (the unit root, or
// the node itself without a root) to the #main panel edges. PG1 valid
// rects on both; PG2 panel at least GEO_MIN_PANEL_WIDTH wide; PG3 the
// bubble is not near-full-width; PG4 LTR only (RTL disables the signal
// — the sides are never guessed inverted). Zones are asymmetric by
// design (§1.2): 'saida' needs only a small right gap; 'entrada' needs
// BOTH a small left gap AND a large right gap; everything else is the
// ambiguous zone = no vote, never a conflict. The raw gapRight is
// returned (for the census bands) only when PG1 held.
function geometryVote(bubble,main){
  const unavailable={vote:null,zone:'unavailable',gapRight:null};
  try{
    if(!bubble||!main||typeof bubble.getBoundingClientRect!=='function'||
      typeof main.getBoundingClientRect!=='function')return unavailable;
    const bubbleRect=bubble.getBoundingClientRect();
    const panelRect=main.getBoundingClientRect();
    if(!bubbleRect||!panelRect||!(bubbleRect.width>0)||!(panelRect.width>0))return unavailable;
    const gapRight=panelRect.right-bubbleRect.right;
    const gapLeft=bubbleRect.left-panelRect.left;
    if(panelRect.width<GEO_MIN_PANEL_WIDTH)return {vote:null,zone:'unavailable',gapRight};
    if(bubbleRect.width>=GEO_WIDE_RATIO*panelRect.width)return {vote:null,zone:'unavailable',gapRight};
    const rtl=main.getAttribute?.('dir')==='rtl'||
      (typeof document!=='undefined'&&document.documentElement?.getAttribute?.('dir')==='rtl');
    if(rtl)return {vote:null,zone:'unavailable',gapRight};
    if(gapRight<=GEO_OUT_MAX_GAP)return {vote:'saida',zone:'out',gapRight};
    if(gapLeft<=GEO_IN_MAX_LEFT_GAP&&gapRight>=GEO_IN_MIN_RIGHT_GAP){
      return {vote:'entrada',zone:'in',gapRight};
    }
    return {vote:null,zone:'ambiguous',gapRight};
  }catch{return unavailable;}
}

// Direction v2 (§4): four presence signals vote per unit — exact class
// tokens (scoped scope of the 0.3.78, legacy scan without a root),
// tail testids and status icons (descendants of node ∪ descendants of
// root; node subtree only without a root), and geometry. Icons vote
// ONLY 'saida' — an absent icon is not a vote. Combination (§4.5): an
// internal conflict in class or tail, or divergent votes across
// signals, is a conflict; unanimity decides; total silence is null
// (the absence rule v2 may then apply in messageEntries). The result
// also carries everything the census (§5) counts, and the LOCAL
// absence preconditions A1'/A4' (A2' is the empty vote set itself;
// A3'/A5' are window-level and live in messageEntries).
function resolveDirection(node,main,ctx){
  const {root,rootRelation}=unitRootV2(node,main,ctx?.candidateNodes);
  const scoped=Boolean(root);
  const boundary=scoped?root:node;
  // --- class vote + substring flags (census discriminators, §5.1) ---
  const tokens=new Set();
  let classSubIn=false;
  let classSubOut=false;
  const noteClass=element=>{
    const value=element?.getAttribute?.('class');
    if(typeof value!=='string')return;
    if(value.includes('message-in'))classSubIn=true;
    if(value.includes('message-out'))classSubOut=true;
  };
  const scanClassElement=element=>{scanClassTokens(element,tokens);noteClass(element);};
  const classSubSelector='[class*="message-in"], [class*="message-out"]';
  if(scoped){
    scanClassElement(node);
    for(const descendant of safeQueryAll(node,'.message-in, .message-out')){
      if(isCandidateId(descendant.getAttribute?.('data-id')||''))continue;
      if(!prunedByOtherCandidate(descendant,node,root))scanClassElement(descendant);
    }
    for(const element of safeQueryAll(root,'.message-in, .message-out')){
      if(element===node||isDescendantOf(element,node))continue;
      if(isCandidateId(element.getAttribute?.('data-id')||''))continue;
      if(!prunedByOtherCandidate(element,node,root))scanClassElement(element);
    }
    for(let parent=node.parentElement;parent;parent=parent.parentElement){
      scanClassElement(parent);
      if(parent===root)break;
    }
    // Elements whose class only CONTAINS the substring are invisible to
    // the token selectors above; they feed classSub* and nothing else.
    for(const scopeRoot of [node,root]){
      for(const element of safeQueryAll(scopeRoot,classSubSelector)){
        if(element!==scopeRoot&&element!==node&&
          !isDescendantOf(element,node)&&!isDescendantOf(element,root))continue;
        if(isCandidateId(element.getAttribute?.('data-id')||''))continue;
        if(!prunedByOtherCandidate(element,node,root))noteClass(element);
      }
    }
  }else{
    // Legacy mode (no root, or ambiguous root): the 0.3.77 class scan,
    // byte-for-byte in behaviour — node + descendants + ancestors up to
    // #main, exact tokens. Tail/icon/geometry do NOT inherit this
    // ancestor sweep (§4.2).
    const legacy=legacyDirection(node,main);
    for(const token of legacy.tokens)tokens.add(token);
    noteClass(node);
    for(const element of safeQueryAll(node,classSubSelector))noteClass(element);
    for(let parent=node.parentElement;parent&&parent!==main;parent=parent.parentElement){
      noteClass(parent);
    }
  }
  // --- tail + icon votes (scope of §4.1) ---
  const scopeRoots=scoped?[node,root]:[node];
  const tailFound=new Set();
  for(const testid of ['tail-in','tail-out']){
    for(const scopeRoot of scopeRoots){
      for(const element of safeQueryAll(scopeRoot,`[data-testid="${testid}"]`)){
        if(!prunedByOtherCandidate(element,node,boundary))tailFound.add(testid);
      }
    }
  }
  let iconByIcon=false;
  let iconByTestid=false;
  const iconClasses=new Set();
  for(const scopeRoot of scopeRoots){
    for(const [value,semantic] of ICON_BY_ICON){
      for(const element of safeQueryAll(scopeRoot,`[data-icon="${value}"]`)){
        if(prunedByOtherCandidate(element,node,boundary))continue;
        iconByIcon=true;
        iconClasses.add(semantic);
      }
    }
    for(const [value,semantic] of ICON_BY_TESTID){
      for(const element of safeQueryAll(scopeRoot,`[data-testid="${value}"]`)){
        if(prunedByOtherCandidate(element,node,boundary))continue;
        iconByTestid=true;
        iconClasses.add(semantic);
      }
    }
  }
  // --- geometry vote (root when scoped, the node itself otherwise) ---
  const geometry=geometryVote(scoped?root:node,main);
  // --- combination (§4.5) ---
  const votes={
    class:tokens.size>1?'conflict':tokens.size===1?[...tokens][0]:null,
    tail:tailFound.size>1?'conflict':tailFound.size===1?(tailFound.has('tail-in')?'entrada':'saida'):null,
    icon:iconClasses.size?'saida':null,
    geometry:geometry.vote,
  };
  let direction=null;
  let conflict=false;
  if(votes.class==='conflict'||votes.tail==='conflict'){
    conflict=true;
  }else{
    const present=new Set([votes.class,votes.tail,votes.icon,votes.geometry].filter(Boolean));
    if(present.size>1)conflict=true;
    else if(present.size===1)direction=[...present][0];
  }
  // A1': the root is a msg-container. A4': the unit holds exactly one
  // surviving candidate-message (belonging per §3.3).
  let absenceEligible=false;
  if(scoped&&root.getAttribute?.('data-testid')==='msg-container'){
    const unitCount=(ctx?.messageCandidates||[]).filter(other=>
      other.node===node||isDescendantOf(other.node,root)||
      (rootRelation==='descendant'&&isDescendantOf(root,other.node))).length;
    absenceEligible=unitCount===1;
  }
  return {direction,conflict,scoped,root,rootRelation,votes,
    classSubIn,classSubOut,iconByIcon,iconByTestid,iconClasses,
    gapZone:geometry.zone,gapRight:geometry.gapRight,absenceEligible};
}

// R6'(b) corroboration: the single selected row itself carries BOTH
// forms of the window's two chat ids (phone form and @lid form) — the
// only attestation available in the DOM that they co-refer to the same
// chat. No row, or either form missing from the row, keeps the mixed
// window locked, exactly as in 0.3.77.
function lidCorroborated(windowChats){
  const row=selectedChatRow();
  if(!row)return false;
  const rowIds=new Set(conversationRowIds(row)
    .filter(id=>typeof id==='string').map(id=>canonicalChatId(id)));
  return windowChats.every(chat=>rowIds.has(chat));
}

// R7' gate for bare stanzas (F3): a stanza carries no chat id, so the
// window's identity comes from the anchors the extension already uses
// for name confirmation — never from a new guess. ALL of G1–G5 must
// hold at call time; any failure reads nothing by this path.
// Returns 'ok' | 'group' (G3) | 'gate' (any other G).
function bareGate(main){
  // G1 — an identifiable open conversation: #main, its header, and a
  // non-empty conversation title.
  const header=main.querySelector('header');
  const title=header?.querySelector('[data-testid="conversation-info-header-chat-title"], span[title][dir="auto"]');
  const label=elementText(title).trim();
  if(!header||!label)return 'gate';
  // G2 — exactly one selected row, and it carries the header's title.
  const row=selectedChatRow();
  if(!row||!rowHasTitle(row,label))return 'gate';
  // G3/G4 — readActiveChat does not call messageEntries; it is only
  // evaluated when a bare candidate survived R3' (G6 economy).
  const chat=readActiveChat();
  // G3 — not a group / broadcast list / newsletter.
  if(conversationRowIds(row).some(id=>/@(?:g\.us|broadcast|newsletter)$/.test(id||''))||
    chat.reason==='unsupported')return 'group';
  // G4 — identity is not transitioning or ambiguous.
  if(!(chat.reason===undefined||chat.reason==='private-id'||chat.reason==='no-phone'))return 'gate';
  // G5 — stable anchor: the first [data-id] of #main, recorded under
  // the current (row,label). The first sight only ARMS the anchor and
  // reads nothing; reading requires the recorded anchor to still match
  // on a later call, so a mid-switch #main is never read as the new
  // conversation (same proof pattern as scopeNameConfirmation).
  const anchor=main.querySelector('[data-id]');
  const anchorId=anchor?.getAttribute?.('data-id');
  if(!anchor||!anchorId)return 'gate';
  if(bareAnchor&&bareAnchor.row===row&&bareAnchor.label===label&&
    main.contains(bareAnchor.anchorNode)&&
    bareAnchor.anchorNode.getAttribute('data-id')===bareAnchor.anchorId){
    return 'ok';
  }
  bareAnchor={row,label,anchorNode:anchor,anchorId};
  return 'gate';
}

// Conversation message entries ({node,id,direction,plain}) in document
// order, from all id forms. Envelope entries (F1) keep the exact
// previous rule (prefix decides direction; an envelope nested inside
// another envelope is a quoted message, not a turn). Prefix-less
// entries are held to a stricter bar, because the prefix was the
// authorship proof:
// - nesting (R3'): a candidate with 2+ candidate descendants is a
//   grouping CONTAINER — never a turn itself, and it no longer kills
//   the messages inside it; a candidate-message inside another
//   candidate-message (quote or duplicate shell) or inside an envelope
//   is not a separate turn;
// - F2 window (R6'): the visible window must belong to a SINGLE chat —
//   or to the phone+@lid pair the selected row itself corroborates;
//   groups, broadcast lists and newsletters are never read this way;
// - F3 window (R7'): bare stanzas read only behind the G1–G5 gate;
// - direction (§4 of the 0.3.79 architecture): each surviving item
//   still needs an unambiguous direction — the unanimity combination
//   of class/tail/icon/geometry votes over its unit, with the gated
//   absence rule v2 (D1', A1'–A5') as the only exception.
function messageEntries(main=document.querySelector('#main')){
  const stages=emptyPlainStages();
  lastPlainStages=stages;
  lastDirectionCensus=emptyDirectionCensus();
  if(!main)return [];
  const envelope=/^(true|false)_/;
  const groupSuffix=/@(?:g\.us|broadcast|newsletter)$/;
  const items=[];
  for(const node of main.querySelectorAll('[data-id]')){
    const id=node.getAttribute('data-id')||'';
    let form='other';
    if(envelope.test(id))form='envelope';
    else if(plainIdPattern.test(id))form='legacy';
    else if(bareStanzaPattern.test(id))form='bare';
    stages.candidates[form]++;
    let nestedEnvelope=false;
    for(let parent=node.parentElement;parent&&parent!==main;parent=parent.parentElement){
      if(envelope.test(parent.getAttribute?.('data-id')||'')){nestedEnvelope=true;break;}
    }
    const item={node,id,form,nestedEnvelope};
    if(form==='legacy')item.chatId=canonicalChatId(id.match(plainIdPattern)[1]);
    items.push(item);
  }
  const outcome=new Map();
  for(const item of items){
    if(item.form==='envelope'&&!item.nestedEnvelope){
      outcome.set(item,{node:item.node,id:item.id,
        direction:item.id.startsWith('false_')?'entrada':'saida',plain:false});
    }
  }
  // R3' — containers vs messages, by candidate-descendant count.
  const candidates=items.filter(item=>item.form==='legacy'||item.form==='bare');
  for(const candidate of candidates){
    candidate.descendantCount=candidates
      .filter(other=>other!==candidate&&isDescendantOf(other.node,candidate.node)).length;
    candidate.isContainer=candidate.descendantCount>=2;
  }
  const messageCandidates=candidates.filter(candidate=>!candidate.isContainer);
  for(const candidate of messageCandidates){
    candidate.nestedRejected=candidate.nestedEnvelope||
      messageCandidates.some(other=>other!==candidate&&isDescendantOf(candidate.node,other.node));
    if(candidate.nestedRejected)stages.rejected.nested++;
  }
  const legacySurvivors=messageCandidates.filter(candidate=>candidate.form==='legacy'&&!candidate.nestedRejected);
  const bareSurvivors=messageCandidates.filter(candidate=>candidate.form==='bare'&&!candidate.nestedRejected);
  // Direction v2 resolutions + census (§4/§5): computed for EVERY
  // surviving candidate-message, regardless of window/gate outcome —
  // the census exists for the failure case, so it must not inherit a
  // gate failure's blindness. Resolutions are pure; the keep passes
  // below reuse the same objects, so census and reading never diverge.
  const survivors=messageCandidates.filter(candidate=>!candidate.nestedRejected);
  const directionCtx={
    candidateNodes:items.filter(item=>item.form!=='other').map(item=>item.node),
    messageCandidates:survivors,
  };
  const resolutions=new Map();
  for(const candidate of survivors){
    resolutions.set(candidate,resolveDirection(candidate.node,main,directionCtx));
  }
  const census=emptyDirectionCensus();
  census.units=survivors.length;
  for(const candidate of survivors){
    const result=resolutions.get(candidate);
    census[{ancestor:'rootAncestor',descendant:'rootDescendant',row:'rootRow',
      none:'rootNone',ambiguous:'rootAmbiguous'}[result.rootRelation]]++;
    if(result.votes.class==='entrada')census.classIn++;
    else if(result.votes.class==='saida')census.classOut++;
    else if(result.votes.class==='conflict')census.classBoth++;
    else census.classNone++;
    if(result.classSubIn)census.classSubIn++;
    if(result.classSubOut)census.classSubOut++;
    if(result.votes.tail==='entrada')census.tailIn++;
    else if(result.votes.tail==='saida')census.tailOut++;
    else if(result.votes.tail==='conflict')census.tailBoth++;
    else census.tailNone++;
    if(result.iconByIcon)census.iconByIcon++;
    if(result.iconByTestid)census.iconByTestid++;
    if(result.iconClasses.size)census.iconAny++;
    if(result.iconClasses.has('check'))census.iconCheck++;
    if(result.iconClasses.has('dblcheck'))census.iconDblcheck++;
    if(result.iconClasses.has('dblcheckAck'))census.iconDblcheckAck++;
    if(result.iconClasses.has('time'))census.iconTime++;
    if(result.gapZone==='out')census.gapOut++;
    else if(result.gapZone==='in')census.gapIn++;
    else if(result.gapZone==='ambiguous')census.gapAmbiguous++;
    else census.gapUnavailable++;
    if(result.gapRight!==null){
      if(result.gapRight<=GEO_OUT_MAX_GAP)census.gapBandLe80++;
      else if(result.gapRight>=GEO_IN_MIN_RIGHT_GAP)census.gapBandGe200++;
      else census.gapBand81to199++;
    }
    if(result.conflict)census.votesConflict++;
    else if(result.direction)census.votesAgree++;
    else census.votesNone++;
  }
  census.mainMsgContainers=safeQueryAll(main,'[data-testid="msg-container"]').length;
  for(const element of safeQueryAll(main,'.message-in, .message-out')){
    const value=element.getAttribute?.('class');
    if(typeof value!=='string')continue;
    const elementTokens=value.split(/\s+/);
    if(elementTokens.includes('message-in'))census.mainClassIn++;
    if(elementTokens.includes('message-out'))census.mainClassOut++;
  }
  census.mainTailIn=safeQueryAll(main,'[data-testid="tail-in"]').length;
  census.mainTailOut=safeQueryAll(main,'[data-testid="tail-out"]').length;
  lastDirectionCensus=census;
  // R6' — F2 window over the candidate-messages' canonical chat ids.
  const windowChats=[...new Set(legacySurvivors.map(candidate=>candidate.chatId))];
  for(const chat of windowChats){
    if(chat.endsWith('@c.us'))stages.distinctChats.cus++;
    else if(chat.endsWith('@lid'))stages.distinctChats.lid++;
    else if(chat.endsWith('@g.us'))stages.distinctChats.gus++;
    else if(chat.endsWith('@broadcast'))stages.distinctChats.broadcast++;
    else if(chat.endsWith('@newsletter'))stages.distinctChats.newsletter++;
  }
  let legacyKeep=[];
  if(legacySurvivors.length){
    if(windowChats.some(chat=>groupSuffix.test(chat))){
      for(const candidate of legacySurvivors)stages.rejected.group++;
    }else if(windowChats.length===1){
      legacyKeep=legacySurvivors;
    }else if(windowChats.length===2&&
      windowChats.some(chat=>chat.endsWith('@c.us'))&&
      windowChats.some(chat=>chat.endsWith('@lid'))&&
      lidCorroborated(windowChats)){
      legacyKeep=legacySurvivors;
    }else{
      for(const candidate of legacySurvivors)stages.rejected.window++;
    }
  }
  // R7' — F3 gate, evaluated only when a bare candidate survived (G6).
  let bareKeep=[];
  if(bareSurvivors.length){
    const gate=bareGate(main);
    if(gate==='ok')bareKeep=bareSurvivors;
    else if(gate==='group')for(const candidate of bareSurvivors)stages.rejected.group++;
    else for(const candidate of bareSurvivors)stages.rejected.gate++;
  }
  // Direction per kept candidate (resolutions computed above). The
  // absence rule v2 (§4.6) runs in this second pass, after every
  // presence resolution: A3' needs to know whether ANY kept candidate
  // in this call resolved by presence — any adopted signal, any mode.
  const keep=[...legacyKeep,...bareKeep];
  let windowPresence=false;
  for(const candidate of keep){
    if(resolutions.get(candidate)?.direction)windowPresence=true;
  }
  for(const candidate of keep){
    const result=resolutions.get(candidate);
    let direction=result.direction;
    let usedAbsence=false;
    if(!direction&&!result.conflict&&
      result.votes.class===null&&result.votes.tail===null&&
      result.votes.icon===null&&result.votes.geometry===null&&
      ABSENCE_AS_RECEIVED&&result.absenceEligible&&windowPresence){
      // A1'/A4' were precomputed in resolveDirection (absenceEligible);
      // A2' is the all-null vote set checked above; A3' is
      // windowPresence; A5' is the ABSENCE_AS_RECEIVED constant.
      direction='entrada';
      usedAbsence=true;
    }
    if(direction){
      if(usedAbsence)stages.absenceUsed++;
      stages.readable[candidate.form]++;
      outcome.set(candidate,{node:candidate.node,id:candidate.id,direction,plain:true});
    }else if(result.conflict){
      stages.rejected.directionConflict++;
    }else{
      stages.rejected.directionNone++;
    }
  }
  const entries=[];
  for(const item of items){
    const entry=outcome.get(item);
    if(entry)entries.push(entry);
  }
  return entries;
}
// Fingerprint of the rendered conversation, built only from message
// identifiers and directions. A new incoming message changes the tail.
function readConversationActivity(){
  const main=document.querySelector('#main');
  const entries=messageEntries(main);
  // A conversa aberta e vazia já é uma referência para a primeira resposta.
  if(!entries.length&&!main?.querySelector('header'))return null;
  const incomingIds=entries.filter(entry=>entry.direction==='entrada').map(entry=>entry.id);
  return {incoming:incomingIds.length,lastIncomingId:incomingIds.at(-1)||null,
    previousIncomingIds:incomingIds.slice(-21,-1),total:entries.length,
    lastId:entries.at(-1)?.id||null};
}

// Visible messages of the open conversation, oldest first. The panel uses
// them only when the CRM has no synchronized history for the contact yet,
// so a substantive first message from the client is never answered with a
// generic opening.
function readConversationMessages(limit=20){
  const messages=[];
  for(const {node,id,direction} of messageEntries()){
    const time=parsePrePlainTime(prePlainOf(node).value);
    const parts=[...(node.querySelectorAll?.('span.selectable-text')||[])].map(part=>part.textContent||'');
    let body=parts.join('').trim();
    if(!body)body=(node.querySelector?.('[data-testid="msg-text"]')?.textContent||'').trim();
    let kind='text';
    if(node.querySelector?.('video'))kind='video';
    else if(node.querySelector?.('audio, [data-testid="audio-play"]'))kind='audio';
    else if(node.querySelector?.('img'))kind='image';
    else if(node.querySelector?.('[data-testid="document-thumb"], [data-testid="doc-thumb"]'))kind='document';
    if(!body&&kind==='text')continue;
    messages.push({id,direction,kind,body:body.slice(0,1000),...(time?{time}:{})});
  }
  return messages.slice(-limit);
}

function withActivity(chat){
  if(!chat||typeof chat!=='object')return chat;
  const activity=readConversationActivity();
  return activity?{...chat,activity}:chat;
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id)return;
  if(message?.type==='okada-follow-chat')reply(withActivity(scopeNameConfirmation(followActiveChat())));
  if(message?.type==='okada-verify-chat')reply(withActivity(scopeNameConfirmation(followActiveChat(false))));
  // Converged identity resolution (0.3.76): the manual read uses the same
  // path as the passive verification — followActiveChat with the probe
  // disabled — so a phone already verified by the probe for the current
  // selection is available to every consumer, and no read path resolves
  // identity by a different rule.
  if(message?.type==='okada-active-chat')reply(withActivity(scopeNameConfirmation(followActiveChat(false))));
  if(message?.type==='okada-conversation-messages')reply({messages:readConversationMessages()});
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
      if(attributeName==='aria-selected')return Boolean(target.closest?.('#pane-side'));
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
