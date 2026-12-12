'use strict';

const CRM_RECENT_ACTIVITY_LIMIT = 50;

const CRM_SHARED_ITEM_LABELS = {
  image: ['📷 Imagem recebida', '📷 Imagem enviada'],
  audio: ['🎤 Áudio recebido', '🎤 Áudio enviado'],
  video: ['🎬 Vídeo recebido', '🎬 Vídeo enviado'],
  document: ['📄 Documento recebido', '📄 Documento enviado'],
  sticker: ['Figurinha recebida', 'Figurinha enviada'],
  location: ['📍 Localização recebida', '📍 Localização enviada'],
  contact: ['Cartão de contato recebido', 'Cartão de contato enviado'],
};

function crmSharedItemLabel(kind, direction) {
  const [incoming, outgoing] = Object.hasOwn(CRM_SHARED_ITEM_LABELS, kind)
    ? CRM_SHARED_ITEM_LABELS[kind]
    : ['📎 Arquivo recebido', '📎 Arquivo enviado'];
  return direction === 'saida' ? outgoing : incoming;
}

const CRM_CHECKLIST = [
  ['Apresentação do consultor', /\b(?:meu nome e|eu sou|aqui e o|aqui e a)\b/],
  ['Projeto novo ou renovação', /\b(?:projeto novo|novo projeto|reforma|renovacao|renovar)\b/],
  ['Projeto ou foto do espaço', /\b(?:enviar|mandar|compartilhar)\s+(?:(?:uma|a|o|seu)\s+)?(?:foto|projeto|planta)\b/],
  ['Uso do espaço ou da peça', /\b(?:como (?:vai|pretende) usar|uso do espaco|uso no dia a dia|como sera o uso)\b/],
  ['Ambiente', /\b(?:ambiente|sala|quarto|varanda)\b/],
  ['Medidas', /\b(?:medidas?|largura|altura|profundidade|metragem)\b/],
  ['Estilo e acabamento', /\b(?:estilo|tecidos?|acabamentos?|materiais|cor|cores)\b/],
  ['Investimento', /\b(?:investimento|orcamento|faixa de valor)\b/],
  ['Prazo', /\b(?:prazo|data de entrega|quando precisa)\b/],
  ['Próximo passo', /\b(?:proximo passo|posso retornar|vamos agendar|combinamos)\b/],
];

function renderCrmChecklist(container, messages, summary, stage) {
  const outgoing = messages
    .filter(message => message.direction === 'saida' && message.kind === 'text' && typeof message.body === 'string')
    .map(message => ({
      body: message.body.trim(),
      normalized: message.body.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase(),
    }));
  const evidenceByTopic = CRM_CHECKLIST.map(([topic, pattern]) => ({
    topic,
    evidence: outgoing.find(message => pattern.test(message.normalized))?.body,
  }));
  const rows = evidenceByTopic.map(({topic, evidence}) => {
    const item = document.createElement('li');
    const status = document.createElement('strong');
    status.textContent = topic + (evidence ? ' · mencionado' : ' · sem menção no histórico exibido');
    item.append(status);
    if (evidence) {
      const quote = document.createElement('blockquote');
      quote.textContent = evidence.length > 240 ? evidence.slice(0, 240) + '…' : evidence;
      item.append(quote);
    }
    return item;
  });
  container.replaceChildren(...rows);

  if (!summary) return;
  const covered = evidenceByTopic.filter(item => item.evidence).length;
  const next = evidenceByTopic.at(-1);
  const missing = evidenceByTopic.find(item => !item.evidence);
  const closed = stage === 'ganho' || stage === 'perdido';
  const result = {ganho: 'Venda registrada como concluída.', perdido: 'Venda registrada como perdida.'}[stage]
    || 'Atendimento em aberto.';
  const coaching = !outgoing.length
    ? 'Ainda não há mensagens de texto do consultor no histórico exibido.'
    : !closed && !next.evidence
      ? 'Para revisar: confirme se ficou combinado um próximo passo e uma data de retorno.'
      : missing
        ? 'Para revisar: verifique se faz sentido abordar ' + missing.topic.toLocaleLowerCase('pt-BR') + '.'
        : 'Confira nos trechos se as informações registradas ficaram claras para o cliente.';
  summary.textContent = result + ' ' + covered + ' de ' + evidenceByTopic.length + ' temas mencionados. ' + coaching;
}

