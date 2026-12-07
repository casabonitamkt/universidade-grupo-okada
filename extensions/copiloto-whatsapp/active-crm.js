(() => {
  if (globalThis.okadaCopilotListenerInstalled) return;
// Read the CRM selection without copying the conversation or authentication data.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !['okada-active-chat','okada-follow-chat','okada-chat-diagnostic'].includes(message?.type)) return;
  const selected = document.querySelector('#leads button[data-lead-id][aria-pressed="true"]');
  if(message.type==='okada-chat-diagnostic'){
    reply({source:'crm',status:selected?.dataset.leadId?'selected':'no-selection'});
    return;
  }
  reply({source: 'crm', leadId: selected?.dataset.leadId || null});
});

  globalThis.okadaCopilotListenerInstalled = true;
})();
