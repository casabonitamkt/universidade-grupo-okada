(function(global){
  'use strict';
  const REGISTRATION='/crm-sw.js';
  let registrationPromise=null,installPrompt=null,initDone=false;
  const panels=new Set();
  const node=(tag,text,cls)=>{const e=document.createElement(tag);if(text!=null)e.textContent=String(text);if(cls)e.className=cls;return e;};
  function standalone(){return Boolean(global.matchMedia?.('(display-mode: standalone)').matches||global.navigator?.standalone);}
  function ios(){return /iPad|iPhone|iPod/.test(global.navigator?.userAgent||'')||(/Macintosh/.test(global.navigator?.userAgent||'')&&global.navigator?.maxTouchPoints>1);}
  function supported(){return Boolean(global.isSecureContext&&global.navigator?.serviceWorker&&global.PushManager&&global.Notification);}
  function toBytes(value){
    if(typeof value!=='string'||!/^[A-Za-z0-9_-]{80,100}$/.test(value))throw new Error('invalid_push_configuration');
    const raw=global.atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4));
    const bytes=Uint8Array.from(raw,c=>c.charCodeAt(0));
    if(bytes.length!==65||bytes[0]!==4)throw new Error('invalid_push_configuration');
    return bytes;
  }
  function register(){
    if(!global.isSecureContext||!global.navigator?.serviceWorker)return Promise.reject(new Error('unsupported_browser'));
    if(!registrationPromise)registrationPromise=global.navigator.serviceWorker.register(REGISTRATION,{scope:'/',updateViaCache:'none'}).then(async registration=>{
      if(!registration.active)await global.navigator.serviceWorker.ready;
      return registration;
    }).catch(error=>{registrationPromise=null;throw error;});
    return registrationPromise;
  }
  function init(){
    if(initDone)return;initDone=true;
    global.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;for(const p of panels)p.refreshInstall();});
    global.addEventListener('appinstalled',()=>{installPrompt=null;for(const p of panels)p.refreshInstall();});
    document.addEventListener('visibilitychange',()=>{
      if(document.hidden)return;
      for(const panel of panels)void panel.refresh();
    });
    if(global.isSecureContext&&global.navigator?.serviceWorker)void register().catch(()=>{});
  }
  async function api(getToken,body){
    const token=await getToken();
    if(!token)throw new Error('authentication_required');
    const response=await fetch('/api/crm-notifications',{
      method:body?'POST':'GET',cache:'no-store',
      headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)
    });
    let data;try{data=await response.json()}catch{throw new Error('notifications_unavailable')}
    if(!response.ok)throw new Error(response.status===401?'authentication_required':data?.error||'notifications_unavailable');
    return data;
  }
  const messageFor=error=>error?.message==='authentication_required'
    ?'Entre novamente na sua conta para configurar os avisos.'
    :error?.name==='NotAllowedError'?'O celular não permitiu os avisos. Confira as permissões do aplicativo ou navegador.'
    :error?.message==='notifications_not_configured'||error?.message==='push_not_configured'||error?.message==='invalid_push_configuration'
      ?'Os avisos ainda precisam de configuração da administração. Tente novamente após a liberação.'
      :'Não foi possível concluir. Confira a conexão e tente novamente.';
  async function beforeSignOut({getToken}={}){
    if(!global.navigator?.serviceWorker)return;
    let registration;try{registration=await global.navigator.serviceWorker.getRegistration('/')}catch{return}
    let subscription;try{subscription=await registration?.pushManager.getSubscription()}catch{return}
    if(!subscription)return;
    let serverDisabled=false,deviceDisabled=false;
    if(getToken){try{await api(getToken,{action:'unsubscribe',endpoint:subscription.endpoint});serverDisabled=true;}catch{}}
    try{deviceDisabled=await subscription.unsubscribe()}catch{}
    if(!serverDisabled&&!deviceDisabled)throw new Error('unsubscribe_not_confirmed');
  }
  function mount({container,getToken}){
    if(!container||typeof getToken!=='function')throw new Error('mobile_panel_configuration');
    init();
    let disposed=false,busy=false,config=null,confirmed=false;
    let checkingStatus=false,checkAgain=false;
    const heading=node('h2','Seu CRM no celular'),intro=node('p','Instale o atalho e autorize os avisos neste aparelho. As notificações podem chegar com a página fechada.');
    const installStatus=node('p',null,'crm-mobile-note');
    const installButton=node('button','Instalar CRM','crm-mobile-button');installButton.type='button';
    const instructions=node('ol',null,'crm-mobile-steps');
    const status=node('p','Verificando configuração de avisos…','crm-mobile-status');status.setAttribute('role','status');status.setAttribute('aria-live','polite');
    const controls=node('div',null,'crm-mobile-actions');
    const enable=node('button','Ativar avisos neste aparelho','crm-mobile-button');enable.type='button';enable.disabled=true;
    const test=node('button','Testar aviso neste aparelho','crm-mobile-button secondary');test.type='button';test.disabled=true;
    const disable=node('button','Desativar avisos deste aparelho','crm-mobile-button secondary');disable.type='button';disable.disabled=true;
    controls.append(enable,test,disable);
    const privacy=node('p','O aviso não mostra nome, telefone, resumo ou foto do cliente na tela bloqueada. Para ver o lead, abra o CRM com a sua conta. Em aparelho compartilhado, saia da conta ao terminar.','crm-mobile-note');
    const linkConfirmed='Avisos vinculados à sua conta neste aparelho. Toque em Testar aviso e confira a notificação.';
    container.replaceChildren(heading,intro,installStatus,installButton,instructions,status,controls,privacy);
    container.classList.add('crm-mobile-panel');
    function setStatus(text){if(!disposed)status.textContent=text;}
    function setBusy(value){
      busy=value;
      const permission=global.Notification?.permission;
      enable.disabled=value||!config||!supported()||permission==='denied'||(ios()&&!standalone());
      test.disabled=value||!confirmed||permission!=='granted';
      disable.disabled=value||!config;
    }
    function refreshInstall(){
      if(disposed)return;
      instructions.replaceChildren();
      installButton.hidden=!installPrompt||standalone();
      if(standalone()){installStatus.textContent='CRM aberto pelo atalho da tela inicial.';}
      else if(ios()){
        installStatus.textContent='No iPhone ou iPad, instale na tela inicial antes de ativar os avisos. Requer iOS/iPadOS 16.4 ou posterior.';
        for(const s of ['Abra este endereço no Safari e toque em Compartilhar.','Escolha Adicionar à Tela de Início e confirme Adicionar.','Abra o ícone CRM Grupo Okada, entre na sua conta e toque em Ativar avisos.'])instructions.append(node('li',s));
      }else{
        installStatus.textContent='No Android, use Instalar CRM quando disponível ou o menu do navegador.';
        for(const s of ['No Chrome, abra o menu de três pontos.','Escolha Instalar aplicativo ou Adicionar à tela inicial.','Abra o atalho CRM Grupo Okada e permita os avisos.'])instructions.append(node('li',s));
      }
      setBusy(busy);
    }
    const panel={refreshInstall,refresh};panels.add(panel);refreshInstall();
    installButton.onclick=async()=>{
      const prompt=installPrompt;if(!prompt||busy)return;
      installPrompt=null;refreshInstall();
      try{await prompt.prompt();await prompt.userChoice;}catch{}
      refreshInstall();
    };
    async function refresh(){
      if(disposed)return;
      if(busy){
        if(checkingStatus)checkAgain=true;
        return;
      }
      checkAgain=false;
      if(!supported()){
        setStatus(ios()&&!standalone()?'Primeiro adicione o CRM à tela inicial e abra pelo ícone para ativar os avisos.':'Este navegador não oferece notificações Web Push. Use um navegador atualizado e acesso HTTPS.');
        enable.disabled=true;test.disabled=true;disable.disabled=true;return;
      }
      confirmed=false;
      checkingStatus=true;
      setBusy(true);
      try{
        config=await api(getToken);
        if(disposed)return;
        toBytes(config.public_key);
        const registration=await register();
        const subscription=await registration.pushManager.getSubscription();
        if(disposed)return;
        if(global.Notification.permission==='denied')setStatus('Os avisos estão bloqueados neste aparelho. Libere as notificações nas configurações do aplicativo/navegador e volte aqui.');
        else if(ios()&&!standalone())setStatus('Abra o CRM pelo ícone da tela inicial para ativar os avisos.');
        else if(subscription){
          const link=await api(getToken,{action:'subscription_status',endpoint:subscription.endpoint});
          if(disposed)return;
          confirmed=global.Notification.permission==='granted'&&link.subscribed===true;
          setStatus(confirmed?linkConfirmed:'Este aparelho possui uma assinatura. Toque em Ativar avisos para confirmar o vínculo com a sua conta atual.');
        }
        else setStatus('Toque em Ativar avisos e aceite a permissão do celular.');
      }catch(error){config=null;setStatus(messageFor(error));}
      finally{
        checkingStatus=false;
        if(!disposed){
          setBusy(false);
          if(checkAgain&&!document.hidden)void refresh();
        }
      }
    }
    enable.onclick=async()=>{
      if(disposed||busy||!config||!supported()||(ios()&&!standalone()))return;
      if(global.Notification.permission==='denied'){setStatus('Libere as notificações nas configurações deste aplicativo/navegador e tente novamente.');return;}
      // Keep the permission request in the trusted click gesture, before awaits.
      let permissionRequest;
      try{permissionRequest=global.Notification.permission==='default'?global.Notification.requestPermission():Promise.resolve(global.Notification.permission);}
      catch(error){setStatus(messageFor(error));return;}
      setBusy(true);setStatus('Ativando os avisos neste aparelho…');
      let created=false,subscription;
      try{
        const permission=await permissionRequest;if(permission!=='granted'){setStatus('Permissão não concedida. Você pode ativar os avisos quando quiser.');return;}
        const registration=await register();
        subscription=await registration.pushManager.getSubscription();
        if(!subscription){subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:toBytes(config.public_key)});created=true;}
        await api(getToken,{action:'subscribe',subscription:subscription.toJSON()});
        confirmed=true;setStatus(linkConfirmed);
      }catch(error){confirmed=false;if(created&&subscription){try{await subscription.unsubscribe()}catch{}}setStatus(messageFor(error));}
      finally{setBusy(false);}
    };
    test.onclick=async()=>{
      if(disposed||busy||!confirmed)return;
      if(global.Notification.permission!=='granted'){
        await refresh();
        return;
      }
      setBusy(true);setStatus('Solicitando um aviso fictício para este aparelho…');
      try{
        const registration=await register();const subscription=await registration.pushManager.getSubscription();
        if(!subscription)throw new Error('subscription_required');
        await api(getToken,{action:'test',endpoint:subscription.endpoint});
        setStatus('Teste solicitado. Confira a notificação no celular. Entrega, som e exibição dependem das permissões, conexão e modo Foco/Não Perturbe do aparelho.');
      }catch(error){
        if(error?.message==='device_not_subscribed'||error?.message==='subscription_required'){
          confirmed=false;
          setStatus('O vínculo deste aparelho não está ativo. Toque em Ativar avisos neste aparelho para vinculá-lo novamente.');
        }else setStatus(messageFor(error));
      }finally{setBusy(false);}
    };
    disable.onclick=async()=>{
      if(disposed||busy)return;setBusy(true);
      try{await beforeSignOut({getToken});confirmed=false;setStatus('Avisos desativados neste aparelho. Você pode ativá-los novamente.');}
      catch(error){setStatus(messageFor(error));}finally{setBusy(false);}
    };
    void refresh();
    return Object.freeze({refresh,dispose(){disposed=true;panels.delete(panel);container.replaceChildren();}});
  }
  global.CrmMobile=Object.freeze({init,mount,beforeSignOut,standalone,isIOS:ios,decodeApplicationKey:toBytes});
})(window);
