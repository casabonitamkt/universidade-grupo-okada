'use strict';

// Copiloto — Fase 1: os temas de qualificação e os argumentos oficiais vivem
// nas tabelas crm_copilot_topics / crm_copilot_arguments (gerenciáveis pelo
// Master, com vigência). A lista abaixo é só o FALLBACK, usada quando a
// tabela não carrega; ela espelha o seed inicial das tabelas.
const CRM_CHECKLIST = [
  {key:'apresentacao', name:'Apresentação do consultor', patterns:['\\b(?:meu nome e|eu sou|aqui e o|aqui e a)\\b']},
  {key:'projeto_ou_renovacao', name:'Projeto novo ou renovação', patterns:['\\b(?:projeto novo|novo projeto|reforma|renovacao|renovar)\\b']},
  {key:'projeto_ou_foto', name:'Projeto ou foto do espaço', patterns:['\\b(?:enviar|mandar|compartilhar)\\s+(?:(?:uma|a|o|seu)\\s+)?(?:foto|projeto|planta)\\b']},
  {key:'uso', name:'Uso do espaço ou da peça', patterns:['\\b(?:como (?:vai|pretende) usar|uso do espaco|uso no dia a dia|como sera o uso)\\b']},
  {key:'ambiente', name:'Ambiente', patterns:['\\b(?:ambiente|sala|quarto|varanda)\\b']},
  {key:'medidas', name:'Medidas', patterns:['\\b(?:medidas?|largura|altura|profundidade|metragem)\\b']},
  {key:'estilo_acabamento', name:'Estilo e acabamento', patterns:['\\b(?:estilo|tecidos?|acabamentos?|materiais|cor|cores)\\b']},
  {key:'investimento', name:'Investimento', patterns:['\\b(?:investimento|orcamento|faixa de valor)\\b']},
  {key:'prazo', name:'Prazo', patterns:['\\b(?:prazo|data de entrega|quando precisa)\\b']},
  {key:'proximo_passo', name:'Próximo passo', patterns:['\\b(?:proximo passo|posso retornar|vamos agendar|combinamos)\\b']},
];

