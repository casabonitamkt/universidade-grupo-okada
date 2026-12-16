(function(global){
  'use strict';
  function create({form,request}){
    const fieldset=form.querySelector('fieldset');
    const list=form.querySelector('[data-routing-consultants]');
    const status=form.querySelector('[role="status"]');
    let expected=[],version=0,busy=false;
    let controller=new AbortController();

    function render({consultants}){
      expected=consultants.filter(person=>person.round_robin_enabled).map(person=>person.slug);
      list.replaceChildren(...consultants.map(person=>{
        const label=document.createElement('label');
        const input=document.createElement('input');
        input.type='checkbox';
        input.value=person.slug;
        input.checked=person.round_robin_enabled;
        label.append(input,' '+person.full_name);
        return label;
      }));
      fieldset.disabled=consultants.length===0;
    }
    function reset(){
      version++;
      controller.abort();
      controller=new AbortController();
      busy=false;
      expected=[];
      list.replaceChildren();
      fieldset.disabled=true;
      status.textContent='';
    }
    async function load(message){
      if(busy)return;
      const revision=version;
      busy=true;
      fieldset.disabled=true;
      status.textContent='Consultando o rodízio…';
      try{
        const result=await request(undefined,controller.signal);
        if(version!==revision)return;
        render(result);
        status.textContent=message||(result.consultants.length?'':'Nenhum consultor disponível para o rodízio.');
      }catch(error){
        if(version!==revision)return;
        reset();
        status.textContent=error.message;
      }finally{
        if(version===revision)busy=false;
      }
    }
    form.addEventListener('submit',async event=>{
      event.preventDefault();
      if(busy||fieldset.disabled)return;
      const enabled=[...list.querySelectorAll('input:checked')].map(input=>input.value);
      if(!enabled.length){status.textContent='Selecione pelo menos uma pessoa para o rodízio.';return;}
      const revision=version;
      busy=true;
      fieldset.disabled=true;
      status.textContent='Salvando o rodízio…';
      try{
        const result=await request({enabled,expected},controller.signal);
        if(version!==revision)return;
        render(result);
        status.textContent='Rodízio atualizado.';
      }catch(error){
        if(version!==revision)return;
        if(error.status===409){
          busy=false;
          await load('O rodízio mudou em outra sessão. Confira a seleção atual antes de salvar.');
        }else if(error.status===401||error.status===403){
          reset();
          status.textContent=error.message;
        }else{
          fieldset.disabled=false;
          status.textContent=error.message;
        }
      }finally{
        if(version===revision)busy=false;
      }
    });
    return {load,reset};
  }
  global.CrmMuseRouting={create};
})(window);
