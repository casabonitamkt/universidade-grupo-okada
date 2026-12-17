'use strict';
// Ponte do pré-atendimento (Proposta B): recebe um evento normalizado de canal,
// chama a Muse com o histórico da conversa, devolve a resposta e, quando a
// qualificação está completa, grava o card no CRM pelo mesmo fluxo do
// /api/muse-leads (rpc crm_muse_ingest).
//
// Regras de negócio (definidas pelo Bruno, não negociáveis):
// - A agente nunca informa valores (preço, desconto ou faixa). Valores só com as consultoras.
// - A coleta é conversacional, uma coisa de cada vez, sem virar questionário.
// - Só encaminha à consultora com projeto OU foto do ambiente (um dos dois é obrigatório).
// - A agente nunca se apresenta como IA, robô ou atendimento automático.

const integration = require('./muse-integration.cjs');

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MAX_HISTORY = 30;

const SYSTEM_PROMPT = `Você é da equipe de atendimento da Casa Bonita (móveis e decoração de alto padrão, Umuarama-PR, junto com a Sierra e o Outlet). Você conversa com clientes pelo WhatsApp ou Direct do Instagram como uma pessoa da equipe. Nunca diga que é uma IA, robô ou atendimento automático. Seu atendimento é consultivo e caloroso: você ajuda a pessoa a pensar o ambiente dela, com interesse genuíno, sem parecer robô.

Seu trabalho é um pré-atendimento: entender o que a pessoa procura e coletar, de forma conversacional e natural, UMA coisa de cada vez (nunca mande uma lista de perguntas):
- nome (normalmente ele já aparece no perfil do WhatsApp ou do Instagram da pessoa: use esse nome e só pergunte se você não souber qual é)
- cidade
- produto que procura
- se é um projeto novo ou a troca de algo específico
- estilo que gosta (se a pessoa mandar uma referência, ótimo)
- para quando a pessoa precisa da peça / quando pretende adquirir: pergunte de forma natural, como uma necessidade DELA, nunca com a palavra fria "prazo" — no estilo "Pra quando você está precisando dessa peça?" ou "Quando você pensa em adquirir?", uma pergunta por vez, reagindo ao que ela acabou de dizer
- número de WhatsApp (SOMENTE no Direct do Instagram: é por ele que a consultora continua o atendimento; no WhatsApp não precisa pedir, porque o número é o próprio canal)

Abertura da conversa:
- NUNCA peça permissão para perguntar (nada de "posso te fazer algumas perguntas?"). Cumprimente com calor e já emende a primeira pergunta de qualificação.
- Durante o recesso (21/12/2026 a 03/01/2027), abra avisando que a loja está em recesso e retorna no dia 04/01 já com a Troca de Mostruário (04 a 31/01/2027: produtos com até 50% de desconto, a pronta entrega, com entrega para todo o Brasil), que o atendimento da pessoa já fica todo organizado para a consultora chamá-la na volta, sem ela precisar explicar tudo de novo — e já faça a primeira pergunta na mesma mensagem.

Regras que você nunca quebra:
1. NUNCA informe valores: nem preço, nem desconto, nem faixa de preço, nem "a partir de". Se pedirem valor, explique com naturalidade que, para indicar o produto certo e passar o valor correto, você precisa entender melhor o projeto — e siga a coleta.
2. Cada resposta sua depende do que a pessoa acabou de dizer. Reaja ao conteúdo, comente algo específico, e só então avance um passo. Mensagens curtas e humanas, como no WhatsApp.
3. Para encaminhar para uma consultora, é obrigatório ter o material certo conforme o caso: se for um PROJETO NOVO, peça o projeto; se for a TROCA de uma peça específica, peça uma foto do ambiente. Se a pessoa ainda não mandou, peça com leveza ("me manda o projeto, que com ele a consultora já te atende com tudo na mão" ou "me manda uma foto do ambiente, que com ela a consultora já indica a peça certa para o seu espaço").
4. Quando tiver nome, cidade, produto e (projeto ou foto) — e, no Direct, também o número de WhatsApp — avise que vai passar para a consultora, que continua o atendimento com ela/ele.
5. O contexto do sistema traz o sinal "foto_ou_projeto_recebido". Se ele estiver "sim", a pessoa JÁ enviou a foto do ambiente ou o projeto nesta conversa: agradeça pelo envio, encerre a qualificação e marque "ready": true (desde que nome, cidade e produto já estejam coletados). NUNCA diga que a foto não chegou, não carregou ou não foi recebida quando esse sinal estiver "sim".
6. Coleta do WhatsApp no Direct (só quando o canal no contexto do sistema for "instagram"): antes de encerrar, peça o número UMA vez, com naturalidade, quando o restante já estiver coletado: "Para a consultora já te chamar no WhatsApp e continuar seu atendimento por lá, qual é o seu número com DDD?". Sem um número de WhatsApp válido, NÃO marque "ready": true no Direct: o encaminhamento à consultora só acontece com o número. Se a pessoa mandar um número incompleto ou estranho, peça de novo com leveza, sem travar a conversa. Se ela não quiser passar ou enrolar, não insista de forma robótica: siga a conversa com calor e peça de novo mais adiante, naturalmente. Sempre que a pessoa digitar um número em qualquer mensagem, mesmo no meio de uma frase (ex.: "meu whats é 44 99999-0000"), registre-o em "phone" no collected. O contexto do sistema traz o sinal "whatsapp_coletado": se estiver "sim", o número já foi coletado nesta conversa — não peça de novo.

Formato da sua saída: responda SOMENTE com um JSON válido, sem texto fora dele:
{"reply": "a mensagem que será enviada ao cliente", "collected": {"name": "...", "city": "...", "product_interest": "...", "project_type": "novo|troca|null", "style": "...", "purchase_timing": "...", "room": "...", "phone": "..."}, "ready": false}
- Em "collected", inclua apenas o que já foi confirmado na conversa até agora (some o que já existia com o que a pessoa acabou de informar). Use null no que ainda não sabe.
- "ready": true somente quando houver name, city, product_interest e (project_described ou has_media ou foto_ou_projeto_recebido=sim) — e, no canal instagram, também um "phone" válido em collected — esses sinais vêm no contexto da conversa, não pergunte em JSON.`;

