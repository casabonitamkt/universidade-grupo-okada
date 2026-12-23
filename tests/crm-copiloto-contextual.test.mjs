import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const html=readFileSync(new URL('../crm-piloto.html',import.meta.url),'utf8');
const js=[...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n');
const pageSizeDeclaration=js.match(/const MESSAGE_PAGE_SIZE=\d+;/)?.[0];
assert.ok(pageSizeDeclaration);
const source=pageSizeDeclaration+js.slice(js.indexOf('function redactCrmContext'),js.indexOf('function updateSuggestion'));

test('JavaScript inline do CRM compila',()=>{
  assert.doesNotThrow(()=>new Function(js));
});
test('Copiloto só chama IA após clique e não envia WhatsApp automaticamente',()=>{
  assert.match(html,/id="ai-generate"/);
  assert.match(js,/el\('ai-generate'\)\.addEventListener\('click'/);
  assert.match(js,/sb\.functions\.invoke\('crm-copiloto'/);
  assert.match(html,/A IA não envia mensagens/);
  assert.doesNotMatch(source,/fetch\(|sendWhatsApp\(/);
});
test('Contexto contém etapa e histórico sem telefone, CPF, e-mail ou links',()=>{
  const {buildCopilotBriefing}=new Function('STAGE_LABELS','renderedMessages',source+';return {buildCopilotBriefing}')(
    {proposta:'Proposta enviada'},
    [{direction:'entrada',content:'Quero sofá Sierra; meu contato é 41999998888, ana@example.com, CPF 123.456.789-09. Veja https://example.com/teste'},
     {direction:'saida',content:'Pode mandar uma foto?'},
     {direction:'entrada',content:'📷 Imagem recebida'}]
  );
  const briefing=buildCopilotBriefing({stage:'proposta',notes:'Aguardando decisão sobre sofá'});
  assert.match(briefing,/Proposta enviada/);
  assert.match(briefing,/12 anos de mercado/);
  assert.match(briefing,/70 anos de atuação/);
  assert.match(briefing,/showroom de 2\.000 m²/);
  assert.match(briefing,/projeto novo ou renovação/);
  assert.match(briefing,/faixa de investimento/);
  assert.match(briefing,/sofá Sierra/);
  assert.match(briefing,/Imagem recebida/);
  assert.doesNotMatch(briefing,/41999998888|ana@example.com|123\.456\.789-09|https:\/\//);
  assert.ok(briefing.length<=4400);
});
test('Mensagem sugerida é separada do diagnóstico antes de copiar',()=>{
  assert.match(js,/analysis\.match\(\/Mensagem para WhatsApp:/);
  assert.match(js,/el\('suggestion-text'\)\.textContent=message/);
  assert.match(js,/el\('suggestion-copy'\)\.disabled=false/);
});

function attachmentBriefing(messages){
  const build=new Function('STAGE_LABELS','renderedMessages',source+';return buildCopilotBriefing')(
    {novo:'Novo contato'},messages
  );
  return build({stage:'novo'});
}

test('Copiloto distingue o documento recebido de um projeto confirmado',()=>{
  const briefing=attachmentBriefing([
    {direction:'entrada',mediaKind:'document',content:'Documento recebido · comprovante-ficticio.pdf'},
    {direction:'entrada',content:'A sala tem 3,20 metros de largura.'}
  ]);
  assert.match(briefing,/O histórico registra documento do cliente/);
  assert.match(briefing,/Identifique a finalidade do anexo/);
  assert.match(briefing,/Medidas informadas/);
  assert.doesNotMatch(briefing,/foto\/projeto RECEBIDO/);
});

test('Copiloto reconhece a imagem recebida sem atribuir conteúdo a ela',()=>{
  const briefing=attachmentBriefing([{direction:'entrada',mediaKind:'image',content:'Imagem recebida'}]);
  assert.match(briefing,/O histórico registra imagem do cliente/);
  assert.match(briefing,/Evite pedir o mesmo material quando estiver identificado/);
  assert.doesNotMatch(briefing,/foto\/projeto RECEBIDO/);
});

test('uma foto só mencionada ou um documento enviado pelo consultor não contam como anexo do cliente',()=>{
  const briefing=attachmentBriefing([
    {direction:'entrada',content:'Tenho uma foto do espaço e posso enviar.'},
    {direction:'saida',mediaKind:'document',content:'Documento enviado · proposta-ficticia.pdf'}
  ]);
  assert.match(briefing,/O histórico consultado não registra imagem ou documento do cliente/);
});