function crmCopilotNormalize(value) {
  return String(value || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function crmCopilotTodaySP() {
  return new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Sao_Paulo'}).format(new Date());
}

// Item vigente = ativo e dentro da vigência (datas no fuso de São Paulo).
function crmCopilotEffectiveItems(items) {
  if (!Array.isArray(items)) return [];
  const today = crmCopilotTodaySP();
  return items
    .filter(item => item && item.active !== false
      && (!item.starts_on || String(item.starts_on) <= today)
      && (!item.ends_on || String(item.ends_on) >= today))
    .slice()
    .sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
}

function crmCopilotCompilePatterns(patterns) {
  const compiled = [];
  for (const pattern of patterns || []) {
    try { compiled.push(new RegExp(pattern)); } catch { /* padrão inválido é ignorado */ }
  }
  return compiled;
}

// Cobertura dos itens (temas/argumentos) nas mensagens de SAÍDA do consultor.
// messages: linhas com {direction, kind, body|content}.
function crmChecklistCoverage(messages, items) {
  const outgoing = (messages || [])
    .filter(message => message.direction === 'saida' && message.kind === 'text'
      && typeof (message.body || message.content) === 'string')
    .map(message => ({
      body: String(message.body || message.content).trim(),
      normalized: crmCopilotNormalize(message.body || message.content),
    }));
  return (items || []).map(item => {
    const patterns = crmCopilotCompilePatterns(item.patterns);
    const hit = outgoing.find(message => patterns.some(pattern => pattern.test(message.normalized)));
    return {key: item.key || '', name: item.name || item.title || '', evidence: hit ? hit.body : undefined};
  });
}

function renderCrmChecklist(container, messages, summary, stage, config) {
  const topics = config && Array.isArray(config.topics) && config.topics.length ? config.topics : CRM_CHECKLIST;
  const argumentItems = (config && Array.isArray(config.arguments) ? config.arguments : [])
    .filter(argument => Array.isArray(argument.patterns) && argument.patterns.length);
  const items = [
    ...topics.map(topic => ({key: topic.key, name: topic.name, patterns: topic.patterns})),
    ...argumentItems.map(argument => ({key: argument.key, name: argument.title, patterns: argument.patterns})),
  ];
  const evidenceByTopic = crmChecklistCoverage(messages, items);
  const rows = evidenceByTopic.map(({name, evidence}) => {
    const item = document.createElement('li');
    const status = document.createElement('strong');
    status.textContent = name + (evidence ? ' · mencionado' : ' · sem menção no histórico exibido');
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
  const next = evidenceByTopic.find(item => item.key === 'proximo_passo')
    || evidenceByTopic[topics.length - 1];
  const missing = evidenceByTopic.find(item => !item.evidence);
  const closed = stage === 'ganho' || stage === 'perdido';
  const result = {ganho: 'Venda registrada como concluída.', perdido: 'Venda registrada como perdida.'}[stage]
    || 'Atendimento em aberto.';
  const coaching = !(messages || []).some(message => message.direction === 'saida' && message.kind === 'text')
    ? 'Ainda não há mensagens de texto do consultor no histórico exibido.'
    : !closed && next && !next.evidence
      ? 'Para revisar: confirme se ficou combinado um próximo passo e uma data de retorno.'
      : missing
        ? 'Para revisar: verifique se faz sentido abordar ' + missing.name.toLocaleLowerCase('pt-BR') + '.'
        : 'Confira nos trechos se as informações registradas ficaram claras para o cliente.';
  summary.textContent = result + ' ' + covered + ' de ' + evidenceByTopic.length + ' temas mencionados. ' + coaching;
}

// Detecção ESTRUTURADA de sinais da conversa (Fase 1: só alimenta a dica ao
// vivo e o briefing; nenhuma ação automática é executada — a automação
// supervisionada é a Fase 2, com liberação expressa do Bruno).
// Retorna itens {kind:'retorno', source, messageId, excerpt} e
// {kind:'etapa', signal, messageId, excerpt}.
function crmCopilotDetectSignals(messages) {
  const rows = (messages || [])
    .filter(message => message && (message.kind === 'text' || !message.kind)
      && typeof (message.body || message.content) === 'string' && (message.body || message.content).trim())
    .map(message => ({
      id: message.id || null,
      direction: message.direction,
      text: String(message.body || message.content),
      norm: crmCopilotNormalize(message.body || message.content),
    }));
  const signals = [];
  const datePattern = /\b(?:0?[1-9]|[12]\d|3[01])[/.-](?:0?[1-9]|1[0-2])(?:[/.-]\d{2,4})?\b|\b(?:amanha|segunda-feira|terca-feira|quarta-feira|quinta-feira|sexta-feira|sabado|domingo)\b/;
  const weekdayPattern = /\b(?:segunda|terca|quarta|quinta|sexta)\b(?=\s*(?:[.!?,;](?:\s|$)|$)|\s+(?:a tarde|a noite|de manha|as \d))/;
  const hasReturnDate = body => datePattern.test(body) || weekdayPattern.test(body);
  const actionPattern = /\b(?:retorno|retornar|volto a falar|te ligo|ligar|te envio|envio a proposta|enviar o orcamento|agendar|revisar a proposta)\b/;
  const reversed = rows.slice().reverse();
  const requested = reversed.find(row => row.direction === 'entrada' && hasReturnDate(row.norm)
    && /\b(?:pode me ligar|pode me retornar|pode me chamar|pode me mandar (?:o orcamento|a proposta)|pode me enviar (?:o orcamento|a proposta))\b/.test(row.norm));
  const proposed = reversed.find(row => row.direction === 'saida' && hasReturnDate(row.norm) && actionPattern.test(row.norm));
  if (requested) signals.push({kind: 'retorno', source: 'cliente', messageId: requested.id, excerpt: requested.text.trim().slice(0, 280)});
  else if (proposed) signals.push({kind: 'retorno', source: 'consultor', messageId: proposed.id, excerpt: proposed.text.trim().slice(0, 280)});
  const stagePatterns = [
    ['proposta_enviada', /\b(?:segue (?:a|o) (?:proposta|orcamento)|enviei (?:a|o) (?:proposta|orcamento)|proposta (?:anexa|enviada)|orcamento (?:anexo|enviado))\b/, 'saida'],
    ['aguardando_conjuge', /\b(?:falar com (?:meu|minha) (?:marido|esposa|mulher|esposo)|(?:marido|esposa) (?:precisa|quer|vai) (?:ver|olhar|aprovar))\b/, 'entrada'],
    ['fechamento', /\b(?:vamos fechar|pode fechar|quero fechar|pode reservar)\b/, 'entrada'],
  ];
  for (const [signal, pattern, direction] of stagePatterns) {
    const hit = reversed.find(row => row.direction === direction && pattern.test(row.norm));
    if (hit) signals.push({kind: 'etapa', signal, messageId: hit.id, excerpt: hit.text.trim().slice(0, 280)});
  }
  return signals;
}

function renderCrmReturnStatus(target, lead, now = new Date()) {
  const date = lead?.next_contact_on;
  target.hidden = !lead || ['ganho', 'perdido'].includes(lead.stage);
  let status = '';
  if (!target.hidden) {
    if (date) {
      const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'America/Sao_Paulo'}).format(now);
      const label = date < today ? 'Retorno atrasado' : date === today ? 'Retorno hoje' : 'Retorno agendado';
      status = label + ' · ' + date.split('-').reverse().join('/') + ' · ' + (lead.next_contact_action || '');
    } else {
      status = 'Sem data de retorno combinada.';
    }
  }
  if (target.textContent !== status) target.textContent = status;
}
