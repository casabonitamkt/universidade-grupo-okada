'use strict';
// Boas-vindas de primeiro contato no Direct do Instagram.
//
// Ideia (frente aprovada pelo Bruno em 15/12/2026): quando alguém fala com a
// loja pela PRIMEIRA vez no Direct, a primeira resposta da ponte ganha uma
// saudação de boas-vindas na frente — agradecer o contato e perguntar se a
// pessoa busca inspirações ou já está em fase de compra (quem está comprando
// entra no funil do pré-atendimento normalmente).
//
// ESTADO (16/12/2026): NASCE DESLIGADO por flag própria
// (BRIDGE_INSTAGRAM_WELCOME_ENABLED). Com a flag desligada, checkWelcome
// retorna false SEM tocar no banco e applyWelcome devolve a resposta
// intacta — o comportamento do adaptador de Direct não muda em nada.
// O texto abaixo foi DEFINIDO PELO BRUNO em 16/12/2026 (redação dele, com
// polimento leve da Muse: pontuação e "para um ambiente").
//
// Como funciona (integração mínima em lib/instagram-bridge.cjs):
// 1) ANTES de bridge.processEvent (que cria a conversa no banco), o
//    adaptador chama checkWelcome(bridgeEvent, env): se a flag está ligada
//    e NÃO existe conversa registrada para aquele contato, é primeiro
//    contato e a função retorna true.
// 2) DEPOIS que a ponte gera a resposta, o adaptador chama
//    applyWelcome(reply, true) para prefixar a saudação ao texto enviado.
//    (A resposta gravada no histórico continua sendo a da ponte; a saudação
//    é só um prefixo de envio da primeira mensagem.)

const integration = require('./muse-integration.cjs');

const CONV_TABLE = 'crm_bridge_conversations';

// TEXTO DE BOAS-VINDAS — definido pelo Bruno em 16/12/2026 (ver cabeçalho).
const WELCOME_MESSAGE = 'Olá! Que bom ter você por aqui 😁\nVocê está buscando alguma peça em específico ou apenas inspirações para um ambiente?\nSerá um prazer te atender 😍';

function welcomeEnabled(env = process.env) {
  return env.BRIDGE_INSTAGRAM_WELCOME_ENABLED === 'true';
}

// Checagem padrão de primeiro contato: existe conversa registrada para
// este canal + conversa externa? Qualquer erro devolve false (a conversa
// segue sem boas-vindas — nunca bloqueia a resposta).
async function defaultCheckFirstContact(bridgeEvent) {
  try {
    const rows = await integration.rest(integration.cfg(), integration.query(CONV_TABLE, {
      select: 'id',
      channel: 'eq.' + bridgeEvent.channel,
      external_conversation_id: 'eq.' + bridgeEvent.external_conversation_id,
      limit: '1',
    }));
    return !(rows && rows.length);
  } catch {
    return false;
  }
}

// Retorna true somente se: flag ligada E é o primeiro contato.
// deps.checkFirstContact pode ser injetado em testes.
async function checkWelcome(bridgeEvent, env = process.env, deps = {}) {
  if (!welcomeEnabled(env)) return false;
  if (!bridgeEvent?.external_conversation_id) return false;
  const check = deps.checkFirstContact || defaultCheckFirstContact;
  try {
    return Boolean(await check(bridgeEvent));
  } catch {
    return false;
  }
}

// Prefixa a saudação quando checkWelcome aprovou; senão, devolve intacto.
function applyWelcome(reply, shouldWelcome) {
  if (!shouldWelcome || typeof reply !== 'string' || !reply) return reply;
  return WELCOME_MESSAGE + '\n\n' + reply;
}

module.exports = { WELCOME_MESSAGE, welcomeEnabled, checkWelcome, applyWelcome, defaultCheckFirstContact };
