'use strict';
// Módulo de COMENTÁRIOS do Instagram -> ponte do pré-atendimento.
//
// ESTADO (16/12/2026): NASCE DESLIGADO e em dry-run. Nada é enviado a ninguém
// nesta fase — o módulo só classifica o comentário e registra (log) o que
// faria. Os textos-modelo abaixo foram APRESENTADOS AO BRUNO e a ativação
// (Direct + comentários) foi APROVADA por ele em 16/12/2026 para 17/12/2026,
// com os comentários começando em dry-run/observação.
//
// SEGURANÇA:
// - Só roda com BRIDGE_INSTAGRAM_COMMENTS_ENABLED=true (o receptor também só
//   chama a função com a flag ligada).
// - Dry-run é o padrão: só deixa de ser dry-run com
//   BRIDGE_INSTAGRAM_COMMENTS_DRY_RUN=false explícito.
// - Só considera comentários nas contas piloto configuradas no receptor
//   (instagram-pilot.cjs) — mesmo recorte de segurança do Direct.
// - NUNCA responde valor/preço em comentário (regra do Bruno): pergunta de
//   preço recebe a resposta pública avisando que chamamos a pessoa no
//   Direct + a abertura privada (PRICE_DM_OPENING) que inicia o
//   pré-atendimento por lá (fluxo definido pelo Bruno em 16/12/2026).
// - Reclamação NUNCA recebe resposta pública automática: só é registrada
//   para tratativa humana.
// - Nunca lança exceção para o webhook: falha vira log de código, sem
//   conteúdo do comentário, sem IDs crus e sem credencial.

const { configuredPilotPairs } = require('./instagram-pilot.cjs');

const GRAPH_VERSION = 'v21.0';
const ACCOUNT_ID = /^\d{1,30}$/;
const WHATSAPP_OFICIAL = '44 9133-1133';

// ---------------------------------------------------------------------------
// TEXTOS-MODELO — apresentados ao Bruno; ativação aprovada em 16/12/2026.
// Nenhum texto informa valores.
// ---------------------------------------------------------------------------
const REPLY_TEMPLATES = {
  // Pergunta de preço/valor (fluxo definido pelo Bruno em 16/12/2026): NUNCA
  // responder com valor. A resposta pública apenas avisa que chamamos a
  // pessoa no Direct — e a abertura privada (PRICE_DM_OPENING) inicia o
  // pré-atendimento no Direct, que qualifica e encaminha às consultoras.
  preco: 'Oi! 😊 Chamei você no Direct — por lá a gente conversa sobre o que você procura e te passo todos os detalhes!',
  // Elogio: agradecer e convidar, sem vender por cima.
  elogio: 'Muito obrigado pelo carinho! ❤️ Ficamos muito felizes. Se quiser conhecer de perto, nosso showroom está de portas abertas — e no WhatsApp ' + WHATSAPP_OFICIAL + ' a gente te atende rapidinho.',
  // Pergunta de produto/disponibilidade: direcionar para o atendimento.
  produto: 'Oi! Que bom que gostou 😊 Para confirmar disponibilidade e te passar todos os detalhes, me chama no WhatsApp ' + WHATSAPP_OFICIAL + ' ou aqui no Direct.',
  // reclamacao: SEM template público de propósito (tratativa humana).
  // outro: sem resposta automática nesta fase (só registro).
};

// Abertura da conversa PRIVADA (Direct) enviada a quem perguntou preço no
// comentário — enviada como resposta privada ao comentário (recipient
// comment_id). A partir da resposta da pessoa, quem conduz é o
// pré-atendimento normal do Direct (ponte), até o card às consultoras.
// Texto: rascunho da Muse no tom da boas-vindas do Bruno (16/12/2026).
const PRICE_DM_OPENING = 'Olá! Que bom ter você por aqui 😁 Vi seu comentário e vim te atender por aqui. Você está buscando alguma peça em específico ou apenas inspirações para um ambiente? Será um prazer te atender 😍';

// Palavras-chave por categoria (comparadas sem acento e em minúsculas).
// A ordem de checagem é: reclamacao > preco > produto > elogio > outro.
const KEYWORDS = {
  reclamacao: [
    'reclamacao', 'reclamar', 'defeito', 'quebrado', 'quebrou', 'atraso', 'atrasou',
    'pessimo', 'horrivel', 'decepcao', 'nao recomendo', 'danificado', 'riscado',
    'propaganda enganosa', 'vergonha', 'absurdo', 'nunca mais', 'processo',
  ],
  preco: [
    'preco', 'valor', 'quanto custa', 'quanto e', 'quanto fica', 'custa quanto',
    'qual o preco', 'qual o valor', 'preco?', 'valor?',
  ],
  produto: [
    'disponivel', 'disponibilidade', 'estoque', 'tem esse', 'tem essa', 'medida',
    'tamanho', 'cores', 'entrega', 'frete', 'parcela', 'a vista', 'onde fica',
    'endereco', 'ainda tem', 'chega quando',
  ],
  elogio: [
    'lindo', 'linda', 'maravilhoso', 'maravilhosa', 'perfeito', 'perfeita',
    'amei', 'adoro', 'adorei', 'sonho', 'maravilha', 'belissimo', 'apaixonado',
    'apaixonada', 'show de bola', 'sensacional',
  ],
};

