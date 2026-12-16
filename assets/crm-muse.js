(function(global){
  'use strict';
  const IMAGE_TYPES=new Set(['image/jpeg','image/png','image/webp']);
  const MAX_PHOTO_BYTES=3*1024*1024;
  const label=(tag,text,className)=>{
    const element=document.createElement(tag);
    if(text!=null)element.textContent=String(text);
    if(className)element.className=className;
    return element;
  };
  // A credencial da integração nunca é usada no navegador. Cada leitura usa
  // a sessão humana e é autorizada novamente pelo servidor para este lead.
  function createPanel({container,getToken,demoMode=false}){
    let activeId=null,generation=0,photoGeneration=0,pending=false,controller=null,renderedKey=null;
    const photos=new Map(),photoRequests=new Map();
    function clearPhotos(){
      photoGeneration++;
      for(const request of photoRequests.values())request.abort();
      photoRequests.clear();
      for(const url of photos.values())URL.revokeObjectURL(url);
      photos.clear();
    }
    function reset(){
      generation++;
      controller?.abort();controller=null;
      clearPhotos();
      activeId=null;pending=false;renderedKey=null;
      container.replaceChildren();container.hidden=true;
    }
    const isCurrent=(id,version)=>activeId===id&&generation===version;
    function unavailable(message){
      generation++;controller?.abort();controller=null;pending=false;
      clearPhotos();renderedKey=null;
      container.replaceChildren(label('p',message,'crm-muse-status'));
      container.hidden=false;
    }
    async function openPhoto(attachment,button,slot,id,version){
      if(!isCurrent(id,version)||photoRequests.has(attachment.upload_id))return;
      const revision=photoGeneration;
      const request=new AbortController();
      photoRequests.set(attachment.upload_id,request);
      button.disabled=true;button.textContent='Carregando foto…';
      const current=()=>isCurrent(id,version)&&photoGeneration===revision;
      let url=null;
      try{
        const token=await getToken();
        if(!current()||request.signal.aborted)return;
        if(!token)throw new Error('session_required');
        const response=await fetch('/api/muse-photo?upload_id='+encodeURIComponent(attachment.upload_id),{
          method:'GET',headers:{Authorization:'Bearer '+token},cache:'no-store',signal:request.signal
        });
        if(!current())return;
        if(!response.ok){
          if(response.status===401||response.status===403){
            unavailable('A sessão não permite consultar esta qualificação. Atualize seu acesso ao CRM.');
            return;
          }
          if(response.status===404){
            const result=await response.json().catch(()=>null);
            if(!current())return;
            if(result?.error==='lead_not_found'){
              unavailable('Esta qualificação não está mais disponível para sua conta.');
              return;
            }
          }
          throw new Error('photo_unavailable');
        }
        const blob=await response.blob();
        if(!current())return;
        if(!IMAGE_TYPES.has(blob.type)||!blob.size||blob.size>MAX_PHOTO_BYTES)throw new Error('invalid_photo');
        url=URL.createObjectURL(blob);
        if(!current()){URL.revokeObjectURL(url);url=null;return;}
        photos.set(attachment.upload_id,url);
        const figure=label('figure',null,'crm-muse-photo');
        const image=label('img');image.alt='Foto do ambiente encaminhada pela Muse';
        const caption=label('figcaption',attachment.filename||'Foto do ambiente');
        const close=label('button','Fechar foto','crm-muse-button');close.type='button';
        function closePhoto(){
          if(!current()||photos.get(attachment.upload_id)!==url)return false;
          URL.revokeObjectURL(url);photos.delete(attachment.upload_id);
          slot.replaceChildren();button.hidden=false;button.disabled=false;button.textContent='Abrir foto privada';
          return true;
        }
        close.onclick=closePhoto;
        image.onerror=()=>{
          if(closePhoto())slot.append(label('p','O navegador não conseguiu exibir esta foto. Tente abrir novamente.','crm-muse-status'));
        };
        image.src=url;
        figure.append(image,caption,close);slot.replaceChildren(figure);button.hidden=true;
      }catch(error){
        if(current()&&error.name!=='AbortError'){
          if(error.message==='session_required')unavailable('Sua sessão expirou. Entre novamente no CRM para consultar esta qualificação.');
          else slot.replaceChildren(label('p','Não foi possível abrir a foto. Tente novamente.','crm-muse-status'));
        }
      }finally{
        if(photoRequests.get(attachment.upload_id)===request)photoRequests.delete(attachment.upload_id);
        if(current()){button.disabled=false;button.textContent='Abrir foto privada';}
      }
    }
    function render(data,id,version){
      clearPhotos();
      const heading=label('div',null,'crm-muse-heading');
      heading.append(label('strong','Lead qualificado pela Muse'));
      if(data.is_test===true)heading.append(label('span','TESTE FICTÍCIO','crm-muse-test'));
      const fields=label('dl',null,'crm-muse-fields');
      const add=(name,value)=>{
        fields.append(label('dt',name),label('dd',value||'Não informado'));
      };
      add('Canal',{whatsapp:'WhatsApp',instagram:'Instagram'}[data.channel]||'Não informado');
      add('Cidade / UF',[data.city,data.state].filter(Boolean).join(' / '));
      add('Produto de interesse',data.product_interest);
      add('Ambiente',data.room);
      const summary=label('div',null,'crm-muse-summary');
      summary.append(label('strong','Resumo do pré-atendimento'),label('p',data.qualification_summary||'Não informado'));
      const notice=label('p',data.is_test===true
        ?'Registro fictício para validar a integração. Não representa um cliente e não deve receber atendimento real.'
        :'Qualificação recebida. O histórico e o envio de mensagens deste canal ainda não estão conectados ao CRM.',
        'crm-muse-notice');
      container.replaceChildren(heading,fields,summary,notice);
      for(const attachment of Array.isArray(data.attachments)?data.attachments:[]){
        if(!attachment||typeof attachment.upload_id!=='string'||!IMAGE_TYPES.has(attachment.mime_type))continue;
        const row=label('div',null,'crm-muse-attachment'),slot=label('div');
        const button=label('button','Abrir foto privada','crm-muse-button');button.type='button';
        button.onclick=()=>openPhoto(attachment,button,slot,id,version);
        row.append(label('span',attachment.filename||'Foto do ambiente'),button,slot);
        container.append(row);
      }
      container.hidden=false;
    }
    async function load(lead){
      if(demoMode||!lead||lead.source!=='muse'){reset();return;}
      if(activeId!==lead.id){
        reset();activeId=lead.id;
        container.replaceChildren(label('p','Carregando a qualificação da Muse…','crm-muse-status'));
        container.hidden=false;
      }
      if(pending)return;
      pending=true;
      const id=activeId,version=generation;
      const request=new AbortController();controller=request;
      try{
        const token=await getToken();
        if(!isCurrent(id,version)||request.signal.aborted)return;
        if(!token)throw new Error('session_required');
        const response=await fetch('/api/muse-leads?lead_id='+encodeURIComponent(id),{
          method:'GET',headers:{Authorization:'Bearer '+token},cache:'no-store',signal:request.signal
        });
        if(!isCurrent(id,version))return;
        if(!response.ok)throw new Error('qualification_unavailable');
        const data=await response.json();
        if(!isCurrent(id,version))return;
        if(!data||data.lead_id!==id)throw new Error('invalid_qualification');
        const key=JSON.stringify(data);
        if(key!==renderedKey){render(data,id,version);renderedKey=key;}
      }catch(error){
        if(isCurrent(id,version)&&error.name!=='AbortError')unavailable('Não foi possível consultar a qualificação. Confira seu acesso ao CRM; a atualização automática tentará novamente.');
      }finally{
        if(isCurrent(id,version)){pending=false;if(controller===request)controller=null;}
      }
    }
    return Object.freeze({load,reset,dispose:reset});
  }
  global.CrmMuse=Object.freeze({createPanel});
})(window);
