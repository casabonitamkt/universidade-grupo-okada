'use strict';
// Roteamento da frente de visitantes de Porto Rico — regra do Bruno
// (26/12/2026): as respostas dos clientes DESTA frente vão TODAS para a
// Aline, porque foi ela quem fez a prospecção presencial no Obras Resort.
// É uma exceção expressa ao rodízio Aline → Juliana → Grasiele, válida
// somente para os telefones da fila da frente (os 10 PF enviados no
// recesso, campanha porto-rico-recesso-2026 — fila em
// workspace/proactivity/porto-rico-visitantes-kit/fila-envio-porto-rico.csv).
// Qualquer outro número segue o rodízio normal do CRM.
//
// O casamento é pelo sufixo de 8 dígitos do telefone (mesmo critério do
// cruzamento que atribuiu a conversa da Beth a esta frente): ignora DDI,
// DDD e formatação. A decisão é tomada sobre o telefone que vai no card
// (no WhatsApp, o número do canal; no Direct, o WhatsApp coletado).
//
// A fixação acontece UMA única vez, na montagem do payload do handoff
// (buildLeadPayload): conversa já encaminhada nunca é remontada, então
// card já criado não muda de dona por esta regra.
const PORTO_RICO_VISITOR_SUFFIXES = new Set([
  '99111639', // Angelita
  '99725100', // Charles Piccoli
  '91130830', // Edna
  '91183818', // Elizabeth Neto Maicon
  '99985630', // Flaviane
  '99265110', // Hugo
  '99815233', // Júnior
  '99355333', // Leandro Zonic
  '99248558', // Luiz Belinski
  '99021666', // Wilson
]);

function phoneSuffix8(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-8) : '';
}

function isPortoRicoVisitorPhone(phone) {
  const suffix = phoneSuffix8(phone);
  return suffix !== '' && PORTO_RICO_VISITOR_SUFFIXES.has(suffix);
}

// routing do payload 1.0: com `consultant`, o CRM fixa a consultora e NÃO
// aplica o rodízio; sem `consultant`, o rodízio segue intacto.
function routingForPhone(phone) {
  return isPortoRicoVisitorPhone(phone)
    ? { store_id: 'casa_bonita', consultant: 'aline' }
    : { store_id: 'casa_bonita' };
}

module.exports = { PORTO_RICO_VISITOR_SUFFIXES, phoneSuffix8, isPortoRicoVisitorPhone, routingForPhone };
