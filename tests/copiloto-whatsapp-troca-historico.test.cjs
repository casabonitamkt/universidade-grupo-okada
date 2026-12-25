const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const folder = path.join(__dirname, '../extensions/copiloto-whatsapp');

test('aguarda a retirada dos cartões antigos quando a troca já mostrou cartões do novo contato',()=>{
  const first={label:'Contato fictício A',jid:'100000000001@lid'};
  const second={label:'Contato fictício B',jid:'5500000000002@c.us'};
  let selected=first;
  const title={getAttribute:()=>selected.label};
  const header={querySelector:()=>title,querySelectorAll:()=>[]};
  const row={getAttribute:key=>key==='data-jid'?selected.jid:null,
    querySelectorAll:selector=>selector==='[title]'?[title]:[]};
  const message=(contact,suffix,text)=>({getAttribute:()=>`false_${contact.jid}_${suffix}`,
    querySelectorAll:selector=>selector==='span.selectable-text'?[{textContent:text}]:[]});
  const oldCard=message(first,'A','Histórico fictício A');
  const newCard=message(second,'B','Histórico fictício B');
  let cards=[oldCard],handle;
  const main={querySelector:selector=>selector==='header'?header:null,querySelectorAll:()=>cards};
  const context=vm.createContext({
    chrome:{runtime:{id:'fixture',onMessage:{addListener:fn=>handle=fn}}},
    NodeFilter:{SHOW_TEXT:4},
    document:{body:{},addEventListener(){},createTreeWalker:()=>({nextNode:()=>null}),
      querySelector:selector=>selector==='#main'?main:null,querySelectorAll:()=>[row]}
  });
  vm.runInContext(fs.readFileSync(path.join(folder,'active-chat.js'),'utf8'),context);
  const read=type=>{let value;handle({type},{id:'fixture'},result=>{value=result});return value;};
  assert.equal(read('okada-verify-chat').privateId,first.jid);
  assert.equal(read('okada-conversation-messages').messages[0].body,'Histórico fictício A');

  selected=second;
  cards=[oldCard,newCard];
  const switching=read('okada-verify-chat');
  const duringSwitch=read('okada-conversation-messages').messages;
  assert.deepEqual([switching.reason,switching.phone,Array.from(duringSwitch,card=>card.body)],
    ['changing',undefined,[]]);
  assert.equal(switching.activity,undefined);

  cards=[newCard];
  assert.equal(read('okada-verify-chat').phone,'5500000000002');
  const settled=read('okada-conversation-messages').messages;
  assert.equal(settled.length,1);
  assert.equal(settled[0].body,'Histórico fictício B');
});
