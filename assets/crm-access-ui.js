(function(global){
  'use strict';
  const make=(tag,text)=>{const e=document.createElement(tag);if(text!=null)e.textContent=String(text);return e;};
  function create({container,getToken}){
    let generation=0,pending=false;
    const status=make('p','Consulte os acessos da equipe.'),list=make('div'),refresh=make('button','Atualizar acessos');
    status.setAttribute('role','status');refresh.type='button';refresh.className='refresh';
    container.replaceChildren(make('h2','Acessos da equipe'),make('p','Consulte quem ainda precisa entrar. A direção pode gerar um link privado de primeiro acesso ou recuperação; nenhum e-mail é enviado por este botão.'),refresh,status,list);
    async function api(body){
      const token=await getToken();if(!token)throw new Error('Entre com sua conta de direção para consultar os acessos.');
      const response=await fetch('/api/crm-access',{method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,cache:'no-store'});
      let data;try{data=await response.json()}catch{data={}}
      if(!response.ok)throw new Error(response.status===401?'Sua sessão expirou. Entre novamente.':response.status===403?'Esta ação é restrita à direção autorizada.':'Não foi possível consultar ou gerar o acesso. Código '+response.status+'.');
      return data;
    }
    function reset(){generation++;pending=false;list.replaceChildren();status.textContent='Entre novamente para consultar os acessos.';}
    function row(user){
      const card=make('article');card.className='panel';card.style.marginTop='12px';
      card.append(make('h3',user.full_name||'Consultora'),make('p',user.email_masked||'E-mail cadastrado não informado'),make('p',(user.first_login_pending?'Primeiro login pendente':'Já realizou login')+' · '+(user.sign_in_allowed?'Acesso permitido':'Acesso precisa de revisão')));
      const generate=make('button',user.first_login_pending?'Gerar link de primeiro acesso':'Gerar link de recuperação');generate.type='button';generate.className='refresh';
      const result=make('div'),feedback=make('p');feedback.setAttribute('role','status');
      generate.onclick=async()=>{
        const version=generation;generate.disabled=true;feedback.textContent='Preparando o link privado…';result.replaceChildren();
        try{
          const data=await api({action:'create_access_link',user_id:user.id});if(version!==generation)return;
          const url=String(data.url||'');
          if(!/^https:\/\/(?:universidade-grupo-okada\.vercel\.app|universidade\.lojacasabonitamoveis\.com\.br|mjtphztvjnfjlhtxtwjz\.supabase\.co)\//.test(url))throw new Error('O servidor não confirmou um endereço de acesso válido.');
          const label=make('label','Link privado de uso único'),input=make('input');input.type='text';input.readOnly=true;input.value=url;input.style.width='100%';input.setAttribute('aria-label','Link privado de acesso');label.append(input);
          const copy=make('button','Copiar link privado');copy.type='button';copy.className='refresh';
          copy.onclick=async()=>{try{await global.navigator.clipboard.writeText(url);feedback.textContent='Link copiado. Entregue somente à pessoa indicada, por um canal privado.';}catch{input.focus();input.select();feedback.textContent='Selecione e copie o link manualmente.';}};
          const close=make('button','Ocultar link');close.type='button';close.className='refresh';close.onclick=()=>{input.value='';result.replaceChildren();feedback.textContent='Link ocultado desta tela.';};
          result.append(make('p','Entregue este link somente a '+(user.full_name||'esta pessoa')+'. O link é de uso único, sujeito ao prazo de expiração do acesso.'),label,copy,close);
          feedback.textContent='Link gerado. Nenhuma mensagem foi enviada automaticamente.';
        }catch(error){if(version===generation)feedback.textContent=error.message;}finally{generate.disabled=false;}
      };
      card.append(generate,feedback,result);return card;
    }
    async function load(){
      if(pending)return;pending=true;const version=generation;refresh.disabled=true;status.textContent='Consultando os acessos…';
      try{const data=await api();if(version!==generation)return;const users=Array.isArray(data.users)?data.users:[];list.replaceChildren(...users.map(row));status.textContent=users.length+' conta(s) de consultor. '+users.filter(u=>u.first_login_pending).length+' primeiro(s) login(s) pendente(s).';}
      catch(error){if(version===generation){list.replaceChildren();status.textContent=error.message;}}
      finally{if(version===generation)pending=false;refresh.disabled=false;}
    }
    refresh.onclick=load;
    return Object.freeze({load,reset,dispose:reset});
  }
  global.CrmAccess=Object.freeze({create});
})(window);
