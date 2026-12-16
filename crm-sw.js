'use strict';
// No fetch handler and no Cache API: authenticated pages, API responses, photos
// and session credentials are never copied into an offline cache.
const CRM_DEFAULT='/crm-piloto.html';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function crmNotificationUrl(candidate){
  try{
    const url=new URL(candidate||CRM_DEFAULT,self.location.origin);
    if(url.origin!==self.location.origin||url.pathname!==CRM_DEFAULT)return CRM_DEFAULT;
    const lead=url.searchParams.get('lead');
    return UUID.test(lead||'')?CRM_DEFAULT+'?lead='+encodeURIComponent(lead):CRM_DEFAULT;
  }catch{return CRM_DEFAULT;}
}
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
  let payload={};try{payload=event.data?.json()||{}}catch{}
  // Generic content avoids customer information on the lock screen even if
  // a future sender accidentally puts a name or qualification in the payload.
  const isTest=payload.type==='test'||payload.tag==='crm-push-test'||payload.is_test===true;
  const isAlert=payload.type==='sla';
  const title=isTest?'Teste do CRM Grupo Okada':isAlert?'Atendimento aguardando contato':'Novo lead na sua carteira';
  const body=isTest?'Este é um aviso fictício para conferir este aparelho.':isAlert?'Abra o CRM para conferir um atendimento que precisa de atenção.':'Abra o CRM para consultar a qualificação e iniciar o atendimento.';
  const tag=typeof payload.tag==='string'&&/^[a-zA-Z0-9:_-]{1,160}$/.test(payload.tag)?payload.tag:'crm-lead-notification';
  event.waitUntil(self.registration.showNotification(title,{
    body,tag,icon:'/assets/crm-icon-192.png',badge:'/assets/crm-icon-192.png',
    data:{url:crmNotificationUrl(payload.url)},renotify:false
  }));
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  const target=crmNotificationUrl(event.notification.data?.url);
  event.waitUntil((async()=>{
    const destinationUrl=new URL(target,self.location.origin);
    const url=destinationUrl.href;
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const crmWindows=windows.filter(client=>{
      try{
        const current=new URL(client.url);
        return current.origin===self.location.origin&&current.pathname===CRM_DEFAULT&&
          !current.searchParams.has('supervisao')&&!current.searchParams.getAll('visao').includes('demonstracao');
      }catch{return false}
    });
    let destination=crmWindows.find(client=>client.url===url);
    const leadId=destinationUrl.searchParams.get('lead');
    if(destination&&leadId){
      try{destination.postMessage({type:'crm-notification-lead',leadId});}
      catch{destination=null;}
    }
    if(!destination&&crmWindows.length)destination=await crmWindows[0].navigate(url).catch(()=>null);
    if(destination&&await destination.focus().catch(()=>null))return;
    await self.clients.openWindow(url);
  })());
});