function renderCrmReturnStatus(target, lead, now = new Date()) {
  const date = lead?.next_contact_on;
  target.hidden = !lead || ['ganho','perdido'].includes(lead.stage);
  let status = '';
  if (!target.hidden) {
    if (date) {
      const today = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo'}).format(now);
      const label = date < today ? 'Retorno atrasado' : date === today ? 'Retorno hoje' : 'Retorno agendado';
      status = label + ' · ' + date.split('-').reverse().join('/') + ' · ' + (lead.next_contact_action || '');
    } else {
      status = 'Sem data de retorno combinada.';
    }
  }
  if (target.textContent !== status) target.textContent = status;
}

function crmReplyWaitAt(lead) {
  return Date.parse(lead.reply_pending_since ?? lead.last_message_at);
}

function crmNeedsMuseHandoff(lead) {
  return lead.source === 'muse' && lead.stage === 'novo' && !lead.last_message_at;
}

function crmHasPriorityReply(lead, now) {
  return lead.crm_last_message_direction === 'entrada' &&
    now - crmReplyWaitAt(lead) >= 15 * 60 * 1000;
}

function crmFormatWait(elapsedMs) {
  const minutes = Math.floor(elapsedMs / 60000);
  if (!Number.isFinite(minutes) || minutes < 0) return '';
  if (minutes === 0) return 'menos de 1 min';
  if (minutes < 60) return minutes + ' min';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h';
  return Math.floor(minutes / 1440) + ' d';
}

function crmReplyWaitLabel(lead, now) {
  const age = crmFormatWait(now - crmReplyWaitAt(lead));
  return age && (lead.reply_wait_partial ? 'pelo menos ' + age : age);
}

function crmPortfolioActivity(leads) {
  return leads.map(lead => {
    const {latest_activity: activity, ...contact} = lead;
    if (!Array.isArray(activity) || (!activity.length && contact.source !== 'zapi')) return contact;
    // A confirmação de leitura ainda compara o carimbo gravado no cadastro.
    contact.stored_last_message_at = contact.last_message_at;
    contact.last_zappy_at = activity[0]?.event_at ?? null;
    contact.last_message_at = contact.last_zappy_at;
    contact.crm_last_message_direction = activity[0]?.direction ?? null;
    if (contact.crm_last_message_direction === 'entrada') {
      const previousReply = activity.findIndex(message => message.direction !== 'entrada');
      const pending = previousReply === -1 ? activity.at(-1) : activity[previousReply - 1];
      contact.reply_pending_since = pending.event_at;
      contact.reply_wait_partial = previousReply === -1 && activity.length >= CRM_RECENT_ACTIVITY_LIMIT;
    }
    return contact;
  }).sort((a, b) => (Date.parse(b.last_message_at) || 0) - (Date.parse(a.last_message_at) || 0));
}

function crmZappyActivityStatus(leads, partial = false) {
  const latest = leads.reduce((max, lead) => Math.max(max, Date.parse(lead.last_zappy_at) || 0), 0);
  if (!latest) return partial
    ? 'Horário da última mensagem comercial da Zappy indisponível para a carteira parcial.'
    : 'Nenhuma mensagem comercial da Zappy registrada na carteira.';
  const date = new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short'
  }).format(latest);
  return 'Mensagem comercial mais recente da Zappy ' + (partial ? 'no recorte consultado' : 'na carteira') + ' · ' + date + '.';
}
