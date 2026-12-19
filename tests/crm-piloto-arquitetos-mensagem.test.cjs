'use strict';
/* Mensagem de prospecção pesquisada dos arquitetos (decisão do Bruno,
   19/12/2026): a tela da consultora mostra, no bloco "Arquitetos de hoje" e
   na carteira ("Meus arquitetos"), a prospect_message gravada em
   architect_portfolio, com o research_summary como contexto, o botão
   "Copiar mensagem" (texto exato) e, havendo telefone, o botão
   "Enviar no WhatsApp" (wa.me com a mensagem preenchida). Sem mensagem
   gravada, a seção não aparece. No mesmo espírito, o Instagram do
   arquiteto (instagram_url, também da pesquisa) aparece como link clicável
   com o @ nos dois lugares, como base de conversa; sem Instagram gravado,
   nada é mostrado. Este teste extrai as funções reais do crm-piloto.html
   e prova o comportamento com um DOM mínimo. */
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'..','crm-piloto.html'),'utf8');

function sliceBetween(startMarker,endMarker){
  const start=html.indexOf(startMarker);
  assert.ok(start>=0,'trecho não encontrado: '+startMarker);
  const end=html.indexOf(endMarker,start);
  assert.ok(end>start,'fim do trecho não encontrado: '+endMarker);
  return html.slice(start,end);
}
const helpers=sliceBetween('function architectProspectWhatsAppUrl','function architectSuggestedMessage');

function makeNode(tag,text){
  return {
    tagName:String(tag).toUpperCase(),textContent:text||'',className:'',children:[],
    hidden:false,attrs:{},listeners:{},value:'',readOnly:false,rows:0,href:'',target:'',rel:'',type:'',
    setAttribute(k,v){this.attrs[k]=v;},
    append(...kids){this.children.push(...kids);},
    addEventListener(type,fn){(this.listeners[type]||(this.listeners[type]=[])).push(fn);},
    focus(){},select(){},
    async click(){for(const fn of this.listeners.click||[])await fn();},
  };
}
let copied=null;
function makeContext(){
  const ctx={console,node:makeNode,setTimeout:()=>{},navigator:{clipboard:{writeText:async t=>{copied=t;}}}};
  vm.createContext(ctx);
  vm.runInContext(helpers,ctx);
  return ctx;
}
function findAll(nodeOut,tagName,acc=[]){
  if(!nodeOut||typeof nodeOut!=='object')return acc;
  if(nodeOut.tagName===tagName)acc.push(nodeOut);
  for(const kid of nodeOut.children||[])findAll(kid,tagName,acc);
  return acc;
}
const MESSAGE='Olá, Adriana! Aqui é a Aline, da Casa Bonita Móveis de Umuarama.\nTe convido a conhecer o showroom. O que acha?';
function row(overrides={}){
  return Object.assign({
    architect_name:'Adriana de Alcantara',phone:'5544998075819',
    prospect_message:MESSAGE,research_summary:'Escritório de interiores em Umuarama.',
    instagram_url:'https://www.instagram.com/adriana.alcantara.arq',
  },overrides);
}

test('sem prospect_message (ou só espaços), o bloco não existe',()=>{
  const ctx=makeContext();
  assert.equal(ctx.architectProspectBlock(row({prospect_message:null})),null);
  assert.equal(ctx.architectProspectBlock(row({prospect_message:''})),null);
  assert.equal(ctx.architectProspectBlock(row({prospect_message:'   \n  '})),null);
  assert.equal(ctx.architectProspectBlock(null),null);
});

test('bloco mostra resumo como contexto e a mensagem completa e exata',()=>{
  const ctx=makeContext();
  const block=ctx.architectProspectBlock(row());
  assert.ok(block,'bloco deveria existir');
  assert.equal(block.className,'architect-prospect');
  const texts=findAll(block,'SPAN').map(n=>n.textContent);
  assert.ok(texts.some(t=>t==='Mensagem de prospecção pronta'),'título da seção');
  assert.ok(texts.some(t=>t==='Escritório de interiores em Umuarama.'),'research_summary visível');
  const areas=findAll(block,'TEXTAREA');
  assert.equal(areas.length,1);
  assert.equal(areas[0].value,MESSAGE,'textarea traz a mensagem exata');
  assert.equal(areas[0].readOnly,true,'mensagem pronta não é editável na tela');
});

test('sem research_summary, o bloco sai só com a mensagem (sem placeholder)',()=>{
  const ctx=makeContext();
  const block=ctx.architectProspectBlock(row({research_summary:null}));
  assert.ok(block);
  const spans=findAll(block,'SPAN');
  assert.equal(spans.length,1,'só o título, nenhum resumo vazio');
  assert.equal(findAll(block,'TEXTAREA')[0].value,MESSAGE);
});