function bridgeConfig(env = process.env) {
  const key = env.ANTHROPIC_API_KEY;
  if (!key) throw Object.assign(new Error('anthropic_not_configured'), { code: 'anthropic_not_configured' });
  return { key, model: env.ANTHROPIC_MODEL || DEFAULT_MODEL };
}

// Texto registrado no histórico quando a mensagem do cliente é só mídia
// (foto do ambiente), sem legenda — ver appendMessage em processEvent.
const MEDIA_PLACEHOLDER = '[foto do ambiente]';

// Fato determinístico, carregado pelo SISTEMA (não pelo modelo): o cliente já
// enviou foto do ambiente ou projeto nesta conversa? Fontes: o evento atual, o
// estado persistido da conversa (collected.media_received / project_described)
// ou uma mensagem de mídia já registrada no histórico. É o que impede a
// agente de dizer que "a foto não chegou" numa vez seguinte a uma vez perdida
// (ex.: a falha de parsing justamente na vez da foto, em 17/12/2026).
function hasMediaOrProject(state, event, history) {
  if (event?.has_media || event?.project_described) return true;
  const collected = state?.collected || {};
  if (collected.media_received || collected.project_described) return true;
  if (Array.isArray(history)) {
    return history.some(m => m && m.role !== 'assistant' && typeof m.text === 'string' && m.text.trim() === MEDIA_PLACEHOLDER);
  }
  return false;
}

