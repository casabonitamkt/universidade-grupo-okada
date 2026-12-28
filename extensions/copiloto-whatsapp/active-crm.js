(() => {
  if (globalThis.okadaCopilotListenerInstalled) return;
const conversationVisible=()=>Boolean(document.querySelector('#conversation-layout .conversation-box')?.getClientRects().length);
function notifySelectionChange(){
  if(!document.hidden)chrome.runtime.sendMessage?.({type:'okada-selection-changing'})?.catch(()=>{});
}
document.addEventListener?.('click',event=>{
  if(event.target?.closest?.('#leads button[data-lead-id]'))notifySelectionChange();
},true);
const layout=document.querySelector('#conversation-layout');
if(layout&&typeof MutationObserver==='function'){
  let wasVisible=conversationVisible();
  new MutationObserver(()=>{
    const visible=conversationVisible();
    if(wasVisible&&!visible)notifySelectionChange();
    wasVisible=visible;
  }).observe(layout,{attributes:true,attributeFilter:['hidden','data-mobile-thread']});
}
// Read the CRM selection without copying the conversation or authentication data.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !['okada-active-chat','okada-follow-chat','okada-verify-chat','okada-chat-diagnostic'].includes(message?.type)) return;
  const selected=conversationVisible()?document.querySelector('#leads button[data-lead-id][aria-pressed="true"]'):null;
  if(message.type==='okada-chat-diagnostic'){
    reply({source:'crm',status:selected?.dataset.leadId?'selected':'no-selection'});
    return;
  }
  reply({source: 'crm', leadId: selected?.dataset.leadId || null});
});

  globalThis.okadaCopilotListenerInstalled = true;
})();
