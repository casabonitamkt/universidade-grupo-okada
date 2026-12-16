(function(global){
  'use strict';
  const SBURL='https://mjtphztvjnfjlhtxtwjz.supabase.co';
  const PUBLISHABLE_KEY='sb_publishable_tu2xBCVGLQyPyddMT-poMQ_BFRx2nmx';
  const KEEP_KEY='cb_keep_login_v1';
  const DIRECTORS=new Set(['4215da90-7c48-4c6b-bd96-af504c9557b5','2846416e-03af-432d-b2d2-26431d5d069f']);
  const $=id=>document.getElementById(id);
  const keep=()=>{try{return localStorage.getItem(KEEP_KEY)!=='false'}catch{return true}};
  const storage={
    getItem(key){try{return(keep()?localStorage:sessionStorage).getItem(key)}catch{return null}},
    setItem(key,value){try{(keep()?localStorage:sessionStorage).setItem(key,value);(keep()?sessionStorage:localStorage).removeItem(key)}catch{}},
    removeItem(key){try{localStorage.removeItem(key);sessionStorage.removeItem(key)}catch{}}
  };
  const initialHash=new URLSearchParams(global.location.hash.replace(/^#/,''));
  const initialQuery=new URLSearchParams(global.location.search);
  const recoveryTokenHash=initialQuery.get('token_hash');
  let recoveryMarker=['recovery','invite'].includes(initialHash.get('type'))||['recovery','invite'].includes(initialQuery.get('type'))||initialQuery.has('code');
  try{recoveryMarker=recoveryMarker||sessionStorage.getItem('crm_recovery_pending')==='1'}catch{}
  const initialError=Boolean(initialHash.get('error')||initialQuery.get('error')||initialHash.get('error_code')||initialQuery.get('error_code'));
  const client=global.supabase.createClient(SBURL,PUBLISHABLE_KEY,{auth:{persistSession:true,storage,flowType:'implicit',detectSessionInUrl:true}});
  let recoveryReady=false,recoveryEvent=false,sessionGeneration=0,mobilePanel=null,requestBusy=false,updateBusy=false;
  const page=document.body.dataset.page;
  function status(id,text,error=false){const e=$(id);if(e){e.textContent=text;e.classList.toggle('error',error);}}
  function scrubRecoveryUrl(){
    if(global.location.hash||initialQuery.has('code')||initialQuery.has('token_hash')){
      try{global.history.replaceState(null,'',global.location.pathname)}catch{}
    }
  }
  function loginError(error){
    if(error?.code==='email_not_confirmed')return 'Seu e-mail ainda precisa de confirmação. Confira a mensagem de acesso ou peça à administração para verificar o cadastro.';
    if(error?.code==='over_request_rate_limit'||error?.status===429)return 'Muitas tentativas. Aguarde alguns minutos antes de tentar novamente.';
    return 'Não foi possível entrar. Confira o e-mail e a senha ou use a recuperação de acesso.';
  }
  async function token(){const {data}=await client.auth.getSession();return data?.session?.access_token||null;}
  async function renderAccount(session){
    const generation=++sessionGeneration;
    mobilePanel?.dispose();mobilePanel=null;
    $('access-mobile').hidden=true;
    $('access-mobile-login-note').hidden=false;
    $('access-account').hidden=true;
    $('access-account-name').textContent='';
    $('access-account-details').textContent='';
    $('access-master-link').hidden=true;
    status('access-account-status','');
    if(!session){
      $('access-login').hidden=false;
      return;
    }
    const {data:profile,error}=await client.from('profiles').select('id,full_name,role,store').eq('id',session.user.id).single();
    if(generation!==sessionGeneration)return;
    if(error||!profile){
      $('access-login').hidden=false;
      status('access-login-status','Seu login foi reconhecido, mas o perfil não está disponível. Peça à administração para conferir seu cadastro.',true);
      return;
    }
    status('access-login-status','');
    $('access-login').hidden=true;$('access-account').hidden=false;$('access-mobile').hidden=false;$('access-mobile-login-note').hidden=true;
    $('access-account-name').textContent=profile.full_name||'Sua conta';
    $('access-account-details').textContent=[profile.store,session.user.email].filter(Boolean).join(' · ');
    $('access-master-link').hidden=!(profile.role==='admin'&&DIRECTORS.has(session.user.id));
    mobilePanel=global.CrmMobile?.mount({container:$('access-mobile'),getToken:token});
  }
  function showRecovery(session){
    recoveryReady=Boolean(session?.user&&!initialError&&(recoveryEvent||recoveryMarker));
    $('recovery-update').hidden=!recoveryReady;
    $('recovery-request').hidden=recoveryReady;
    if(recoveryReady){
      $('recovery-identity').textContent='Conta: '+(session.user.email||'e-mail cadastrado');
      try{sessionStorage.setItem('crm_recovery_pending','1')}catch{}
    }
    scrubRecoveryUrl();
  }
  client.auth.onAuthStateChange((event,session)=>{
    // SDK callbacks must not await another Auth call in the same lock.
    if(event==='PASSWORD_RECOVERY'){
      recoveryEvent=true;recoveryMarker=true;
      if(page==='recovery')setTimeout(()=>showRecovery(session),0);
      else {try{sessionStorage.setItem('crm_recovery_pending','1')}catch{}global.location.assign('/recuperar-senha.html');}
      return;
    }
    if(page==='access'&&['SIGNED_IN','SIGNED_OUT','INITIAL_SESSION'].includes(event))setTimeout(()=>{void renderAccount(session)},0);
    if(page==='recovery'&&event==='SIGNED_OUT'){recoveryReady=false;$('recovery-update').hidden=true;}
  });
  if(page==='access'){
    const lead=initialQuery.get('lead')||'';
    const fromNotification=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(lead);
    const portfolioLink=$('access-open-portfolio');
    portfolioLink.href=fromNotification?'/crm-piloto.html?lead='+lead:'/crm-piloto.html';
    if(fromNotification)portfolioLink.textContent='Abrir atendimento do aviso';
    global.CrmMobile?.init({getToken:token});
    $('access-keep').checked=keep();
    $('access-show-password').onclick=()=>{const input=$('access-password'),show=input.type==='password';input.type=show?'text':'password';$('access-show-password').textContent=show?'Ocultar':'Mostrar';$('access-show-password').setAttribute('aria-pressed',String(show));$('access-show-password').setAttribute('aria-label',show?'Ocultar senha':'Mostrar senha');};
    $('access-login-form').addEventListener('submit',async event=>{
      event.preventDefault();const button=$('access-login-button');if(button.disabled)return;
      const email=$('access-email').value.trim().toLowerCase(),password=$('access-password').value;
      if(!email||password.length<8){status('access-login-status','Informe seu e-mail e a senha cadastrada.',true);return;}
      try{localStorage.setItem(KEEP_KEY,String($('access-keep').checked))}catch{}
      button.disabled=true;status('access-login-status','Entrando…');
      try{
        const {data,error}=await client.auth.signInWithPassword({email,password});
        if(error)throw error;
        $('access-password').value='';
        await renderAccount(data.session);
      }
      catch(error){status('access-login-status',loginError(error),true);}finally{button.disabled=false;}
    });
    $('access-signout').onclick=async()=>{
      const button=$('access-signout');button.disabled=true;
      let pushRevoked=true;try{await global.CrmMobile?.beforeSignOut({getToken:token});}catch{pushRevoked=false;}
      try{const {error}=await client.auth.signOut({scope:'local'});if(error)throw error;await renderAccount(null);if(!pushRevoked)status('access-login-status','Sessão encerrada. Não foi possível confirmar a desativação dos avisos. Em aparelho compartilhado, desative as notificações deste site nas configurações do navegador.',true);}
      catch{status('access-account-status','Não foi possível encerrar a sessão. Tente novamente.',true);}finally{button.disabled=false;}
    };
    void client.auth.getSession().then(({data})=>renderAccount(data?.session)).catch(()=>status('access-login-status','Não foi possível restaurar sua sessão. Entre novamente.',true));
  }
  if(page==='recovery'){
    if(initialError)status('recovery-request-status','Este link expirou, já foi usado ou não é válido. Solicite um novo link abaixo.',true);
    $('recovery-request-form').addEventListener('submit',async event=>{
      event.preventDefault();if(requestBusy)return;
      const email=$('recovery-email').value.trim().toLowerCase();if(!email)return;
      requestBusy=true;$('recovery-request-button').disabled=true;status('recovery-request-status','Solicitando o link…');
      try{
        const {error}=await client.auth.resetPasswordForEmail(email,{redirectTo:global.location.origin+'/recuperar-senha.html'});
        if(error)throw error;
        status('recovery-request-status','Se este e-mail estiver cadastrado e o envio estiver disponível, você receberá um link para definir a senha. Confira a caixa de entrada e o spam. Aguarde um minuto antes de pedir outro.');
        setTimeout(()=>{requestBusy=false;$('recovery-request-button').disabled=false;},60000);
      }catch(error){
        requestBusy=false;$('recovery-request-button').disabled=false;
        status('recovery-request-status',error?.status===429||error?.code==='over_email_send_rate_limit'?'Aguarde alguns minutos antes de solicitar outro link.':'Não foi possível enviar o link. Tente novamente; se persistir, peça à administração para verificar o envio de e-mails de acesso.',true);
      }
    });
    $('recovery-update-form').addEventListener('submit',async event=>{
      event.preventDefault();if(updateBusy||!recoveryReady)return;
      const password=$('recovery-password').value,confirmation=$('recovery-confirm').value;
      if(password.length<12||password.length>128){status('recovery-update-status','Escolha uma senha entre 12 e 128 caracteres.',true);return;}
      if(password!==confirmation){status('recovery-update-status','As duas senhas precisam ser iguais.',true);return;}
      updateBusy=true;$('recovery-update-button').disabled=true;status('recovery-update-status','Salvando sua senha…');
      try{
        const {error}=await client.auth.updateUser({password});if(error)throw error;
        $('recovery-password').value='';$('recovery-confirm').value='';
        recoveryReady=false;recoveryMarker=false;recoveryEvent=false;
        try{sessionStorage.removeItem('crm_recovery_pending')}catch{}
        try{await client.auth.signOut({scope:'global'})}catch{}
        $('recovery-request').hidden=true;$('recovery-update').hidden=true;$('recovery-complete').hidden=false;
        scrubRecoveryUrl();
      }catch(error){
        status('recovery-update-status',error?.code==='weak_password'?'Escolha uma senha mais forte, com palavras diferentes e mais caracteres.':'Não foi possível salvar. O link pode ter expirado; solicite um novo link de recuperação.',true);
      }finally{updateBusy=false;$('recovery-update-button').disabled=false;}
    });
    async function initializeRecovery(){
      if(recoveryTokenHash){
        // The director-assisted link is a Supabase one-time recovery credential.
        // Only Auth verifies it; no client flag can create or bypass a session.
        if(initialQuery.get('type')!=='recovery'||!/^[A-Za-z0-9_-]{16,512}$/.test(recoveryTokenHash)){
          recoveryReady=false;recoveryMarker=false;
          try{sessionStorage.removeItem('crm_recovery_pending')}catch{}
          $('recovery-update').hidden=true;$('recovery-request').hidden=false;
          status('recovery-request-status','Este link não é válido. Solicite outro link de recuperação.',true);scrubRecoveryUrl();return;
        }
        status('recovery-request-status','Validando o link de acesso…');
        try{
          const {data,error}=await client.auth.verifyOtp({token_hash:recoveryTokenHash,type:'recovery'});
          if(error||!data?.session)throw error||new Error('recovery_session_missing');
          recoveryEvent=true;recoveryMarker=true;showRecovery(data.session);
        }catch{
          recoveryReady=false;recoveryMarker=false;
          try{sessionStorage.removeItem('crm_recovery_pending')}catch{}
          $('recovery-update').hidden=true;$('recovery-request').hidden=false;
          status('recovery-request-status','Este link expirou, já foi usado ou não é válido. Solicite outro link à administração ou pelo e-mail abaixo.',true);
        }finally{scrubRecoveryUrl();}
        return;
      }
      try{
        const {data,error}=await client.auth.getSession();
        if(error)throw error;
        showRecovery(data?.session);
      }catch{
        status('recovery-request-status','Não foi possível validar este link. Solicite outro para continuar.',true);scrubRecoveryUrl();
      }
    }
    void initializeRecovery();
  }
})(window);