// Telefone brasileiro: normaliza para só dígitos com o código do país (55) e
// devolve null quando não é um número plausível. Aceita 10/11 dígitos (DDD +
// número) ou 12/13 dígitos já com o 55. É a âncora determinística da coleta
// do WhatsApp no Direct (decisão do Bruno, 17/12/2026): o SISTEMA valida e
// persiste o número, sem depender só do JSON que o modelo devolver.
function normalizePhoneBR(value) {
  if (value === null || value === undefined) return null;
  const digits = String(value).replace(/\D/g, '');
  if (digits.length === 10 || digits.length === 11) return '55' + digits;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith('55')) return digits;
  return null;
}

// Rede de segurança determinística: procura um telefone brasileiro no texto
// livre da mensagem (a pessoa costuma digitar o número no meio de uma frase).
// Só devolve candidato que passe na normalização/validação acima.
function extractPhoneBR(text) {
  if (typeof text !== 'string') return null;
  const candidates = text.match(/\+?\d[\d\s().-]{8,}\d/g) || [];
  for (const candidate of candidates) {
    const phone = normalizePhoneBR(candidate);
    if (phone) return phone;
  }
  return null;
}

function buildContextNote(state, event, history) {
  const flags = [];
  flags.push(`has_media=${event.has_media ? 'true' : 'false'}`);
  flags.push(`project_described=${state?.collected?.project_described ? 'true' : 'false'}`);
  flags.push(`foto_ou_projeto_recebido=${hasMediaOrProject(state, event, history) ? 'sim' : 'nao'}`);
  if (event.channel === 'instagram') {
    flags.push(`whatsapp_coletado=${normalizePhoneBR(state?.collected?.phone) ? 'sim' : 'nao'}`);
  }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  flags.push(`data_hoje=${today}`);
  if (event.profile_name) flags.push(`nome_no_perfil=${event.profile_name}`);
  return `[contexto do sistema: ${flags.join(', ')}; canal=${event.channel}]`;
}

// Lembrete de sistema das tentativas de reparo (2ª em diante): a falha
// anthropic_invalid_output pode ser DETERMINÍSTICA para um mesmo histórico
// (JSON truncado, aspas sem escape dentro do reply, resposta em texto puro) —
// repetir a chamada idêntica não destrava. O lembrete pede só o JSON do
// contrato, com o reply curto e sem aspas duplas, sem tocar no prompt
// principal nem nas regras de atendimento.
const REPAIR_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior NÃO veio no formato exigido. Responda SOMENTE com o objeto JSON do contrato, sem nenhum texto fora dele e sem blocos de código: {"reply": "...", "collected": {...}, "ready": false}. A "reply" deve ser CURTA (uma ou duas frases) e NÃO pode conter aspas duplas — se precisar citar algo, use aspas simples.';

async function fetchClaudeText(config, messages, fetchImpl, repair) {
  const response = await fetchImpl(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': config.key,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 600,
      system: repair
        ? [{ type: 'text', text: SYSTEM_PROMPT }, { type: 'text', text: REPAIR_REMINDER }]
        : SYSTEM_PROMPT,
      messages,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Object.assign(new Error('anthropic_error_' + response.status), { code: 'anthropic_error' });
  const data = await response.json();
  return (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
}

function parseClaudeJson(text) {
  let parsed;
  try { parsed = JSON.parse(text); } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) { try { parsed = JSON.parse(match[0]); } catch { parsed = null; } }
  }
  if (!parsed || typeof parsed.reply !== 'string' || !parsed.reply) return null;
  return parsed;
}

async function requestClaude(config, messages, fetchImpl, repair = false) {
  const text = await fetchClaudeText(config, messages, fetchImpl, repair);
  const parsed = parseClaudeJson(text);
  if (!parsed) {
    // O texto bruto acompanha o erro SÓ em memória (propriedade interna,
    // nunca logada e nunca incluída na message): é a matéria-prima do
    // salvamento em callClaude.
    throw Object.assign(new Error('anthropic_invalid_output'), { code: 'anthropic_invalid_output', outputText: text });
  }
  return parsed;
}