function normalize(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

// Classificação simples por palavras-chave. Retorna uma de:
// 'reclamacao' | 'preco' | 'produto' | 'elogio' | 'outro'
function classifyComment(text) {
  const normalized = normalize(text);
  if (!normalized.trim()) return 'outro';
  for (const category of ['reclamacao', 'preco', 'produto', 'elogio']) {
    if (KEYWORDS[category].some(word => normalized.includes(word))) return category;
  }
  return 'outro';
}

function commentsEnabled(env = process.env) {
  return env.BRIDGE_INSTAGRAM_COMMENTS_ENABLED === 'true';
}

function dryRun(env = process.env) {
  return env.BRIDGE_INSTAGRAM_COMMENTS_DRY_RUN !== 'false';
}

function pilotPairs(env = process.env) {
  return configuredPilotPairs(env)
    .filter(({ account }) => ACCOUNT_ID.test(account || ''));
}

// Extrai os itens de comentário do payload do webhook: eventos chegam em
// entry[].changes[] com field === 'comments' (diferente do Direct, que vem
// em entry[].messaging[]). Só contas piloto configuradas entram.
function extractCommentItems(event, env = process.env) {
  const pairs = pilotPairs(env);
  const entries = event && event.object === 'instagram' && Array.isArray(event.entry) ? event.entry : [];
  const items = [];
  for (const entry of entries) {
    const pair = pairs.find(p => p.account === entry?.id);
    if (!pair || !Array.isArray(entry.changes)) continue;
    for (const change of entry.changes) {
      if (change?.field !== 'comments') continue;
      const value = change.value || {};
      if (typeof value.id !== 'string' || typeof value.text !== 'string') continue;
      // Comentário da própria conta (resposta nossa) não entra.
      if (value.from?.id && value.from.id === pair.account) continue;
      items.push({
        accountId: pair.account,
        label: pair.label,
        commentId: value.id,
        authorId: typeof value.from?.id === 'string' ? value.from.id : null,
        text: value.text.slice(0, 1000),
      });
    }
  }
  return items;
}

// Envio real (só alcançável com a flag ligada E dry-run desligado
// explicitamente): responde publicamente ao comentário via Graph API.
// Mesmo padrão do graphSend de lib/instagram-bridge.cjs: tenta
// graph.instagram.com e, só em erro 190 (token de outro sabor), cai para
// graph.facebook.com.
async function graphCommentReply(env, commentId, text) {
  const hosts = ['graph.instagram.com', 'graph.facebook.com'];
  let last = null;
  for (const host of hosts) {
    const response = await fetch(
      'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(commentId) + '/replies',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text }),
        signal: AbortSignal.timeout(10000),
      }
    );
    const body = await response.json().catch(() => null);
    if (response.ok) return body || {};
    const fb = body && body.error ? body.error : {};
    last = { status: response.status, fbCode: fb.code, fbSubcode: fb.error_subcode, fbType: fb.type };
    if (last.fbCode !== 190) break;
  }
  const code = 'graph_' + last.status + '_' + (last.fbCode || 'x') + '_' + (last.fbSubcode || 'x') + '_' + (last.fbType || 'x');
  throw Object.assign(new Error(code), { code });
}

// Resposta PRIVADA ao comentário (abre a conversa no Direct da pessoa):
// POST /{accountId}/messages com recipient {comment_id}. Mesmo padrão de
// hosts do graphCommentReply. Só alcançável fora do dry-run.
async function graphPrivateReply(env, accountId, commentId, text) {
  const hosts = ['graph.instagram.com', 'graph.facebook.com'];
  let last = null;
  for (const host of hosts) {
    const response = await fetch(
      'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(accountId) + '/messages',
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
        signal: AbortSignal.timeout(10000),
      }
    );
    const body = await response.json().catch(() => null);
    if (response.ok) return body || {};
    const fb = body && body.error ? body.error : {};
    last = { status: response.status, fbCode: fb.code, fbSubcode: fb.error_subcode, fbType: fb.type };
    if (last.fbCode !== 190) break;
  }
  const code = 'graph_' + last.status + '_' + (last.fbCode || 'x') + '_' + (last.fbSubcode || 'x') + '_' + (last.fbType || 'x');
  throw Object.assign(new Error(code), { code });
}