test('botões: Copiar grava o texto exato e WhatsApp abre o wa.me preenchido',async()=>{
  const ctx=makeContext();
  const block=ctx.architectProspectBlock(row());
  const buttons=findAll(block,'BUTTON');
  assert.equal(buttons.length,1);
  assert.equal(buttons[0].textContent,'Copiar mensagem');
  copied=null;
  await buttons[0].click();
  assert.equal(copied,MESSAGE,'clipboard recebeu a mensagem exata');
  const links=findAll(block,'A');
  assert.equal(links.length,1);
  assert.equal(links[0].textContent,'Enviar no WhatsApp');
  assert.equal(links[0].href,'https://wa.me/5544998075819?text='+encodeURIComponent(MESSAGE));
  assert.equal(links[0].target,'_blank');
});

test('sem telefone válido, não há botão de WhatsApp (só o Copiar)',()=>{
  const ctx=makeContext();
  for(const phone of [null,'','123']){
    const block=ctx.architectProspectBlock(row({phone}));
    assert.ok(block,'bloco existe mesmo sem telefone');
    assert.equal(findAll(block,'A').length,0,'sem link de WhatsApp para telefone '+JSON.stringify(phone));
    assert.equal(findAll(block,'BUTTON').length,1,'copiar continua disponível');
  }
});

test('telefone sem DDI ganha o prefixo 55 no wa.me',()=>{
  const ctx=makeContext();
  const block=ctx.architectProspectBlock(row({phone:'(44) 99807-5819'}));
  const links=findAll(block,'A');
  assert.equal(links.length,1);
  assert.ok(links[0].href.startsWith('https://wa.me/5544998075819?text='),'href='+links[0].href);
});

test('instagram: link clicável com o @, em nova aba, a partir da URL gravada',()=>{
  const ctx=makeContext();
  const link=ctx.architectInstagramLink(row());
  assert.ok(link,'link deveria existir');
  assert.equal(link.tagName,'A');
  assert.equal(link.textContent,'@adriana.alcantara.arq');
  assert.equal(link.href,'https://www.instagram.com/adriana.alcantara.arq');
  assert.equal(link.target,'_blank');
  assert.equal(link.rel,'noopener');
  assert.equal(link.className,'architect-instagram');
  assert.match(link.attrs['aria-label'],/Adriana de Alcantara/);
});

test('instagram: sem URL gravada ou fora do formato de perfil, nada é mostrado',()=>{
  const ctx=makeContext();
  assert.equal(ctx.architectInstagramLink(row({instagram_url:null})),null);
  assert.equal(ctx.architectInstagramLink(row({instagram_url:''})),null);
  assert.equal(ctx.architectInstagramLink(row({instagram_url:'   '})),null);
  assert.equal(ctx.architectInstagramLink(row({instagram_url:'https://www.instagram.com/p/DeffKJ8n6EG/'})),null,'link de post não é perfil');
  assert.equal(ctx.architectInstagramLink(row({instagram_url:'https://example.com/adriana'})),null);
  assert.equal(ctx.architectInstagramLink(null),null);
  const trailing=ctx.architectInstagramLink(row({instagram_url:'https://www.instagram.com/adriana.alcantara.arq/'}));
  assert.ok(trailing,'barra final é aceita');
  assert.equal(trailing.textContent,'@adriana.alcantara.arq');
});

test('integração: as duas consultas pedem as colunas novas e os dois cartões usam o bloco',()=>{
  const selects=html.match(/prospect_message,research_summary/g)||[];
  assert.equal(selects.length,2,'select de Arquitetos de hoje e o da carteira incluem prospect_message,research_summary');
  const todayCard=sliceBetween('function architectTodayCard','function renderArchitectsToday');
  assert.ok(todayCard.includes('architectProspectBlock(row)'),'cartão de hoje anexa o bloco');
  const portfolio=sliceBetween('async function refreshArchitectPortfolio','/* Demonstração: carteira fictícia');
  assert.ok(portfolio.includes('architectProspectBlock(row)'),'item da carteira anexa o bloco');
  assert.ok(portfolio.includes("node('button','Mensagem de prospecção')"),'carteira tem o botão que revela a mensagem');
});

test('integração: instagram_url nas duas consultas e o link nos dois cartões',()=>{
  const selects=html.match(/research_summary,instagram_url/g)||[];
  assert.equal(selects.length,2,'select de Arquitetos de hoje e o da carteira incluem instagram_url');
  const todayCard=sliceBetween('function architectTodayCard','function renderArchitectsToday');
  assert.ok(todayCard.includes('architectInstagramLink(row)'),'cartão de hoje mostra o Instagram');
  const portfolio=sliceBetween('async function refreshArchitectPortfolio','/* Demonstração: carteira fictícia');
  assert.ok(portfolio.includes('architectInstagramLink(row)'),'item da carteira mostra o Instagram');
});