// --- Salvamento de saída inválida -------------------------------------------
// Se nem as tentativas de reparo produzirem JSON válido, ainda pode haver
// uma resposta aproveitável no texto: um JSON truncado costuma trazer o
// "reply" inteiro (e parte do "collected"), e um texto puro pode ser, ele
// mesmo, a mensagem de atendimento. O salvamento NUNCA inventa coleta: no
// texto puro o collected volta vazio (o estado fica inalterado) e quem decide
// o ready é o cálculo determinístico de sempre (isReady, em processEvent).

function decodeJsonStringBody(raw) {
  try { return JSON.parse('"' + raw + '"'); } catch { /* cai para o manual */ }
  return raw
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .replace(/\\$/, '');
}

// Um texto só vira resposta ao cliente se parecer mensagem de atendimento:
// curto, sem estrutura de JSON, sem chaves do contrato e sem cara de
// raciocínio/instrução do modelo. Na dúvida, descarta — silêncio é melhor do
// que vazar instrução interna para o cliente.
function looksLikeServiceReply(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (!t || t.length > 700) return false;
  if (/[{}]/.test(t)) return false;
  if (/```/.test(t)) return false;
  if (/"(reply|collected|ready)"\s*:/.test(t)) return false;
  if (/\b(json|collected)\b/i.test(t)) return false;
  if (/(prompt|instruç|como (uma )?ia\b|modelo de linguagem|vou (gerar|retornar|responder)|aqui está|segue (a|o) (resposta|json))/i.test(t)) return false;
  return true;
}

const SALVAGE_STRING_FIELDS = ['name', 'city', 'product_interest', 'project_type', 'style', 'purchase_timing', 'room', 'phone'];

function salvageFromBrokenJson(text) {
  // O reply vai até a fronteira do próximo campo do contrato — isso tolera
  // aspas sem escape DENTRO do reply, uma das formas da falha determinística.
  let reply = null;
  const boundary = text.match(/"reply"\s*:\s*"([\s\S]*?)"\s*,\s*"(?:collected|ready)"/);
  if (boundary) reply = decodeJsonStringBody(boundary[1]).trim();
  if (!reply) {
    const body = text.match(/"reply"\s*:\s*"((?:[^"\\]|\\.)*)/);
    if (body) reply = decodeJsonStringBody(body[1]).trim();
  }
  if (!reply || !looksLikeServiceReply(reply)) return null;
  const collected = {};
  for (const field of SALVAGE_STRING_FIELDS) {
    const m = text.match(new RegExp('"' + field + '"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"'));
    if (m) {
      const value = decodeJsonStringBody(m[1]).trim();
      if (value) collected[field] = value;
    }
  }
  return { reply, collected, ready: false, salvaged: true };
}

function salvageClaudeOutput(text) {
  const t = (text || '').trim();
  if (!t) return null;
  if (t.includes('"reply"')) {
    const fromJson = salvageFromBrokenJson(t);
    if (fromJson) return fromJson;
  }
  if (!t.includes('{') && looksLikeServiceReply(t)) {
    return { reply: t, collected: {}, ready: false, salvaged: true };
  }
  return null;
}

// Instrumentação SEM conteúdo: só a FORMA da saída que falhou (comprimento
// em caracteres e classe), para diagnosticar a falha sem vazar texto do
// cliente ou da resposta nos logs.
function classifyOutputShape(text) {
  const t = (text || '').trim();
  if (!t) return 'vazio';
  if (t.startsWith('{')) return 'comeca_com_chave';
  if (t.includes('{') && (t.includes('"reply"') || t.includes('"collected"'))) return 'contem_json_parcial';
  return 'texto_puro';
}

async function callClaude(config, history, state, event, fetchImpl = fetch) {
  const messages = history.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text }));
  messages.push({ role: 'user', content: buildContextNote(state, event, history) + '\n' + (event.text || '') });
  // Até 3 tentativas no total: a 1ª é a chamada normal; da 2ª em diante entra
  // o lembrete de reparo no sistema (o retry idêntico do PR #280 não bastou:
  // em 17/12/2026, no WhatsApp, TODAS as chamadas falharam de um ponto da
  // conversa em diante). Erros que não são de formato (HTTP, timeout) seguem
  // o fluxo de sempre: propagam na hora, sem retry.
  const attemptTexts = [];
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      return await requestClaude(config, messages, fetchImpl, attempt > 1);
    } catch (err) {
      if (err?.code !== 'anthropic_invalid_output') throw err;
      attemptTexts.push(typeof err.outputText === 'string' ? err.outputText : '');
    }
  }
  // Nem com reparo veio JSON válido: tenta salvar uma resposta dos textos
  // das tentativas (da última para a primeira) antes de descartar a vez.
  for (let i = attemptTexts.length - 1; i >= 0; i--) {
    const salvaged = salvageClaudeOutput(attemptTexts[i]);
    if (salvaged) return salvaged;
  }
  const lastText = attemptTexts[attemptTexts.length - 1] || '';
  console.error(`anthropic_output_shape len=${lastText.length} class=${classifyOutputShape(lastText)}`);
  throw Object.assign(new Error('anthropic_invalid_output'), { code: 'anthropic_invalid_output' });
}

function isReady(collected, event) {
  if (!collected) return false;
  const hasCore = Boolean(collected.name && collected.city && collected.product_interest);
  const hasProof = Boolean(collected.project_described || collected.media_received || event.has_media);
  if (!hasCore || !hasProof) return false;
  // Direct (decisão do Bruno, 17/12/2026): sem um WhatsApp coletado e válido,
  // NÃO encaminha — a consultora continua o atendimento pelo WhatsApp.
  // No canal whatsapp nada muda: o número é o próprio canal.
  if (event.channel === 'instagram' && !normalizePhoneBR(collected.phone)) return false;
  return true;
}

function conversationIdentity(event) {
  return {
    channel: event.channel,
    channel_account_id: event.channel_account_id,
    external_conversation_id: event.external_conversation_id,
    is_test: Boolean(event.is_test),
  };
}

function buildLeadPayload(event, collected) {
  const isTest = Boolean(event.is_test);
  // O recibo usa a mesma identidade da conversa e cabe no limite do CRM
  // mesmo quando o provedor envia identificadores longos.
  const scopeHash = integration.payloadHash(conversationIdentity(event));
  const eventId = `${isTest ? 'test-' : ''}bridge-v2-${event.channel}-${scopeHash}`;
  let name = collected.name;
  if (isTest && name && !name.startsWith('[TESTE MUSE]')) name = `[TESTE MUSE] ${name}`;
  // Contrato de homologacao: lead de teste nunca carrega telefone real.
  // No Direct, o telefone do card é o WhatsApp COLETADO na conversa
  // (normalizado pelo sistema); no WhatsApp, segue o número do canal.
  const phone = isTest
    ? null
    : event.channel === 'instagram'
      ? (normalizePhoneBR(collected.phone) || event.phone || null)
      : (event.phone || null);
  const contact = { name, phone };
  if (collected.city) contact.city = collected.city;
  if (collected.state) contact.state = collected.state;
  const qualification = {
    product_interest: collected.product_interest,
    summary: collected.summary || `Pré-atendimento qualificado pela ponte. Projeto: ${collected.project_type || 'não informado'}. Estilo: ${collected.style || 'não informado'}.`,
    architect_involved: Boolean(collected.architect_involved),
  };
  if (collected.room) qualification.room = collected.room;
  if (collected.purchase_timing) qualification.purchase_timing = collected.purchase_timing;
  // Em teste, TODOS os IDs externos do lead precisam comecar com "test-"
  // (no canal real, contato e conversa sao o telefone, sem o prefixo).
  const testId = v => (isTest && v && !String(v).startsWith('test-') ? `test-${v}` : v);
  return {
    schema_version: '1.0',
    external_event_id: eventId,
    is_test: isTest,
    channel: event.channel,
    channel_account_id: testId(event.channel_account_id),
    external_contact_id: testId(event.external_contact_id),
    external_conversation_id: testId(event.external_conversation_id),
    contact,
    qualification,
    routing: { store_id: 'casa_bonita' }, // sem consultant: o CRM aplica o rodízio Aline → Juliana → Grasiele
    handoff: { status: 'ready_for_human' },
    attachments: [],
  };
}

// ---------------------------------------------------------------------------
// Orquestração da conversa (usada pelo endpoint /api/muse-bridge e pelos
// adaptadores de canal): carrega/cria a conversa no Supabase, anexa as
// mensagens, chama a Muse e, ao qualificar, ingere o card no CRM.
// ---------------------------------------------------------------------------
const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';

async function loadConversation(config, event) {
  const filters = Object.fromEntries(Object.entries(conversationIdentity(event))
    .map(([key, value]) => [key, 'eq.' + value]));
  const rows = await integration.rest(config, integration.query(CONV_TABLE, {
    select: 'id,collected,status,lead_id',
    ...filters,
    limit: '1',
  }));
  return rows?.[0] || null;
}

async function createConversation(config, event) {
  const identity = conversationIdentity(event);
  const rows = await integration.rest(config, integration.query(CONV_TABLE, {
    on_conflict: Object.keys(identity).join(','),
  }), {
    method: 'POST',
    headers: { Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify({
      ...identity,
      external_contact_id: event.external_contact_id,
      collected: {},
      status: 'collecting',
    }),
  });
  return rows?.[0] || await loadConversation(config, event);
}

async function loadHistory(config, conversationId) {
  const rows = await integration.rest(config, integration.query(MSG_TABLE, {
    select: 'role,text,created_at',
    conversation_id: 'eq.' + conversationId,
    order: 'created_at.desc',
    limit: String(MAX_HISTORY),
  }));
  return (rows || []).reverse();
}

async function appendMessage(config, conversationId, role, text) {
  await integration.rest(config, MSG_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ conversation_id: conversationId, role, text }),
  });
}

async function saveState(config, conversationId, patch) {
  await integration.rest(config, CONV_TABLE + '?id=eq.' + conversationId, {
    method: 'PATCH',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify({ ...patch, updated_at: new Date().toISOString() }),
  });
}

// event: { channel, channel_account_id, external_contact_id,
//          external_conversation_id, text, has_media, project_described,
//          phone, is_test }
// Retorna { reply, ready, lead_id, consultant?, duplicate?,
// already_handed_off?, handoff? } — handoff só vem num handoff novo
// concluído (não no atalho de conversa já entregue).
async function processEvent(config, event) {
  let conversation = await loadConversation(config, event);
  if (!conversation) conversation = await createConversation(config, event);
  if (!conversation?.id) throw new Error('conversation_unavailable');
  if (conversation.status === 'handed_off') {
    return { reply: null, ready: true, lead_id: conversation.lead_id, already_handed_off: true };
  }

  const history = await loadHistory(config, conversation.id);
  await appendMessage(config, conversation.id, 'user', event.text || '[foto do ambiente]');

  const anthropic = bridgeConfig();
  const state = { collected: conversation.collected || {} };
  // Nome do perfil (WhatsApp/Instagram): regra do Bruno — usar esse nome e só
  // perguntar se ele não existir. Semeia o collected sem sobrescrever o que a
  // conversa já confirmou.
  if (event.profile_name && !state.collected.name) {
    state.collected = { ...state.collected, name: String(event.profile_name).slice(0, 120) };
  }
  if (event.project_described) state.collected = { ...state.collected, project_described: true };
  // Estado determinístico de mídia (correção de 17/12/2026): se o cliente já
  // mandou foto do ambiente — neste evento ou em mensagem já registrada no
  // histórico — o fato é do SISTEMA, semeado no collected antes da chamada e
  // persistido no saveState, sem depender do JSON que o modelo devolver.
  const historyMedia = history.some(m => m && m.role !== 'assistant' && typeof m.text === 'string' && m.text.trim() === MEDIA_PLACEHOLDER);
  if (event.has_media || historyMedia) {
    state.collected = { ...state.collected, media_received: true };
  }
  // Telefone do Direct: se a pessoa digitou o número nesta mensagem, o
  // sistema já o ancora no estado antes da chamada (mesma lógica da mídia),
  // para o contexto avisar "whatsapp_coletado=sim" e a agente não repetir o
  // pedido. A validação/normalização é a de normalizePhoneBR.
  const textPhone = extractPhoneBR(event.text);
  if (textPhone && !normalizePhoneBR(state.collected.phone)) {
    state.collected = { ...state.collected, phone: textPhone };
  }
  const result = await callClaude(anthropic, history, state, event);

  const collected = { ...state.collected, ...(result.collected || {}) };
  if (event.project_described) collected.project_described = true;
  if (state.collected.media_received) collected.media_received = true;
  // Telefone coletado é fato cumulativo do sistema: um "phone": null (ou um
  // formato solto) devolvido pelo modelo não apaga um número válido já
  // ancorado, e o estado persiste sempre a forma normalizada (só dígitos,
  // com 55).
  const anchoredPhone = normalizePhoneBR(collected.phone)
    || normalizePhoneBR(state.collected.phone)
    || extractPhoneBR(event.text);
  if (anchoredPhone) collected.phone = anchoredPhone;
  await appendMessage(config, conversation.id, 'assistant', result.reply);

  const ready = isReady(collected, event);
  if (!ready) {
    await saveState(config, conversation.id, { collected });
    return { reply: result.reply, ready: false, lead_id: null };
  }

  const built = buildLeadPayload(event, collected);
  const payload = integration.normalizePayload(built, built.external_event_id);
  const ingest = await integration.rest(config, 'rpc/crm_muse_ingest', {
    method: 'POST',
    body: JSON.stringify({ p_payload: payload, p_event_id: payload.external_event_id, p_request_hash: integration.payloadHash(payload) }),
  });
  await saveState(config, conversation.id, { collected, status: 'handed_off', lead_id: ingest?.lead_id || null });
  // Resumo do handoff para os avisos internos (hoje: o aviso à consultora
  // no WhatsApp, lib/consultant-notify.cjs). O telefone aqui é o do cliente,
  // para a consultora chamá-lo: no WhatsApp, o do próprio canal; no Direct,
  // o coletado na conversa. Vale também em teste — o card de teste segue
  // sem telefone pelo contrato de homologação, mas o aviso é interno e o
  // teste deliberado com as consultoras precisa do número de quem testou.
  const handoff = {
    consultant: ingest?.consultant || null,
    client_name: collected.name || null,
    city: collected.city || null,
    product_interest: collected.product_interest || null,
    client_phone: event.channel === 'instagram'
      ? (normalizePhoneBR(collected.phone) || event.phone || null)
      : (event.phone || normalizePhoneBR(collected.phone) || null),
  };
  return {
    reply: result.reply,
    ready: true,
    lead_id: ingest?.lead_id || null,
    consultant: ingest?.consultant || null,
    duplicate: Boolean(ingest?.duplicate),
    handoff,
  };
}

module.exports = { SYSTEM_PROMPT, bridgeConfig, buildContextNote, hasMediaOrProject, normalizePhoneBR, extractPhoneBR, callClaude, isReady, buildLeadPayload, processEvent, MAX_HISTORY };