// OCULTAR/DESOCULTAR um comentário (moderação): POST /{commentId} com
// {hidden: true|false}. Mesmo padrão de hosts do graphCommentReply.
// A API do Instagram NÃO oferece edição de comentário: o ciclo completo de
// moderação que a API suporta é responder (acima), ocultar e excluir — é o
// ciclo demonstrado no screencast do reenvio do App Review (01/01/2027).
async function graphCommentHide(env, commentId, hidden) {
  const hosts = ['graph.instagram.com', 'graph.facebook.com'];
  let last = null;
  for (const host of hosts) {
    const response = await fetch(
      'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(commentId),
      {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ hidden: hidden !== false }),
        signal: AbortSignal.timeout(10000),
      }
    );
    const body = await response.json().catch(() => null);
    if (response.ok) return body || {};
    const fb = body && body.error ? body.error : {};
    last = { status: response.status, fbCode: fb.code, fbSubcode: fb.error_subcode, fbType: fb.type };
    if (last.fbCode !== 190) break;
  }
  const code = 'graph_' + last.status + '_' + (last.fbCode || 'x') + '_' + (last.fbSubcode || 'x') + '_' + (last.fbType || 'x');
  throw Object.assign(new Error(code), { code });
}

// EXCLUIR um comentário: DELETE /{commentId}. Mesmo padrão de hosts.
async function graphCommentDelete(env, commentId) {
  const hosts = ['graph.instagram.com', 'graph.facebook.com'];
  let last = null;
  for (const host of hosts) {
    const response = await fetch(
      'https://' + host + '/' + GRAPH_VERSION + '/' + encodeURIComponent(commentId),
      {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + env.INSTAGRAM_ACCESS_TOKEN },
        signal: AbortSignal.timeout(10000),
      }
    );
    const body = await response.json().catch(() => null);
    if (response.ok) return body || {};
    const fb = body && body.error ? body.error : {};
    last = { status: response.status, fbCode: fb.code, fbSubcode: fb.error_subcode, fbType: fb.type };
    if (last.fbCode !== 190) break;
  }
  const code = 'graph_' + last.status + '_' + (last.fbCode || 'x') + '_' + (last.fbSubcode || 'x') + '_' + (last.fbType || 'x');
  throw Object.assign(new Error(code), { code });
}

// event: payload bruto do webhook do Instagram (já validado pelo receptor).
// Retorna um código curto de resultado; nunca lança.
// deps.sendReply(texto) pode ser injetado em testes para substituir o envio.
async function maybeHandleComment(event, env = process.env, deps = {}) {
  try {
    if (!commentsEnabled(env)) return 'disabled';
    const items = extractCommentItems(event, env);
    if (!items.length) return 'no_comment_items';

    let last = 'no_comment_items';
    for (const item of items) {
      const category = classifyComment(item.text);

      if (category === 'reclamacao') {
        // Sem resposta pública: só registro para tratativa humana.
        console.info('instagram_comment_complaint', item.label, category);
        last = 'complaint_logged';
        continue;
      }

      const reply = REPLY_TEMPLATES[category] || null;
      if (!reply) {
        console.info('instagram_comment_dry_run', item.label, category, 'sem_resposta_automatica');
        last = 'dry_run';
        continue;
      }

      if (dryRun(env)) {
        // Dry-run: registra a categoria e o texto QUE SERIA enviado
        // (texto-modelo nosso — nunca o conteúdo do cliente).
        console.info('instagram_comment_dry_run', item.label, category, reply);
        if (category === 'preco') {
          // Fluxo do Bruno: além da resposta pública, abriríamos o Direct
          // da pessoa com a abertura do pré-atendimento.
          console.info('instagram_comment_dry_run_dm', item.label, category, PRICE_DM_OPENING);
        }
        last = 'dry_run';
        continue;
      }

      if (!env.INSTAGRAM_ACCESS_TOKEN) return 'send_not_configured';
      const send = deps.sendReply || (text => graphCommentReply(env, item.commentId, text));
      await send(reply);
      if (category === 'preco') {
        // Fluxo do Bruno: chama a pessoa no Direct e o pré-atendimento
        // continua por lá, até o card às consultoras.
        const sendDm = deps.sendPrivateReply || (text => graphPrivateReply(env, item.accountId, item.commentId, text));
        await sendDm(PRICE_DM_OPENING);
        last = 'replied_dm';
      } else {
        last = 'replied';
      }
    }
    return last;
  } catch (error) {
    console.error('instagram_comment_failed', error.code || error.message || 'unknown');
    return 'failed';
  }
}

module.exports = {
  maybeHandleComment,
  commentsEnabled,
  dryRun,
  classifyComment,
  extractCommentItems,
  graphCommentReply,
  graphPrivateReply,
  graphCommentHide,
  graphCommentDelete,
  REPLY_TEMPLATES,
};
