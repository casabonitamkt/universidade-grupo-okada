(function(global){
  'use strict';
  const clock=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'});
  function create({form,request,onUpdated}){
    const controls=form.querySelector('fieldset');
    const select=form.querySelector('select');
    const status=form.querySelector('[role="status"]');
    const history=form.querySelector('ul');
    let current=null,state=null,pending=null,loading=false,version=0;
    let controller=new AbortController();

    function reset(){
      version++;
      controller.abort();
      controller=new AbortController();
      current=state=pending=null;
      loading=false;
      form.hidden=true;
      controls.disabled=true;
      history.replaceChildren();
      select.replaceChildren();
      status.textContent='';
    }
    function render(result){
      state=result;
      const candidates=result.candidates.filter(person=>person.id!==result.owner_consultant_id);
      select.replaceChildren(new Option('Selecione a nova pessoa responsável',''),
        ...candidates.map(person=>new Option(person.full_name||'Consultor',person.id)));
      history.replaceChildren(...result.history.map(move=>{
        const item=document.createElement('li');
        item.textContent=clock.format(new Date(move.changed_at))+' · '+(move.actor_name||'Diretoria')+
          ' moveu de '+(move.prior_owner_name||'consultor')+' para '+(move.new_owner_name||'consultor')+'.';
        return item;
      }));
      controls.disabled=candidates.length===0;
    }
    async function load(lead,message='',observedOwner=lead?.owner_consultant_id){
      reset();
      if(lead?.source!=='muse')return;
      current=lead;
      loading=true;
      form.hidden=false;
      status.textContent='Consultando a atribuição…';
      const generation=version;
      try{
        const result=await request(lead.id,undefined,controller.signal);
        if(version!==generation)return;
        render(result);
        if(lead.owner_consultant_id!==result.owner_consultant_id||observedOwner!==result.owner_consultant_id)
          onUpdated(lead.id,result.owner_consultant_id);
        status.textContent=message||(controls.disabled?'Nenhuma outra pessoa está disponível para receber este lead.':'');
      }catch(error){
        if(version===generation)status.textContent=error.message;
      }finally{
        if(version===generation)loading=false;
      }
    }
    function refresh(lead,observedOwner){
      if(current!==lead||loading||pending||lead.owner_consultant_id===observedOwner)return;
      return load(lead,'',observedOwner);
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(!current||!state||!select.value||controls.disabled)return;
      const generation=version,target=select.value;
      if(pending?.target!==target)pending={
        target,expected_owner:state.owner_consultant_id,revision:state.revision,request_id:crypto.randomUUID()
      };
      controls.disabled=true;
      status.textContent='Reatribuindo o lead…';
      try{
        const result=await request(current.id,pending,controller.signal);
        if(version!==generation)return;
        pending=null;
        render(result);
        onUpdated(current.id,result.owner_consultant_id);
        status.textContent='Responsável atualizado.';
      }catch(error){
        if(version!==generation)return;
        if(error.status===409){
          await load(current,'A atribuição mudou. Confira a responsável antes de tentar novamente.');
        }else{
          controls.disabled=error.status===401||error.status===403;
          status.textContent=error.message;
        }
      }
    });
    return {load,refresh,reset};
  }
  global.CrmMuseAssignment={create};
})(window);
