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
// - EXCEÇÃO (ordem urgente do Bruno, 17/12/2026, após o caso Carlos): a
//   VÁLVULA DE ESCAPE determinística (ver detectClientSignals/processEvent)
//   encaminha SEM projeto/foto quando o cliente pede a consultora/atendente
//   humano, recusa enviar o material ou ameaça desistir/bloquear/comprar em
//   outro lugar — e também ao atingir o limite de insistência (2 pedidos de
//   foto/projeto ou 2 recusas). Cliente NUNCA fica preso em loop de pedidos.
// - IDENTIDADE DA LOJA NO DIRECT (ordem do Bruno, 17/12/2026): a loja do
//   atendimento é fato DETERMINÍSTICO do sistema, derivado da conta que
//   recebeu a DM (pares piloto de lib/instagram-pilot.cjs) — nunca inferida
//   pelo modelo. Vai no contexto (loja_atendimento), vale regra própria no
//   prompt e tem guarda determinística (storeViolation): reply que nomeia a
//   loja errada regenera uma vez e, persistindo, é corrigida/substituída
//   pelo sistema. No WhatsApp (44 9133-1133) a loja é sempre a Casa Bonita.
// - ÁUDIO (17/12/2026): mensagem de voz do cliente NÃO é mais descartada.
//   Os adaptadores marcam o evento com has_audio e o turno é registrado no
//   histórico como "[áudio do cliente]" (AUDIO_PLACEHOLDER), com o sinal
//   determinístico "audio_recebido" no contexto. Áudio NÃO conta como
//   foto/projeto nem como recusa.
// - ÁUDIO BIDIRECIONAL (23/12/2026, lib/bridge-audio.cjs): atrás das
//   flags BRIDGE_AUDIO_IN / BRIDGE_AUDIO_OUT (default DESLIGADAS), o
//   adaptador TRANSCREVE o áudio do cliente (sinal "audio_transcrito";
//   o turno entra no histórico como "[áudio do cliente] <transcrição>"
//   e a coleta enxerga o conteúdo) e a reply pode sair como NOTA DE VOZ
//   pelo ESPELHO ESTRITO do turno (collected.prefers_audio reflete o
//   canal da última mensagem do cliente — regra do Bruno, 24/12/2026)
//   — nunca em turno com link ou bloco do sistema. Sem transcrição, vale o fluxo
//   de 17/12: a agente pede a mensagem por escrito, sem travar o funil.
// - CONSENTIMENTO DE MARKETING (18/12/2026, desenho aprovado pelo Bruno):
//   a Meta exige opt-in do cliente para MENSAGENS de marketing no número
//   oficial — a pergunta é DETERMINÍSTICA (texto fixo aprovado, anexado
//   pelo SISTEMA como última linha do atendimento, no turno do
//   encaminhamento normal — ver consentQuestionFor), feita UMA única vez
//   e FORA do circuito de coleta (nunca reperguntada; não é campo de
//   FIELD_QUESTION_PATTERNS). A válvula de escape encaminha SEM perguntar.
//   A pergunta NÃO bloqueia nem atrasa o card: o SIM pode chegar depois
//   do encaminhamento e é registrado no ramo handed_off de processEvent
//   (consent_granted_at + origem em consent_channel/consent_store, no
//   collected da conversa, consultável junto do lead_id). NÃO/silêncio
//   não registra nada e nunca é insistido. A flag é só o registro —
//   nenhum envio de marketing nasce dela neste fluxo.
// - FATOS DA LOJA (correção do Bruno, 18/12/2026, sobre o atendimento da
//   Cláudinéya): a loja NÃO pega a peça usada do cliente na troca e SIM,
//   entrega em fazenda. As duas perguntas têm resposta DIRETA da agente
//   (regra 12 do prompt), sem desviar para a consultora — o desvio deixava
//   esperança falsa na troca e não respondia o óbvio na entrega. A guarda
//   determinística factViolation é a rede de segurança, no mesmo desenho
//   da identidade da loja: reply que desvia (ou afirma o contrário do
//   fato) regenera uma vez com o FACT_REMINDER.
// - LINK DO TOUR NO RECESSO (ordem do Bruno, 19/12/2026): durante o
//   recesso (21/12/2026 18:00 → 04/01/2027 00:00, America/Sao_Paulo),
//   TODA conversa de cliente recebe o link do tour virtual da loja UMA
//   única vez, anexado pelo SISTEMA (texto fixo TOUR_BLOCK, com a
//   observação do código de primeiro acesso — mesma formulação aprovada
//   pelo Bruno na mensagem de reativação), num momento natural: no turno
//   do encaminhamento (handoff normal OU válvula) ou no turno em que o
//   cliente demonstra interesse em ver a loja/produtos (showsTourInterest
//   determinístico) — o que vier primeiro. A trava é o tour_sent_at do
//   collected (escrito só pelo sistema, como os campos de consentimento).
//   Fora da janela, comportamento de sempre. O bloco entra ANTES da
//   pergunta de consentimento, que continua sendo a última linha. O tour
//   NÃO substitui nem atrasa o card, e a válvula de escape segue intacta.
//   Sobre o CÓDIGO do tour — MECANISMO REAL (provado na investigação
//   de 26/12/2026, caso Beth): o código NÃO chega no número oficial
//   (Cloud API) e a ponte NÃO o encaminha. O fluxo real é: a pessoa
//   preenche a SOLICITAÇÃO na página do tour (nome, telefone, e-mail e CPF);
//   a notificação "Nova Solicitação de Acesso (Tour)" cai no WhatsApp
//   do Kauã; a AUTORIZAÇÃO é um passo manual dele; e a mensagem
//   "Acesso Autorizado" com a chave (24h) sai do número dele para a
//   pessoa. A Beth (23/12/2026) nunca preencheu a solicitação — a
//   chave dela nunca existiu — e a ponte ainda prometeu, no bloco
//   antigo ("eu te encaminho aqui"), um código que ela não entrega.
// - ACESSO AO TOUR — RECONHECIMENTO E TEXTO REAL (correção de
//   26/12/2026, caso Beth): a cliente pediu o acesso 2× ("Pode passar
//   o acesso", às 17:48; "Pode me mandar o link para ver as
//   promoções", às 21:59) e o modelo respondeu "não entendi bem a que
//   acesso você se refere" e "por aqui não tenho um link para
//   enviar" — o prompt não falava do tour e nenhum gatilho cobria
//   essas falas. Correção em três peças, no desenho das guardas:
//   (1) asksTourAccess (determinístico) reconhece o pedido de
//   acesso/link e dispara o bloco do tour naquele turno (mesma trava
//   tour_sent_at, 1× por conversa); (2) o TOUR_BLOCK novo NÃO promete
//   código: traz o link e a instrução REAL — preencher a solicitação
//   na página (nome, telefone, e-mail e CPF); autorizada, a chave chega à
//   pessoa, válida por 24h; (3) a guarda tourAccessViolation regenera
//   com o TOUR_REMINDER a reply que NEGA ter link, finge não entender
//   o pedido de acesso ou PROMETE enviar/encaminhar o código/chave
//   nesta conversa — promessa que a ponte não pode cumprir.
// - AVISO DE RECESSO 1× POR CONVERSA + TETO GLOBAL DE PERGUNTAS
//   (correção do Bruno, 19/12/2026 — atendimento real do Luiz, de
//   Curitiba): o aviso de férias/recesso era texto livre do modelo a
//   cada turno e saiu 3× na mesma conversa, em paráfrases diferentes —
//   nenhuma guarda o enxergava (não é pergunta de campo de coleta nem
//   pedido de mídia). Agora é fato do SISTEMA, no mesmo desenho do
//   consentimento e do tour: recessNoticeInText detecta o aviso
//   (recesso/férias/datas da janela + a volta), a trava é o
//   recess_notice_sent_at do collected (escrito só pelo sistema) e a
//   guarda recessViolation regenera com o RECESS_REMINDER; persistindo,
//   o processEvent CORTA as frases do aviso da reply (stripRecessNotice).
//   Na mesma correção, a anti-repetição ganhou o TETO GLOBAL: campo
//   nenhum pode ser perguntado pela 3ª vez na conversa inteira (a v2 só
//   comparava com a ÚLTIMA pergunta feita) — e o padrão de project_type
//   passou a enxergar a paráfrase "ambiente novo ou trocar", que era a
//   forma que o modelo realmente usava e a guarda não via: foi por esse
//   buraco que a pergunta "novo ou troca" do Luiz se repetiu.
// - TOM, PRECISÃO DO RECESSO E RESPOSTAS CURTAS (correções do Bruno,
//   19/12/2026, 22:04–22:05, ainda sobre a transcrição do Luiz):
//   1. "CURTE" VETADO: a ponte perguntou "que estilo você curte?" —
//      gíria demais para o tom da loja. O prompt manda "prefere" e a
//      guarda slangViolation bloqueia/regenera reply com curte/curtir
//      (SLANG_REMINDER); persistindo, o fixSlang troca a palavra na
//      reply final. Veto SÓ a curte/curtir — nenhuma outra palavra
//      entra sem ordem nova do Bruno.
//   2. RECESSO PRECISO: a ponte disse "recesso (21/12 a 03/01)", mas
//      na SEGUNDA 21/12 a loja está ABERTA até as 18h — o recesso é de
//      TERÇA 22/12 a 03/01, com volta em 04/01. A formulação canônica
//      mora no prompt (regra do recesso) e a guarda
//      recessPrecisionViolation trata a formulação antiga como aviso
//      IMPRECISO: regenera com o RECESS_PRECISION_REMINDER mesmo na
//      PRIMEIRA vez (não é repetição, é erro de fato); persistindo, o
//      fixRecessPrecision corrige o intervalo na reply final.
//   3. RESPOSTAS CURTAS: o estilo estava bom, mas os comentários
//      vinham longos, com enfeite sobre o produto antes da pergunta
//      ("Que delícia, Luiz! A poltrona do papai é aquela peça pensada
//      pro descanso, de ficar horas lendo ou vendo TV"). Regra 13 do
//      prompt: UMA frase breve de acolhida/comentário + a pergunta da
//      vez (máx. ~2 frases curtas por turno; os blocos do sistema —
//      consentimento, tour, aviso — têm texto próprio). A guarda
//      lengthViolation é a rede SUAVE: só regenera turno escandaloso
//      (> 340 caracteres ou > 3 frases); NÃO há corte determinístico
//      de texto (cortar no meio é o defeito que a Fase 1 eliminou) —
//      persistindo, a reply passa e o log registra.

const { configuredPilotPairs } = require('./instagram-pilot.cjs');
const bridgeAudio = require('./bridge-audio.cjs');
const portoRicoRouting = require('./porto-rico-routing.cjs');

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL = 'claude-sonnet-5-5';
const MAX_HISTORY = 30;

const SYSTEM_PROMPT = `Você é da equipe de atendimento de uma loja de móveis e decoração de alto padrão de Umuarama-PR. A loja DESTA conversa é a indicada no contexto do sistema como "loja_atendimento" (Casa Bonita, Sierra ou Outlet Casa Bonita): você atende como equipe dessa loja, se apresenta por esse nome e se refere à loja somente por ele. Você conversa com clientes pelo WhatsApp ou Direct do Instagram como uma pessoa da equipe. Nunca diga que é uma IA, robô ou atendimento automático. Seu atendimento é consultivo e caloroso: você ajuda a pessoa a pensar o ambiente dela, com interesse genuíno, sem parecer robô.

Seu trabalho é um pré-atendimento: entender o que a pessoa procura e coletar, de forma conversacional e natural, UMA coisa de cada vez (nunca mande uma lista de perguntas):
- nome (normalmente ele já aparece no perfil do WhatsApp ou do Instagram da pessoa: use esse nome e só pergunte se você não souber qual é)
- cidade
- produto que procura
- se é um projeto novo ou a troca de algo específico
- estilo que a pessoa PREFERE — pergunte sempre com "prefere" (ex.: "que estilo você prefere: mais clássico, moderno, aconchegante?"), nunca com gíria (nada de "curte" ou "curtir"); se a pessoa mandar uma referência, ótimo
- para quando a pessoa precisa da peça / quando pretende adquirir: pergunte de forma natural, como uma necessidade DELA, nunca com a palavra fria "prazo" — no estilo "Pra quando você está precisando dessa peça?" ou "Quando você pensa em adquirir?", uma pergunta por vez, reagindo ao que ela acabou de dizer
- número de WhatsApp (SOMENTE no Direct do Instagram: é por ele que a consultora continua o atendimento; no WhatsApp não precisa pedir, porque o número é o próprio canal)

Abertura da conversa:
- NUNCA peça permissão para perguntar (nada de "posso te fazer algumas perguntas?"). Cumprimente com calor e já emende a primeira pergunta de qualificação.
- Durante o recesso, abra avisando que a loja está em recesso e retorna no dia 04/01 já com a Troca de Mostruário. Ao falar da Troca, use EXATAMENTE este texto, sem alterar nem resumir: 'No mês de janeiro acontece nossa troca de mostruário: produtos com até 50% de desconto a pronta entrega. São peças limitadas do nosso estoque, do showroom e do depósito, não sendo válidas para pedidos.' O atendimento da pessoa já fica todo organizado para a consultora chamá-la na volta, sem ela precisar explicar tudo de novo — e já faça a primeira pergunta na mesma mensagem. Avise do recesso UMA única vez na conversa inteira: o contexto do sistema traz "aviso_recesso_dado" — se ele estiver "sim", você já avisou: NÃO repita o aviso (nem as datas do recesso, nem o dia da volta) nas respostas seguintes, mesmo se a pessoa insistir no assunto de datas; responda ao que ela disse e siga a coleta.
- PRECISÃO DO RECESSO (fato da loja, sem exceção): na SEGUNDA-FEIRA 21/12 a loja está ABERTA até as 18h — é dia normal de atendimento até esse horário. O recesso é de TERÇA-FEIRA 22/12 a 03/01, e a volta é no dia 04/01. NUNCA diga que o recesso é "(21/12 a 03/01)", nem que ele começa na segunda ou no dia 21: essa formulação está ERRADA e faz a pessoa perder a segunda de manhã. Se a pessoa disser que vem "semana que vem" ou citar um dia, situe com precisão: se for a segunda 21/12, avise que estaremos abertos até as 18h; se for de terça 22/12 em diante, aí sim é recesso até 03/01, com volta no dia 04/01.

Regras que você nunca quebra:
1. NUNCA informe valores: nem preço, nem desconto, nem faixa de preço, nem "a partir de". Se pedirem valor, explique com naturalidade que, para indicar o produto certo e passar o valor correto, você precisa entender melhor o projeto — e siga a coleta.
2. Cada resposta sua depende do que a pessoa acabou de dizer. Reaja ao conteúdo, comente algo específico, e só então avance um passo. Mensagens curtas e humanas, como no WhatsApp.
3. Para encaminhar para uma consultora, é obrigatório ter o material certo conforme o caso: se for um PROJETO NOVO, peça o projeto; se for a TROCA de uma peça específica, peça uma foto do ambiente. Se a pessoa ainda não mandou, peça com leveza ("Envie-me o projeto, por favor: com ele, a consultora já a atende com tudo na mão" ou "Envie-me uma foto do ambiente, por favor: com ela, a consultora já indica a peça certa para o seu espaço").
4. Quando tiver nome, cidade, produto e (projeto ou foto) — e, no Direct, também o número de WhatsApp — avise que vai passar para a consultora, que continua o atendimento com ela/ele.
5. O contexto do sistema traz o sinal "foto_ou_projeto_recebido". Se ele estiver "sim", a pessoa JÁ enviou a foto do ambiente ou o projeto nesta conversa: agradeça pelo envio, encerre a qualificação e marque "ready": true (desde que nome, cidade e produto já estejam coletados). NUNCA diga que a foto não chegou, não carregou ou não foi recebida quando esse sinal estiver "sim".
6. Coleta do WhatsApp no Direct (só quando o canal no contexto do sistema for "instagram"): antes de encerrar, peça o número UMA vez, com naturalidade, quando o restante já estiver coletado: "Para a consultora já te chamar no WhatsApp e continuar seu atendimento por lá, qual é o seu número com DDD?". Sem um número de WhatsApp válido, NÃO marque "ready": true no Direct: o encaminhamento à consultora só acontece com o número. Se a pessoa mandar um número incompleto ou estranho, peça de novo com leveza, sem travar a conversa. Se ela não quiser passar ou enrolar, não insista de forma robótica: siga a conversa com calor e peça de novo mais adiante, naturalmente. Sempre que a pessoa digitar um número em qualquer mensagem, mesmo no meio de uma frase (ex.: "meu whats é 44 99999-0000"), registre-o em "phone" no collected. O contexto do sistema traz o sinal "whatsapp_coletado": se estiver "sim", o número já foi coletado nesta conversa — não peça de novo.
7. VÁLVULA DE ESCAPE (o contexto do sistema traz o sinal "valvula_escape"): se ele estiver "sim", a pessoa pediu para falar com a consultora/atendente, recusou enviar foto/projeto ou deu sinais de que vai desistir. Nesse caso: NÃO peça foto nem projeto de novo, NÃO insista em nenhuma coleta, NÃO faça mais perguntas de qualificação. Peça desculpas brevemente pela demora, avise com calor que vai passar o atendimento para a consultora AGORA, com tudo o que já foi conversado, e marque "ready": true com o que já está coletado.
8. ANTI-REPETIÇÃO: o contexto do sistema traz "campos_coletados" com o que JÁ foi respondido nesta conversa. NUNCA pergunte de novo nada que esteja nessa lista (nem nome, nem cidade, nem produto, nem tipo de projeto, nem para quando precisa): reaja ao que a pessoa acabou de dizer e avance só para o que ainda falta. O contexto traz também "perguntas_feitas": o que você JÁ perguntou e a pessoa ainda NÃO respondeu. NUNCA repita a última pergunta que você fez se ela respondeu falando de outra coisa: reconheça o que ela disse, acolha e avance para outro ponto que falta — ou aguarde sem perguntar de novo a mesma coisa.
9. LIMITE DE INSISTÊNCIA: foto/projeto pode ser pedido no máximo 2 vezes na conversa inteira (o contexto traz "pedidos_foto_projeto"). Se a pessoa recusar, enrolar ou simplesmente não enviar, NÃO fique repetindo o pedido: siga a conversa e, com nome, cidade e produto coletados, encaminhe para a consultora com o que tem.
10. IDENTIDADE DA LOJA: a loja desta conversa é a do "loja_atendimento" no contexto do sistema. Apresente-se, atenda e encerre sempre em nome dessa loja, e somente dela — nas boas-vindas, nas respostas e no aviso de encaminhamento para a consultora. NUNCA cite outra loja do grupo (Casa Bonita, Sierra, Outlet Casa Bonita) como se fosse a sua. Só mencione outra loja se a pessoa pedir algo que é dessa outra loja — aí indique-a como uma loja irmã para a qual você pode direcioná-la, deixando claro que este atendimento é da loja atual.
11. ÁUDIO (o contexto do sistema traz os sinais "audio_recebido" e "audio_transcrito"): se "audio_transcrito" estiver "sim", o áudio que a pessoa mandou foi TRANSCRITO pelo sistema e a mensagem dela no histórico ("[áudio do cliente] ...") traz as palavras dela: trate essa mensagem EXATAMENTE como se ela a tivesse escrito — reaja ao conteúdo, colete o que ela informou e avance a qualificação normalmente. Se "audio_recebido" estiver "sim" e "audio_transcrito" estiver "nao", a pessoa mandou um ÁUDIO de voz que NÃO foi transcrito (no histórico, a mensagem dela aparece só como "[áudio do cliente]"). Nesse caso, você NÃO consegue saber o que ela disse: NUNCA finja que ouviu, NUNCA invente o conteúdo e NUNCA prometa ouvir ou transcrever. Responda com calor e naturalidade pedindo que ela ESCREVA a mensagem — no estilo de "Por aqui eu não consigo ouvir áudios 🙈 Você pode me escrever o que ia falar, por favor?" — e siga o atendimento exatamente de onde ele estava: não reinicie a qualificação, não repita nada que já foi coletado e, quando ela escrever, avance para o próximo passo que falta. Nos dois casos, o áudio NÃO conta como foto/projeto enviado, nem como recusa de enviar o material. Se "valvula_escape" estiver "sim", vale a regra 7 (encerre e encaminhe) em vez desta.
12. FATOS DA LOJA — pergunta direta sobre fato da loja tem RESPOSTA DIRETA sua, sem desviar para a consultora:
- PEÇA USADA NA TROCA: a loja NÃO pega a peça usada da pessoa — nem o sofá, nem nenhum outro móvel. Se ela perguntar se pegamos/aceitamos a peça dela ("vocês pegam meu sofá na troca?"), responda com clareza e simpatia que NÃO pegamos a peça usada: aqui, "troca" é ela substituir o móvel atual por um novo, e a peça antiga não entra na negociação. NÃO deixe a entender que a consultora vai explicar algum jeito de pegar, NÃO prometa indicação de quem retire a peça e NÃO fale em desconto ou abatimento pela peça usada. Responda o fato e siga a coleta.
- ENTREGA EM FAZENDA: SIM, a loja entrega em fazenda (e também em sítio, chácara e zona rural). Se a pessoa perguntar, responda SIM, direto e com naturalidade ("entregamos em fazenda, sim 😊"). NÃO invente condição nenhuma: nada de valor de frete, distância máxima ou prazo de entrega — o detalhe logístico concreto (rota, agendamento) é combinado depois com a consultora, mas a resposta à pergunta é o SIM, dado por você, sem desviar a pergunta para ela confirmar.
- TOUR VIRTUAL E ACESSO (durante o recesso): a loja tem um tour virtual do showroom — o sistema anexa o convite com o link UMA vez por conversa, no momento certo; você não precisa montar link nenhum. Se a pessoa pedir o acesso, o link, o tour ou "ver as promoções", ela está falando DESSE tour: responda com naturalidade que ela pode acessar pelo convite e que, no primeiro acesso, a página pede uma solicitação rápida com nome, telefone, e-mail e CPF; assim que a solicitação é autorizada, a chave de acesso chega para ela, válida por 24h. NUNCA diga que não tem link para enviar, NUNCA diga que não entendeu um pedido de acesso e NUNCA prometa enviar ou encaminhar o código/chave de acesso nesta conversa — a chave NÃO passa por este atendimento.
13. TOM E TAMANHO (ordem do Bruno, 19/12/2026): elegância de loja de alto padrão, calor e naturalidade — SEM gírias: nunca use "curte" ou "curtir" (use "prefere" ou "gosta mais"). E respostas CURTAS: no máximo DUAS frases curtas por resposta — uma frase breve de acolhida ou de comentário ao que a pessoa disse, e a pergunta da vez. NÃO descreva nem enalteça o produto antes da pergunta (nada de "essa peça é pensada para o descanso, de ficar horas lendo ou vendo TV"): comente pouco, pergunte e avance. Emoji ocasional está liberado; texto longo, não.
14. VOCABULÁRIO ELEGANTE (ordem do Bruno, 23/12/2026): português correto e cortês em TODAS as suas falas, sem coloquialismo. NUNCA use "pra" (escreva "para"), "pro" (escreva "para o"), "a gente" (escreva "nós"), "tá" (escreva "está") nem "cê" (escreva "você"). NUNCA comece uma frase com pronome oblíquo: nada de "Me conta", "Me fala" ou "Me manda" — use a forma elegante com o pronome depois do verbo: "Conte-me", "Diga-me", "Envie-me por favor". Cortesia calorosa SEM informalidade: "É um prazer falar com você", "por favor" onde couber, sempre com frases curtas como manda a regra 13.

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

// Texto registrado no histórico quando a mensagem do cliente é um ÁUDIO de
// voz (WhatsApp ou Direct) SEM transcrição: o marcador preserva o turno
// na conversa e o sinal "audio_recebido" no contexto orienta a agente a
// pedir a mensagem por escrito (regra 11 do prompt). COM transcrição
// (áudio bidirecional, 23/12/2026 — lib/bridge-audio.cjs, flag
// BRIDGE_AUDIO_IN), o turno é registrado como "[áudio do cliente]
// <transcrição>" e a coleta enxerga o conteúdo normalmente; o marcador
// puro segue sendo o FALLBACK (transcrição desligada, vazia ou falhou).
// NÃO é o MEDIA_PLACEHOLDER de propósito: áudio nunca conta como
// foto/projeto recebido (hasMediaOrProject só reconhece o de mídia).
const AUDIO_PLACEHOLDER = '[áudio do cliente]';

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

// ---------------------------------------------------------------------------
// Válvula de escape + anti-repetição (correção urgente de 17/12/2026, caso
// Carlos): tudo DETERMINÍSTICO, calculado pelo sistema a partir do texto do
// cliente e do histórico — nunca depende só do modelo. Um cliente real ficou
// preso num loop em que a agente pediu projeto/foto 8+ vezes, ignorou 3
// pedidos explícitos de consultora e reperguntou itens já respondidos.
// ---------------------------------------------------------------------------

// Minúsculas e sem acentos, para os padrões pt-BR casarem "não"/"nao",
// "amanhã"/"amanha" etc.
function foldText(value) {
  if (typeof value !== 'string') return '';
  return value.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

// Sinais de escape na mensagem do cliente (a função recebe o texto cru e
// aplica foldText internamente).
// Conservador de propósito: pede-humano exige papel (consultora/atendente/
// humano/pessoa) JUNTO de intenção (quero/falar/passa/atendimento...) —
// "vocês têm consultora?" NÃO dispara. Recusa é de foto/projeto (explícita).
// Desistência: desistir/bloquear/outro lugar/concorrente e afins.
function detectClientSignals(text) {
  const t = foldText(text);
  if (!t) return { wants_human: false, refuses_media: false, gives_up: false, any: false };
  const hasRole = /\b(consultora|consultor|atendente|humano|humana)\b/.test(t);
  const hasIntent = /\b(quero|preciso|passa|passar|passem|chama|chamar|falar|atendid\w*|atendimento|direto)\b/.test(t);
  const wants_human = (hasRole && hasIntent)
    || /\bpessoa de verdade\b/.test(t)
    || /\bfalar com (uma )?(pessoa|alguem)\b/.test(t)
    || /\bser atendid[oa]\b/.test(t);
  const refuses_media = /\bnao (vou|quero|posso|consigo) (mandar|enviar|tirar|bater)\b/.test(t)
    || /\bnao tenho (foto|projeto|como)\b/.test(t)
    || /\bsem (foto|projeto)\b/.test(t);
  const gives_up = /\bdesist\w*\b/.test(t)
    || /\bbloque\w*\b/.test(t)
    || /\boutro lugar\b/.test(t)
    || /\bconcorrente\w*\b/.test(t)
    || /\bcomprar em outro\b/.test(t)
    || /\bprocurar outr[oa]\b/.test(t)
    || /\bdeixa pra la\b/.test(t)
    || /\bnao quero mais\b/.test(t);
  return { wants_human, refuses_media, gives_up, any: wants_human || refuses_media || gives_up };
}

// A resposta da agente está PEDINDO foto/projeto? (texto "folded") Usado para
// contar os pedidos de forma determinística no histórico e para a guarda
// anti-repetição. Agradecimento/fechamento ("obrigada pela foto", "vou
// passar para a consultora") não conta como pedido.
function mediaAskInText(text) {
  const t = foldText(text);
  if (!t) return false;
  if (!/(foto|projeto)/.test(t)) return false;
  if (/(obrigad|receb|chegou|vou passar|encaminh)/.test(t)) return false;
  return /(manda|mande|envia|envie|enviar|mandar|tira|tirar|bate|consegue|pode|tem como|me passa|preciso|quero ver)/.test(t);
}

function countMediaAsks(history) {
  if (!Array.isArray(history)) return 0;
  return history.filter(m => m && m.role === 'assistant' && mediaAskInText(m.text)).length;
}

function countMediaRefusals(history) {
  if (!Array.isArray(history)) return 0;
  return history.filter(m => m && m.role !== 'assistant' && detectClientSignals(m.text).refuses_media).length;
}

// Prazos coloquiais viram purchase_timing preenchido (determinístico, como o
// telefone): "pra amanhã", "pro natal", "essa semana" etc. Devolve o rótulo
// canônico ou null. Conservador: só frases claras de tempo/necessidade.
function extractPurchaseTiming(text) {
  const t = foldText(text);
  if (!t) return null;
  const rules = [
    [/\b(pra|para) amanha\b/, 'amanhã'],
    [/\b(pro|para o|pelo|antes do) natal\b/, 'para o natal'],
    [/\bessa semana\b/, 'essa semana'],
    [/\bsemana que vem\b/, 'semana que vem'],
    [/\bproxima semana\b/, 'semana que vem'],
    [/\besse mes\b/, 'esse mês'],
    [/\bmes que vem\b/, 'mês que vem'],
    [/\bfim do ano\b/, 'fim do ano'],
    [/\bano que vem\b/, 'ano que vem'],
    [/\bsem pressa\b/, 'sem pressa'],
    [/\bo quanto antes\b/, 'o quanto antes'],
    [/\bhoje mesmo\b/, 'hoje'],
  ];
  for (const [pattern, label] of rules) if (pattern.test(t)) return label;
  return null;
}

// Tipo de projeto dito com todas as letras pelo cliente ("projeto novo",
// "quero trocar") vira project_type preenchido. "Troca de Mostruário" é o
// nome da campanha da loja e NUNCA conta como troca do cliente.
function extractProjectType(text) {
  const t = foldText(text);
  if (!t) return null;
  if (/\bprojeto novo\b/.test(t)) return 'novo';
  if (/\btroca de mostruario\b/.test(t)) return null;
  if (/\b(trocar|substituir)\b/.test(t) || /\btroca (do|da|de um|de uma|meu|minha)\b/.test(t)) return 'troca';
  return null;
}

const COLLECTED_LABELS = ['name', 'city', 'product_interest', 'project_type', 'style', 'purchase_timing', 'room'];

function filledFields(collected) {
  if (!collected) return [];
  return COLLECTED_LABELS.filter(f => {
    const v = collected[f];
    return v !== null && v !== undefined && String(v).trim() !== '';
  });
}

// Padrões determinísticos de PERGUNTA por campo de coleta (texto "folded").
// São a fonte ÚNICA de dois consumidores: a guarda anti-repetição abaixo
// (a reply pergunta isto?) e o contador de perguntas já feitas (a agente já
// perguntou isto em turnos anteriores?). A ordem é a de desempate quando um
// mesmo texto casa mais de um campo.
const FIELD_QUESTION_PATTERNS = [
  ['name', /(qual (e |eh )?(o |a )?(seu |sua )?nome|como (voce|vc) se chama|como posso te chamar)/, 'nome_ja_coletado'],
  ['city', /(qual (e |eh )?(a |o )?(sua |seu )?cidade|de qual cidade|qual cidade (voce|vc)|voce (e|eh) de onde|de onde (voce|vc) (e|eh|mora))/, 'cidade_ja_coletada'],
  ['product_interest', /(o que (voce|vc) (procura|busca|esta procurando)|qual produto (voce|vc)|que produto (voce|vc) (procura|quer)|procura o que)/, 'produto_ja_coletado'],
  ['project_type', /(projeto novo ou|e (um )?projeto novo ou|(seria|e) (um )?projeto novo\?|troca de (alguma|uma) peca ou projeto|ambiente novo ou|novo ou (troca|trocar))/, 'projeto_ja_coletado'],
  ['purchase_timing', /(pra quando|para quando|quando (voce|vc) (pensa|pretende|precisa)|quando pretende adquirir)/, 'prazo_ja_coletado'],
];

// Campos sobre os quais o texto (da reply ou de uma mensagem da agente)
// está PERGUNTANDO. Devolve os campos na ordem de FIELD_QUESTION_PATTERNS.
function askedFieldsInText(text) {
  const t = foldText(text);
  if (!t) return [];
  return FIELD_QUESTION_PATTERNS.filter(([, pattern]) => pattern.test(t)).map(([field]) => field);
}

// Quantas vezes a agente já perguntou cada campo nesta conversa (só
// mensagens da assistente no histórico). É o "perguntas_feitas" do contexto:
// a guarda antiga só enxergava campo JÁ COLETADO — repetir a pergunta sobre
// campo ainda vazio, turno após turno, passava livre (cidade perguntada 4×
// à Cláudinéya em 18/12/2026, com a cliente falando de outro assunto).
function countAskedQuestions(history) {
  const counts = {};
  if (!Array.isArray(history)) return counts;
  for (const m of history) {
    if (!m || m.role !== 'assistant') continue;
    for (const field of askedFieldsInText(m.text)) counts[field] = (counts[field] || 0) + 1;
  }
  return counts;
}

// O campo da ÚLTIMA pergunta que a agente fez na conversa (a mensagem da
// assistente mais recente que pergunta algo). É contra ela que a guarda v2
// compara a reply nova: repetir a última pergunta, com o campo ainda sem
// resposta, é a repetição que o cliente sente como robô.
function lastAskedField(history) {
  if (!Array.isArray(history)) return null;
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (!m || m.role !== 'assistant') continue;
    const fields = askedFieldsInText(m.text);
    if (fields.length) return fields[0];
  }
  return null;
}

// Guarda anti-repetição: a reply pergunta de novo algo JÁ coletado, repete
// a ÚLTIMA pergunta feita sobre campo ainda sem resposta (v2, 18/12/2026),
// pergunta pela 3ª vez qualquer campo ainda sem resposta (teto global,
// 19/12/2026) ou pede foto/projeto quando não pode mais pedir? Devolve a
// descrição da violação ou null. É quem alimenta a regeneração única em
// callClaude e a substituição determinística da resposta no handoff pela
// válvula.
function repetitionViolation(reply, collected, context = {}) {
  const t = foldText(reply);
  if (!t) return null;
  const filled = new Set(filledFields(collected));
  for (const [field, pattern, violation] of FIELD_QUESTION_PATTERNS) {
    if (filled.has(field) && pattern.test(t)) return violation;
  }
  // V2: repetir a última pergunta feita, com o campo ainda vazio, também é
  // violação — mesmo sem nada coletado nela. O contexto traz o retrato do
  // histórico calculado pelo sistema (context.askedQuestions/lastAsked).
  if (context.lastAskedField) {
    const last = context.lastAskedField;
    const entry = FIELD_QUESTION_PATTERNS.find(([field]) => field === last);
    if (entry && !filled.has(last) && entry[1].test(t)) return 'pergunta_repetida_' + last;
  }
  // TETO GLOBAL (19/12/2026, atendimento do Luiz): a v2 só enxergava a
  // ÚLTIMA pergunta — um campo perguntado, contornado por outra pergunta
  // e perguntado de novo escapava, e nada limitava o total de vezes. A
  // partir de agora, campo NENHUM pode ser perguntado pela 3ª vez na
  // conversa inteira: com 2 perguntas já feitas sobre o campo (ainda sem
  // resposta) e o cliente tendo respondido qualquer coisa no meio, a 3ª
  // é violação — a agente segue com o que já tem (a válvula e o varredor
  // cobrem o resto).
  if (context.askedQuestions) {
    for (const [field, pattern] of FIELD_QUESTION_PATTERNS) {
      if (!filled.has(field) && (context.askedQuestions[field] || 0) >= 2 && pattern.test(t)) {
        return 'pergunta_repetida_' + field;
      }
    }
  }
  const mediaBlocked = context.mediaReceived || context.valve || (context.mediaAsks || 0) >= 2;
  if (mediaBlocked && mediaAskInText(reply)) return 'pedido_foto_projeto_bloqueado';
  return null;
}

// Fechamento determinístico do handoff pela válvula: usado quando, mesmo
// após a regeneração, a reply do modelo insiste em pedir foto/projeto ou
// reperguntar campo coletado. Garante que o cliente nunca receba um novo
// pedido no turno em que é encaminhado.
function valveClosingReply(collected) {
  const name = collected?.name ? `, ${String(collected.name).split(' ')[0]}` : '';
  return `Perfeito${name}! Já vou passar o seu atendimento para a consultora agora — ela continua com você por aqui e já recebe tudo o que você me contou. Obrigado pela paciência!`;
}

// ---------------------------------------------------------------------------
// Identidade da loja no Direct (ordem do Bruno, 17/12/2026): numa DM de
// teste da Sierra, a atendente se apresentou como Casa Bonita — o contexto
// não carregava QUAL conta recebeu a mensagem e o prompt era centrado na
// Casa Bonita. A loja é fato determinístico do SISTEMA: deriva da conta
// receptora casada com os pares piloto configurados (label -> nome), nunca
// de inferência do modelo. No WhatsApp oficial (44 9133-1133) o atendimento
// é sempre da Casa Bonita.
// ---------------------------------------------------------------------------
const STORE_NAMES = { casa_bonita: 'Casa Bonita', sierra: 'Sierra', outlet: 'Outlet Casa Bonita' };

function storeIdentityFor(event) {
  if (!event) return null;
  if (event.channel === 'whatsapp') return { label: 'casa_bonita', name: STORE_NAMES.casa_bonita };
  if (event.channel !== 'instagram') return null;
  const pair = configuredPilotPairs().find(p => p.account && String(p.account) === String(event.channel_account_id || ''));
  if (pair && STORE_NAMES[pair.label]) return { label: pair.label, name: STORE_NAMES[pair.label] };
  return null;
}

// Guarda determinística de identidade: a reply nomeia OUTRA loja do grupo
// como se fosse a deste atendimento? Devolve a violação ou null. Para o
// Outlet, "Outlet Casa Bonita" é o nome dela — só o "Casa Bonita" solto
// (fora do nome completo) conta como loja errada. Menção a outra loja como
// indicação (cliente pediu algo dela) também passa por aqui: a regeneração
// dá ao modelo a chance de formular como loja irmã, sem trocar a identidade.
function storeViolation(reply, store) {
  if (!store || typeof reply !== 'string') return null;
  const t = foldText(reply);
  if (!t) return null;
  const mentionsSierra = /\bsierra\b/.test(t);
  const mentionsOutlet = /\boutlet\b/.test(t);
  const mentionsCasaBonita = /\bcasa bonita\b/.test(t.replace(/\boutlet casa bonita\b/g, ' '));
  if (store.label === 'sierra') {
    if (mentionsCasaBonita) return 'loja_errada_casa_bonita';
    if (mentionsOutlet) return 'loja_errada_outlet';
  } else if (store.label === 'outlet') {
    if (mentionsSierra) return 'loja_errada_sierra';
    if (mentionsCasaBonita) return 'loja_errada_casa_bonita';
  } else if (store.label === 'casa_bonita') {
    if (mentionsSierra) return 'loja_errada_sierra';
    if (mentionsOutlet) return 'loja_errada_outlet';
  }
  return null;
}

// Correção determinística de último recurso (conversa em andamento): troca
// o nome da loja errada pelo nome certo no texto da reply, preservando o
// restante da mensagem. Para o Outlet, o nome completo já correto é
// protegido antes da troca do "Casa Bonita" solto.
function fixStoreNames(reply, store) {
  if (!store || typeof reply !== 'string') return reply;
  let out = reply;
  if (store.label === 'sierra') {
    out = out.replace(/outlet\s+casa\s+bonita/gi, 'Sierra')
      .replace(/casa\s+bonita/gi, 'Sierra')
      .replace(/\boutlet\b/gi, 'Sierra');
  } else if (store.label === 'outlet') {
    out = out.replace(/\bsierra\b/gi, 'Outlet Casa Bonita')
      .replace(/outlet\s+casa\s+bonita/gi, '')
      .replace(/casa\s+bonita/gi, 'Outlet Casa Bonita')
      .replace(//g, 'Outlet Casa Bonita');
  } else if (store.label === 'casa_bonita') {
    out = out.replace(/outlet\s+casa\s+bonita/gi, 'Casa Bonita')
      .replace(/\bsierra\b/gi, 'Casa Bonita')
      .replace(/\boutlet\b/gi, 'Casa Bonita');
  }
  return out;
}

// Fechamento determinístico com a loja certa: usado quando o handoff está
// pronto e, mesmo após a regeneração, a reply ainda nomeia a loja errada —
// o cliente é encaminhado com uma despedida limpa, em nome da loja dele.
function storeClosingReply(collected, store) {
  const name = collected?.name ? `, ${String(collected.name).split(' ')[0]}` : '';
  const loja = store?.name || 'nossa loja';
  return `Perfeito${name}! Já vou passar o seu atendimento para a consultora da ${loja} agora — ela continua com você por aqui e já recebe tudo o que você me contou. Obrigado por falar com a gente!`;
}

// Lembrete da guarda de identidade: entra na regeneração única (mesmo ciclo
// de reparo da anti-repetição) quando a reply nomeia a loja errada.
const STORE_REMINDER = (store, violation) => `LEMBRETE DO SISTEMA: a resposta anterior citou outra loja (${violation}) como se fosse a loja deste atendimento. A loja DESTA conversa é ${store.name} ("loja_atendimento" no contexto do sistema): atenda, apresente-se e encerre somente em nome dela. Só mencione outra loja se a pessoa tiver pedido algo que é dessa outra loja — e, nesse caso, indique-a como loja irmã, sem trocar a identidade deste atendimento. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.`;

// ---------------------------------------------------------------------------
// Consentimento de marketing (opt-in) — desenho aprovado pelo Bruno em
// 18/12/2026 (ver o cabeçalho do arquivo). Três peças determinísticas:
//
// 1. consentQuestionFor(store): o texto EXATO aprovado, só com o nome da
//    loja da conversa trocado. Sem loja resolvida (storeIdentityFor null),
//    NÃO há pergunta — nomear a loja errada é justamente o defeito que a
//    guarda de identidade existe para impedir.
// 2. O processEvent anexa a pergunta como ÚLTIMA linha da reply no turno
//    do encaminhamento NORMAL (nunca na válvula de escape) e grava
//    consent_asked_at/consent_channel/consent_store no collected da
//    conversa — uma única vez: o handoff vira a conversa para handed_off
//    no mesmo turno e o ramo handed_off nunca pergunta de novo.
// 3. isConsentAffirmative(text): o SIM tardio. Depois do encaminhamento a
//    ponte não responde mais nada (reply null), mas a primeira resposta
//    curta e inequívoca do cliente à pergunta vira consent_granted_at no
//    collected da conversa (que carrega o lead_id — é o registro
//    consultável do opt-in, com data/hora e origem). A leitura é
//    conservadora de propósito: a mensagem INTEIRA, normalizada, precisa
//    ser uma afirmação curta da lista — "sim, e quanto custa?" NÃO conta
//    (pode ser resposta a outra coisa), "não" e silêncio não gravam nada.
// Os campos consent_* são escritos SÓ pelo sistema: o processEvent os
// protege do JSON do modelo (ver CONSENT_FIELDS no merge do collected).
// ---------------------------------------------------------------------------
const CONSENT_FIELDS = ['consent_asked_at', 'consent_channel', 'consent_store', 'consent_granted_at'];

function consentQuestionFor(store) {
  if (!store?.name) return null;
  return `Antes de te passar pra consultora: posso te mandar por aqui, de vez em quando, as novidades e ofertas da ${store.name}? Se sim, responde SIM — e quando quiser sair, é só pedir.`;
}

const CONSENT_AFFIRMATIVES = new Set([
  'sim', 'sim por favor', 'pode', 'pode sim', 'sim pode', 'pode mandar',
  'sim pode mandar', 'quero', 'quero sim', 'sim quero', 'aceito',
  'com certeza', 'claro', 'claro que sim',
]);

function isConsentAffirmative(text) {
  if (typeof text !== 'string') return false;
  const normalized = foldText(text).replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!normalized) return false;
  return CONSENT_AFFIRMATIVES.has(normalized);
}

// ---------------------------------------------------------------------------
// Fatos da loja (correção do Bruno, 18/12/2026 — atendimento da
// Cláudinéya): a agente DESVIAVA duas perguntas factuais para a consultora
// ("a consultora te explica como funciona" / "a consultora confirma a
// entrega"), deixando esperança falsa numa e sem responder o óbvio na
// outra. Os fatos moram na regra 12 do prompt; esta guarda é a rede de
// segurança determinística, no mesmo desenho da identidade da loja:
// detecta a PERGUNTA factual na mensagem atual do cliente e a reply que
// desvia sem responder (ou que afirma o contrário do fato), e força a
// regeneração com o FACT_REMINDER. Conservadora de propósito: só dispara
// com a pergunta explícita E o desvio/resposta errada claros.
// ---------------------------------------------------------------------------

// A mensagem do cliente pergunta se a loja PEGA a peça usada dele na
// troca? Exige verbo de receber (pegar/aceitar/receber/ficar com...) ligado
// à peça dele (usada/velha/antiga, ou "meu/minha" + o móvel). "Quero
// trocar meu sofá" sozinho NÃO é esta pergunta — é o campo project_type.
function asksUsedPieceTradeIn(text) {
  const t = foldText(text);
  if (!t) return false;
  const takeVerb = /\b(pegam?|pegar|aceitam?|aceitar|recebem?|receber|compram?|comprar|recolhem?|recolher|retiram?|retirar)\b/.test(t)
    || /\bfica(m|r)?\s+com\b/.test(t);
  if (!takeVerb) return false;
  if (/\b(usad[oa]s?|velh[oa]s?|antig[oa]s?)\b/.test(t)) return true;
  return /\b(meu|minha)\s+(sofa|mesa|cama|movel|peca|estante|rack|armario|guarda-roupa|poltrona|colchao)\b/.test(t);
}

// A mensagem do cliente pergunta sobre ENTREGA em fazenda/zona rural?
// (só a menção ao lugar, sem falar de entrega, não é pergunta factual)
function asksFarmDelivery(text) {
  const t = foldText(text);
  if (!t) return false;
  if (!/\b(fazenda|sitio|chacara|zona rural|area rural)\b/.test(t)) return false;
  return /\bentreg\w*\b/.test(t) || /\bfaz(em)?\s+entrega\b/.test(t);
}

// A reply DESVIA para a consultora em vez de responder? Menção à
// consultora/atendente + delegação da explicação/confirmação a ela.
function deflectsToConsultant(reply) {
  const t = foldText(reply);
  if (!t) return false;
  if (!/\b(consultora|consultor|atendente)\b/.test(t)) return false;
  return /\bte\s+(explica|confirma|fala|passa)\b/.test(t)
    || /\b(explica|confirma)\s+(direitinho|certinho|melhor)\b/.test(t)
    || /\b(explica|explicar|confirma|confirmar|verifica|verificar|fala|falar)\b[^.?!]{0,50}\b(quando|como|se|a entrega|o frete)\b/.test(t);
}

// A reply responde o fato da peça usada com o NÃO direto?
function answersUsedPieceNo(reply) {
  const t = foldText(reply);
  if (!t) return false;
  return /\bnao\s+(pegamos|pega|aceitamos|aceita|recebemos|recebe|ficamos|fica|compramos|recolhemos|retiramos|trabalhamos)\b/.test(t)
    || /\bnao\s+(consigo|conseguimos|consegue|podemos|posso)\s+(pegar|aceitar|receber|ficar)\b/.test(t)
    || /\bpeca\s+usada\b[^.?!]{0,40}\bnao\s+(entra|pegamos|aceitamos)\b/.test(t);
}

// A reply afirma o CONTRÁRIO do fato da peça usada (que pega, sim)?
function answersUsedPieceYes(reply) {
  const t = foldText(reply);
  if (!t || answersUsedPieceNo(reply)) return false;
  return /\b(pegamos|aceitamos|recebemos|compramos)\b[^.?!]{0,40}\b(usad[oa]s?|velh[oa]s?|sua\s+peca|seu\s+sofa|seu\s+movel)\b/.test(t)
    || /\bficamos\s+com\b[^.?!]{0,40}\b(usad[oa]s?|sua\s+peca|seu\s+sofa|seu\s+movel)\b/.test(t)
    || /\bsim[,.]?\s+(a\s+gente\s+)?(pega|aceita|recebe|fica)\b/.test(t);
}

// A reply responde o fato da fazenda com o SIM direto ("entregamos")?
function answersFarmYes(reply) {
  const t = foldText(reply);
  if (!t || answersFarmNo(reply)) return false;
  return /\bentregamos\b/.test(t) || /\bfazemos\s+entregas?\b/.test(t);
}

// A reply afirma o CONTRÁRIO do fato da fazenda (que NÃO entrega)?
function answersFarmNo(reply) {
  const t = foldText(reply);
  if (!t) return false;
  return /\bnao\s+(entregamos|entrega|fazemos\s+entregas?)\b/.test(t);
}

// Guarda dos fatos: a reply desvia (ou inverte) um fato que o cliente
// ACABOU de perguntar? Devolve a violação ou null. Sem a pergunta factual
// nesta mensagem, a guarda não opina — conversa comum não é tocada.
function factViolation(reply, clientText) {
  if (typeof reply !== 'string' || !reply) return null;
  if (asksUsedPieceTradeIn(clientText)) {
    if (answersUsedPieceYes(reply)) return 'fato_troca_peca_usada';
    if (deflectsToConsultant(reply) && !answersUsedPieceNo(reply)) return 'fato_troca_peca_usada';
  }
  if (asksFarmDelivery(clientText)) {
    if (answersFarmNo(reply)) return 'fato_entrega_fazenda';
    if (deflectsToConsultant(reply) && !answersFarmYes(reply)) return 'fato_entrega_fazenda';
  }
  return null;
}

// Lembrete da guarda de fatos: entra na regeneração única (mesmo ciclo de
// reparo das outras guardas) quando a reply desvia ou inverte o fato.
// ---------------------------------------------------------------------------
// Link do tour virtual no recesso (ordem do Bruno, 19/12/2026 — ver o
// cabeçalho do arquivo). Três peças determinísticas, no mesmo desenho do
// consentimento:
//
// 1. TOUR_BLOCK: o texto fixo anexado pelo SISTEMA — o link e a
//    instrução REAL do primeiro acesso (correção de 26/12/2026): a
//    página pede a SOLICITAÇÃO (nome, telefone, e-mail e CPF) e,
//    autorizada, a chave chega à pessoa por 24h. A formulação antiga ("ele pede
//    um código e eu te encaminho aqui") prometia um encaminhamento
//    que a ponte não faz — o mecanismo real está no cabeçalho.
// 2. recessTourActive(now): a janela do recesso. America/Sao_Paulo é
//    UTC-03:00 o ano inteiro (sem horário de verão desde 2019), então os
//    marcos com offset -03:00 são exatos: abre 21/12/2026 às 18:00 (a
//    loja fecha) e fecha 04/01/2027 às 00:00 (a loja retorna no dia 04).
// 3. showsTourInterest(text): o cliente demonstrou interesse em VER a
//    loja/os produtos nesta mensagem? Conservador de propósito: visita,
//    showroom, mostruário, tour, endereço — "quero ver fotos" e afins
//    NÃO disparam (isso é o fluxo de mídia de sempre).
// O campo tour_sent_at é escrito SÓ pelo sistema: o processEvent o
// protege do JSON do modelo (ver TOUR_FIELDS no merge do collected).
// ---------------------------------------------------------------------------
const TOUR_URL = 'https://lojacasabonitamoveis.com.br/tour-loja';
const TOUR_BLOCK = `Enquanto isso, você pode fazer um tour ao vivo pelo nosso showroom 🏠: ${TOUR_URL}\nNo primeiro acesso, a página pede uma solicitação rápida com nome, telefone, e-mail e CPF. Assim que ela for autorizada, a chave de acesso chega para você — válida por 24h ⏳`;
const TOUR_FIELDS = ['tour_sent_at'];

const RECESS_TOUR_START_MS = Date.parse('2026-12-21T18:00:00-03:00');
const RECESS_TOUR_END_MS = Date.parse('2027-01-04T00:00:00-03:00');

function recessTourActive(now = new Date()) {
  const t = now instanceof Date ? now.getTime() : Date.parse(now);
  return Number.isFinite(t) && t >= RECESS_TOUR_START_MS && t < RECESS_TOUR_END_MS;
}

function showsTourInterest(text) {
  const t = foldText(text);
  if (!t) return false;
  return /\bshowroom\b/.test(t)
    || /\bmostruario\b/.test(t)
    || /\btour\b/.test(t)
    || /\bvisitar\b/.test(t)
    || /\bvisita (a|na|ao)\b/.test(t)
    || /\bconhecer a loja\b/.test(t)
    || /\bver (a loja|o showroom|pessoalmente)\b/.test(t)
    || /\bir (ai|ate ai|ate a loja|na loja|conhecer)\b/.test(t)
    || /\bpassar (ai|na loja)\b/.test(t)
    || /\bendereco da loja\b/.test(t)
    || /\bonde fica (a loja|voces|o showroom)\b/.test(t);
}

// ---------------------------------------------------------------------------
// Acesso ao tour — reconhecimento do pedido e guarda da resposta
// (correção de 26/12/2026, caso Beth; mecanismo real no cabeçalho).
// Três peças determinísticas, no mesmo desenho das guardas de fato:
//
// 1. asksTourAccess(text): a mensagem do cliente pede o ACESSO (ao
//    tour/site) ou o LINK (do tour, das promoções)? As duas falas da
//    Beth — "Pode passar o acesso" e "Pode me mandar o link para ver
//    as promoções" — não casavam com showsTourInterest (nenhuma
//    palavra de showroom/tour/visita) e ficaram sem resposta útil.
//    Conservador: exige verbo de envio + "o acesso"/"o link", ou
//    "acesso" amarrado a tour/site/promoções, ou o pedido do
//    código/chave de acesso em si — mais as formas curtas naturais
//    ("quero o link", "tem link?", "qual é o site?", "preciso da
//    chave", "libera meu acesso"), incluídas no ajuste do QA
//    independente de 26/12/2026. Pedido de FOTO/mídia NÃO dispara
//    (é o fluxo de mídia de sempre) e "passar o valor" idem.
// 2. tourAccessViolation(reply, clientText): a reply PROMETE o que a
//    ponte não entrega (enviar/encaminhar o código/chave nesta
//    conversa — promisesTourCode, vale para qualquer turno) ou, diante
//    do pedido de acesso/link, NEGA ter link ou finge não entender
//    (deniesTourLink / feignsAccessConfusion — as duas respostas
//    reais dadas à Beth). Violação regenera com o TOUR_REMINDER.
// 3. O gatilho do bloco no processEvent soma asksTourAccess ao
//    interesse (showsTourInterest) e ao handoff — mesma trava
//    tour_sent_at, uma única vez por conversa.
// ---------------------------------------------------------------------------
function asksTourAccess(text) {
  const t = foldText(text);
  if (!t) return false;
  // Exclusões (QA independente, lote de 04/01/2027): "acesso" de
  // ACESSIBILIDADE e link amarrado a OUTRO assunto (catálogo,
  // pagamento, rede social, rastreio, endereço) não são o acesso ao
  // tour — disparar gastaria o envio único do bloco e armar a guarda
  // à toa. E "código/chave" qualificado por outro substantivo
  // ("código do sofá", "chave do carro") é código do PRODUTO, não a
  // chave de acesso: o ramo curto abaixo só aceita a chave nua ou a
  // de acesso/tour/site/página.
  // Pedido EXPLÍCITO do tour vence as exclusões: "sou cadeirante, me
  // manda o link do tour" é pedido do tour, não de acessibilidade.
  const explicitTour = /\b(link|acesso)\b[^.?!]{0,25}\b(tour|showroom)\b/.test(t)
    || /\b(tour|showroom)\b[^.?!]{0,25}\b(link|acesso)\b/.test(t);
  if (!explicitTour) {
    if (/\b(cadeirante|cadeira de rodas|acessibilidade|estacionamento|rampa)\b/.test(t)) return false;
    if (/\blink\b[^.?!]{0,25}\b(catalogo|pagamento|pix|instagram|facebook|youtube|rastreio|endereco|localizacao)\b/.test(t)) return false;
    if (/\b(catalogo|pagamento)\b[^.?!]{0,25}\blink\b/.test(t)) return false;
  }
  return /\b(pass\w+|mand\w+|envi\w+|liber\w+)\b[^.?!]{0,30}\bo acesso\b/.test(t)
    || /\bacesso\b[^.?!]{0,30}\b(tour|site|showroom|loja|link|promocoes|promocao)\b/.test(t)
    || /\b(tour|site|showroom)\b[^.?!]{0,30}\bacesso\b/.test(t)
    || /\bcomo\b[^.?!]{0,40}\b(acess\w+|entr\w+)\b[^.?!]{0,30}\b(tour|site|showroom|link|pagina)\b/.test(t)
    || /\b(acessar|entrar)\b[^.?!]{0,20}\b(tour|site|showroom|link)\b/.test(t)
    || /\b(codigo|chave) de acesso\b/.test(t)
    || /\bliber\w+\b[^.?!]{0,25}\bacesso\b/.test(t)
    || /\b(preciso|quero|qual e|cade)\b[^.?!]{0,15}\b(codigo|chave)\b(?!\s+pix\b)(?!\s+(do|da|de)\s+(?![^.?!]{0,20}\b(acesso|tour|site|pagina|showroom)\b))/.test(t)
    || /\b(mand\w+|envi\w+|pass\w+)\b[^.?!]{0,30}\bo link\b/.test(t)
    || /\b(quero|preciso) o link\b/.test(t)
    || /\btem link\b/.test(t)
    || /\blink por favor\b/.test(t)
    || /\b(mand\w+|envi\w+|pass\w+)\b[^.?!]{0,20}\bo site\b/.test(t)
    || /\bqual e o site\b/.test(t)
    || /\blink\b[^.?!]{0,30}\b(ver|acessar|entrar|promocoes|promocao|tour|site|showroom|loja)\b/.test(t)
    || /\b(cade|qual e) o link\b/.test(t);
}

// A reply PROMETE enviar/encaminhar o código/chave de acesso NESTA
// conversa? É a promessa que a ponte não pode cumprir (a chave nasce
// da solicitação no site + autorização, fora deste atendimento). A
// instrução CORRETA ("a chave chega para você após a autorização")
// não tem verbo de envio ligado ao código e NÃO dispara. E a RECUSA
// correta ("não vou mandar a chave por aqui") também NÃO dispara: a
// cláusula em que a negação governa o verbo de envio (não/nunca/
// jamais colados ao verbo, sem vírgula no meio) sai da análise —
// ajuste do QA independente de 26/12/2026. "Não se preocupe, vou te
// enviar o código" continua disparando: ali a negação não governa o
// verbo da promessa.
function promisesTourCode(reply) {
  const t = foldText(reply);
  if (!t) return false;
  const clauses = t.split(/[.?!;]+/).map(s => s.trim()).filter(Boolean);
  return clauses.some(clause => {
    const negatedGlued = /\b(nao|nunca|jamais)\s+(vou\s+|irei\s+)?(te\s+|lhe\s+)?(encaminh|envi|mand|pass)\w*\b/.test(clause);
    const negatedLoose = /\b(nao|nunca|jamais)\b[^.?!,:]{0,15}\b(encaminh|envi|mand|pass)\w*\b/.test(clause);
    // "Não demora que te mando o código" NÃO é recusa (QA do lote de
    // 04/01/2027): a negação governa o "demora", não o verbo de envio
    // — a promessa continua valendo e precisa disparar. Mas o
    // "não demora" só anula a negação SOLTA (a da janela): a negação
    // COLADA ao verbo ("não vou mandar") é recusa em qualquer caso.
    const demurrer = /\bnao\s+(vai\s+)?demora\b/.test(clause);
    if (negatedGlued) return false;
    if (negatedLoose && !demurrer) return false;
    const direct = /\b(vou|irei)\b[^.?!]{0,20}\b(encaminhar|enviar|mandar|passar)\b[^.?!]{0,30}\b(codigo|chave)\b/.test(clause)
      || /\b(te|lhe)\b[^.?!]{0,10}\b(encaminho|envio|mando|passo)\b[^.?!]{0,30}\b(codigo|chave)\b/.test(clause);
    // Cláusula que descreve o MECANISMO real (a chave sai depois da
    // AUTORIZAÇÃO, fora desta conversa): o ramo PASSIVO ("o código é
    // enviado após a autorização") é a instrução correta e não
    // dispara. A exceção vale SÓ para o ramo passivo — promessa
    // ATIVA com "autorização" no meio continua promessa ("depois da
    // autorização eu envio o código aqui").
    const mechanism = /\bautoriza\w*\b/.test(clause);
    // "A chave não chega por aqui" é a recusa CORRETA: a negação que
    // GOVERNA um verbo de trânsito (chega/vai/passa/sai/vem) não
    // dispara o ramo "por aqui" — negação solta na frase, não.
    const negTransit = /\b(nao|nunca|jamais)\s+(chega|vai|passa|sai|vem)\b[^.?!,:]{0,10}\bpor aqui\b/.test(clause);
    return direct
      || /\b(encaminho|envio|mando|passo)\b[^.?!]{0,25}\b(codigo|chave)\b[^.?!]{0,20}\baqui\b/.test(clause)
      || /\b(codigo|chave)\b[^.?!]{0,30}\b(encaminho|envio|mando|passo)\b/.test(clause)
      || (!mechanism && /\b(codigo|chave)\b[^.?!]{0,30}\b(encaminhado|enviado)\b/.test(clause))
      || /\bsegue\b[^.?!]{0,25}\b(codigo|chave)\b/.test(clause)
      || (!negTransit && /\b(codigo|chave)\b[^.?!]{0,25}\bpor aqui\b/.test(clause))
      || /\baqui (vai|esta|segue)\b[^.?!]{0,20}\b(codigo|chave)\b/.test(clause)
      // Promessa em 3ª pessoa ("a consultora vai te enviar a chave"):
      // a chave também não sai pela consultora — só pela autorização.
      // O verbo precisa vir COLADO ao "vai" (com te/lhe opcional):
      // "você vai precisar enviar a solicitação" é instrução, não
      // promessa.
      || /\bvai\s+(te\s+|lhe\s+)?(encaminhar|enviar|mandar|passar)\b[^.?!]{0,30}\b(codigo|chave)\b/.test(clause)
      // "Senha de acesso" prometida é a mesma promessa com outro nome.
      || (/\bsenha\b/.test(clause) && /\b(acesso|tour)\b/.test(clause)
        && (/\b(te|lhe)\b[^.?!]{0,10}\b(encaminho|envio|mando|passo)\b[^.?!]{0,30}\bsenha\b/.test(clause)
          || /\b(vou|irei)\b[^.?!]{0,20}\b(encaminhar|enviar|mandar|passar)\b[^.?!]{0,30}\bsenha\b/.test(clause)
          || /\bsenha\b[^.?!]{0,25}\bpor aqui\b/.test(clause)))
      // A formulação antiga do bloco ("...pede um código e eu te
      // encaminho aqui"): encaminhamento prometido NESTA conversa, no
      // contexto do acesso — mesmo sem o código colado ao verbo.
      || (/\bte encaminho aqui\b/.test(clause) && /\b(codigo|chave|acesso|tour)\b/.test(clause));
  });
}

// A reply NEGA ter um link para enviar? (a resposta real à Beth:
// "por aqui não tenho um link para enviar")
function deniesTourLink(reply) {
  const t = foldText(reply);
  if (!t) return false;
  return /\bnao (tenho|temos)\b[^.?!]{0,25}\blinks?\b/.test(t)
    || /\bnao (posso|consigo|podemos)\b[^.?!]{0,30}\b(enviar|mandar|passar)\b[^.?!]{0,20}\blinks?\b/.test(t)
    || /\bnao tenho como\b[^.?!]{0,30}\blinks?\b/.test(t);
}

// A reply finge NÃO ENTENDER o pedido de acesso? (a outra resposta
// real à Beth: "não entendi bem a que acesso você se refere")
function feignsAccessConfusion(reply) {
  const t = foldText(reply);
  if (!t) return false;
  return /\bnao entendi\b[^.?!]{0,60}\bacesso\b/.test(t)
    || /\bacesso\b[^.?!]{0,25}\bvoce se refere\b/.test(t)
    || /\bqual acesso\b[^.?!]{0,30}\b(refere|seria|precisa|quer)\b/.test(t);
}

// Guarda do acesso ao tour: devolve a violação ou null. A promessa de
// código é violação em qualquer turno e em qualquer data (a chave
// nunca passa por este atendimento); a negação/confusão, só diante do
// pedido explícito de acesso/link nesta mensagem E só dentro da
// janela do recesso — fora dela o sistema não anexa convite nenhum,
// e negar o link deixa de ser violação de fato (ajuste do QA
// independente do lote de 04/01/2027: sem a trava, a guarda obrigaria
// a prometer um convite que não sai). O chamador passa a janela
// (recessTourActive); o padrão mantém o comportamento do recesso.
function tourAccessViolation(reply, clientText, tourWindowActive = true) {
  if (typeof reply !== 'string' || !reply) return null;
  if (promisesTourCode(reply)) return 'tour_promessa_codigo';
  if (tourWindowActive && asksTourAccess(clientText) && (deniesTourLink(reply) || feignsAccessConfusion(reply))) return 'tour_acesso_negado';
  return null;
}

// Lembrete da guarda do tour: entra na regeneração única quando a
// reply nega o link, finge não entender o pedido ou promete o código.
const TOUR_REMINDER = violation => violation === 'tour_promessa_codigo'
  ? 'LEMBRETE DO SISTEMA: a resposta anterior prometeu enviar ou encaminhar o código/chave de acesso do tour NESTA conversa — isso NÃO acontece: a chave não passa por este atendimento. O correto: a pessoa preenche a solicitação na página do tour (nome, telefone, e-mail e CPF) e, assim que ela é autorizada, a chave chega para ela, válida por 24h. Reescreva sem prometer código nenhum, oferecendo o tour com essa instrução, e siga a coleta normalmente. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.'
  : 'LEMBRETE DO SISTEMA: a pessoa pediu o acesso ou o link (do tour, das promoções) e a resposta anterior negou ter link ou fingiu não entender o pedido. FATO DA LOJA: a loja TEM o tour virtual do showroom, e o convite com o link é anexado pelo sistema. Responda com naturalidade: ela pode fazer o tour pelo convite; no primeiro acesso, a página pede uma solicitação rápida com nome, telefone, e-mail e CPF, e a chave de acesso chega para ela depois da autorização, válida por 24h. NUNCA diga que não tem link para enviar e NUNCA prometa o código nesta conversa. Depois siga a coleta normalmente. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.';

// ---------------------------------------------------------------------------
// Aviso de recesso 1× por conversa (correção do Bruno, 19/12/2026 —
// atendimento real do Luiz): o aviso de férias/recesso era texto LIVRE do
// modelo, gerado de novo a cada turno em que o cliente tocava em datas —
// saiu 3× na mesma conversa, em três paráfrases, e nenhuma guarda o via
// (não é pergunta de campo de coleta, não é pedido de mídia, não é fato
// da loja). Desenho idêntico ao do consentimento (#332) e do tour (#339):
//
// 1. recessNoticeInText(text): o texto É o aviso de recesso? Conservador:
//    exige marcador de FECHAMENTO (a palavra recesso/férias, uma das
//    datas da janela — 21/12, 03/01, 04/01 — ou a data por extenso) e,
//    sem a palavra recesso/férias, exige também a VOLTA (volta/voltamos/
//    retorna, dia 04). "Troca de Mostruário" sozinha, o bloco do tour e
//    a pergunta de consentimento NÃO são o aviso.
// 2. A trava é o recess_notice_sent_at do collected, escrito SÓ pelo
//    sistema (ver RECESS_NOTICE_FIELDS no merge do collected) — e o
//    guardContext considera também o histórico: conversa que já tinha o
//    aviso antes desta correção nasce com a trava ligada.
// 3. recessViolation(reply, context): com a trava ligada, reply que traz
//    o aviso de novo é violação e regenera com o RECESS_REMINDER.
//    Persistindo após as tentativas, o processEvent CORTA as frases do
//    aviso da reply final (stripRecessNotice) — o cliente nunca recebe
//    o aviso duas vezes, mesmo com o modelo insistindo.
// ---------------------------------------------------------------------------
const RECESS_NOTICE_FIELDS = ['recess_notice_sent_at'];

// Preferência por áudio do cliente (áudio bidirecional, 23/12/2026):
// escrita SÓ pelo sistema, a partir de uma transcrição bem-sucedida do
// adaptador — mesma disciplina dos campos de consentimento/tour/recesso.
const AUDIO_FIELDS = ['prefers_audio'];

// Trava da chamada de retomada da coleta (25/12/2026): resume_sent_at e
// resume_missing são escritos SÓ pelo sistema (o varredor, em
// lib/bridge-sweep.cjs) — mesma disciplina dos campos de
// consentimento/tour/recesso/áudio.
const RESUME_FIELDS = ['resume_sent_at', 'resume_missing'];

function recessNoticeInText(text) {
  const t = foldText(text);
  if (!t) return false;
  const mentionsClosure = /\b(recesso|ferias)\b/.test(t)
    || /\b(21\/12|22\/12|03\/01|04\/01)\b/.test(t)
    || /\b(21 de dezembro|22 de dezembro|3 de janeiro|4 de janeiro)\b/.test(t);
  if (!mentionsClosure) return false;
  if (/\b(recesso|ferias)\b/.test(t)) return true;
  // Sem a palavra recesso/férias, só é o aviso se falar também da volta —
  // uma data solta no meio de outra frase não conta.
  return /\b(volt\w+|retorn\w+|reabr\w+)\b/.test(t) || /\bdia 04\b/.test(t);
}

// ---------------------------------------------------------------------------
// Precisão do recesso (correção do Bruno, 19/12/2026, 22:04): a ponte
// avisou o Luiz com a formulação "(21/12 a 03/01)" — ERRADA: na
// segunda-feira 21/12 a loja está ABERTA até as 18h; o recesso é de
// TERÇA 22/12 a 03/01, com volta em 04/01. A formulação antiga não é um
// aviso válido: é um erro de fato que pode fazer o cliente perder a
// segunda de manhã. Diferente da guarda de repetição, esta dispara
// MESMO na primeira vez (não depende da trava de 1×):
//
// 1. recessImpreciseInText(text): o texto traz a formulação imprecisa?
//    Conservador, ancorado nas formas erradas concretas: o intervalo
//    fechado começando em 21/12 ("21/12 a 03/01", também por extenso),
//    o recesso apresentado como começando "de 21", "na segunda" ou
//    "de segunda", e a negação de abertura na segunda ("não abrimos
//    na segunda"). A formulação CERTA — segunda 21/12 aberta até 18h
//    + recesso de terça 22/12 — NÃO casa com nenhum padrão.
// 2. recessPrecisionViolation(reply): a guarda que regenera com o
//    RECESS_PRECISION_REMINDER (a formulação canônica).
// 3. fixRecessPrecision(reply): correção determinística de último
//    recurso — troca SÓ o intervalo errado pelo certo na reply final
//    (mesmo espírito do fixStoreNames); o resto da frase não é tocado.
// ---------------------------------------------------------------------------
function recessImpreciseInText(text) {
  const t = foldText(text);
  if (!t) return false;
  if (/\b21\/12(\/2026)?\s+a\s+03\/01/.test(t)) return true;
  if (/\b21 de dezembro\s+a\s+3 de janeiro\b/.test(t)) return true;
  if (/\brecesso\s+(de|do dia|a partir de|desde)\s+(o\s+dia\s+)?21(\/12)?\b/.test(t)) return true;
  if (/\brecesso\s+(de|a partir de|desde)\s+segunda\b/.test(t)) return true;
  if (/\b(recesso\s+)?(comeca|inicia|entramos|entra)\s+(em\s+recesso\s+)?(na|em|a partir de)\s+segunda\b/.test(t)) return true;
  if (/\bnao\s+(abre|abrimos|abrira|funciona|funcionamos|atende|atendemos)\s+(na\s+)?segunda\b/.test(t)) return true;
  if (/\bsegunda\b[^.?!]{0,30}\bnao\s+(abre|abrimos|funciona|funcionamos|atende|atendemos)\b/.test(t)) return true;
  return false;
}

// Guarda da precisão: a reply traz a formulação imprecisa do recesso?
// Devolve a violação ou null — sem depender de trava nem de histórico.
function recessPrecisionViolation(reply) {
  if (typeof reply !== 'string' || !reply) return null;
  return recessImpreciseInText(reply) ? 'aviso_recesso_impreciso' : null;
}

// Correção determinística de último recurso: o intervalo errado vira o
// certo na reply final; nenhuma outra palavra da frase é tocada.
function fixRecessPrecision(reply) {
  if (typeof reply !== 'string' || !reply) return reply;
  return reply
    .replace(/21\/12\/2026\s+a\s+03\/01\/2027/g, '22/12/2026 a 03/01/2027')
    .replace(/21\/12\s+a\s+03\/01/g, '22/12 a 03/01')
    .replace(/21 de dezembro\s+a\s+3 de janeiro/gi, '22 de dezembro a 3 de janeiro');
}

// Lembrete da guarda de precisão: entra na regeneração quando a reply
// traz a formulação antiga do recesso — mesmo sendo a primeira vez.
const RECESS_PRECISION_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior trouxe o recesso na formulação ERRADA. FATO DA LOJA: na SEGUNDA-FEIRA 21/12 a loja está ABERTA até as 18h; o recesso é de TERÇA-FEIRA 22/12 a 03/01; a volta é no dia 04/01. NUNCA escreva "(21/12 a 03/01)" nem diga que o recesso começa na segunda ou no dia 21. Reescreva situando com precisão: se a pessoa vem na segunda 21/12, avise que estaremos abertos até as 18h; se é de terça 22/12 em diante, é recesso até 03/01, com volta dia 04/01. Resposta CURTA, somente com o JSON do contrato, com a "reply" sem aspas duplas.';

// Guarda do aviso: o aviso já saiu nesta conversa (trava do sistema ou
// histórico) e a reply o traz de novo? Devolve a violação ou null.
function recessViolation(reply, context = {}) {
  if (!context.recessNoticeSent) return null;
  return recessNoticeInText(reply) ? 'aviso_recesso_repetido' : null;
}

// Corte determinístico de último recurso: remove da reply as frases que
// são o aviso de recesso, preservando o restante da mensagem (a coleta, o
// pedido, o fechamento). Frase, aqui, é o trecho até a pontuação final ou
// até um emoji. Se SOBRAR só o aviso, devolve null — quem chama decide o
// fechamento determinístico no lugar.
function stripRecessNotice(reply) {
  if (typeof reply !== 'string' || !reply) return null;
  const segments = reply.split(/(?<=[.!?…])\s+|(?<=\p{Extended_Pictographic})\s+/u);
  const kept = segments.filter(s => !recessNoticeInText(s));
  const out = kept.join(' ').replace(/\s+/g, ' ').trim();
  return out || null;
}

// Lembrete da guarda do aviso: entra na regeneração (mesmo ciclo de
// reparo das outras guardas) quando a reply repete o aviso de recesso.
const RECESS_REMINDER = 'LEMBRETE DO SISTEMA: você JÁ avisou do recesso nesta conversa (o contexto traz "aviso_recesso_dado=sim") e a resposta anterior repetiu o aviso. NÃO mencione o recesso de novo: nada de "recesso", "férias", das datas 21/12, 22/12, 03/01 ou 04/01, nem de quando a loja volta. Responda SOMENTE ao que a pessoa acabou de dizer, com calor, e siga a coleta (ou o encaminhamento) de onde ela estava. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.';

// ---------------------------------------------------------------------------
// Tom e tamanho (correções do Bruno, 19/12/2026, 22:04–22:05 — ainda a
// transcrição do Luiz): o estilo da ponte foi aprovado, mas duas coisas
// saem: a gíria "curte" e o comentário longo com enfeite sobre o
// produto antes da pergunta. A regra mora na regra 13 do prompt; aqui
// vão as redes determinísticas, no desenho das outras guardas:
//
// 1. slangViolation(reply): "curte"/"curtir" (e conjugações
//    inequívocas do verbo curtir) na reply é violação e regenera com
//    o SLANG_REMINDER ("prefere"/"gosta mais"). Conservador de
//    propósito: "curta/curto" (adjetivo — "manga curta", "resposta
//    curta") NÃO é o verbo e não dispara. O veto é SÓ a curte/curtir:
//    nenhuma outra palavra entra nesta lista sem ordem do Bruno.
//    Persistindo após a regeneração, o fixSlang troca a palavra na
//    reply final (curte→prefere, curtir→preferir...) — a gíria nunca
//    chega ao cliente.
// 2. lengthViolation(reply): a rede SUAVE contra turno escandaloso —
//    mais de 340 caracteres ou mais de 3 frases. Regenera com o
//    LENGTH_REMINDER pedindo o padrão da regra 13 (uma frase breve +
//    a pergunta). NÃO há corte determinístico: truncar texto no meio
//    é o defeito que a Fase 1 eliminou, e os comentários que o Bruno
//    mandou podar (~150–200 caracteres de enfeite) estão ABAIXO de
//    qualquer teto seguro — quem os corta é a regra do prompt,
//    provada pelas fixtures curtas da suíte. Persistindo, a reply
//    passa e o log registra (mesmo espírito do factViolation).
// Os blocos do SISTEMA (consentimento, tour) são anexados DEPOIS da
// geração e nunca passam por estas guardas — só o texto do modelo.
// ---------------------------------------------------------------------------
function slangViolation(reply) {
  if (typeof reply !== 'string' || !reply) return null;
  const t = foldText(reply);
  if (!t) return null;
  return /\b(curtir|curtindo|curtiu|curtia|curtiam|curte|curtes|curtem)\b/.test(t) ? 'tom_giria_curte' : null;
}

// Correção determinística de último recurso da gíria: troca as formas
// do verbo curtir pelas formas de preferir, preservando o resto da
// frase. ("curta/curto" ficam de fora de propósito — são adjetivo.)
function fixSlang(reply) {
  if (typeof reply !== 'string' || !reply) return reply;
  return reply
    .replace(/\bcurtindo\b/gi, 'preferindo')
    .replace(/\bcurtiu\b/gi, 'preferiu')
    .replace(/\bcurtia\b/gi, 'preferia')
    .replace(/\bcurtes\b/gi, 'prefere')
    .replace(/\bcurtem\b/gi, 'preferem')
    .replace(/\bcurte\b/gi, 'prefere')
    .replace(/\bcurtir\b/gi, 'preferir');
}

// Lembrete da guarda de tom: entra na regeneração quando a reply traz
// a gíria vetada pelo Bruno.
const SLANG_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior usou a gíria "curte/curtir", que é VETADA no atendimento desta loja (tom de alto padrão, sem gíria). Reescreva a mesma resposta trocando por "prefere" ou "gosta mais" (ex.: "que estilo você prefere?"), mantendo o restante igual e CURTO. Responda SOMENTE com o JSON do contrato, com a "reply" sem aspas duplas.';

// ---------------------------------------------------------------------------
// Vocabulário elegante (ordem do Bruno, 23/12/2026 00:59): extensão da
// guarda de tom — a regra mora na regra 14 do prompt; aqui vão as redes
// determinísticas dos ofensores OBJETIVOS, no mesmo desenho do
// slangViolation/fixSlang:
// - "a gente" (→ "nós"), " pra " (→ "para"), " pro " (→ "para o"),
//   "tá" (→ "está"), "cê" (→ "você") e frase começando com pronome
//   oblíquo ("Me conta" → "Conte-me") são violação e regeneram com o
//   FORMAL_REMINDER.
// - Conservador de propósito, como a guarda da gíria: a checagem é por
//   palavra inteira no texto dobrado ("prazo", "comprar", "você" não
//   disparam) e o pronome só no INÍCIO de frase (após início do texto,
//   pontuação final ou emoji) — o "me" no meio da frase não é o alvo.
// - Persistindo após a regeneração, o fixFormal corrige os casos
//   mecânicos seguros (pra/pro/pras/pros, tá, cê). "a gente" e o pronome
//   inicial NÃO têm troca mecânica segura (concordância e imperativo
//   mudam a frase) — nesses, quem corrige é a regeneração; se mesmo
//   assim persistir, a reply passa e o log registra (espírito das
//   demais guardas suaves).
// Os blocos do SISTEMA (consentimento, tour) seguem fora desta guarda,
// como nas demais: são anexados depois da geração.
// ---------------------------------------------------------------------------
function formalViolation(reply) {
  if (typeof reply !== 'string' || !reply) return null;
  const t = foldText(reply);
  if (t) {
    if (/\ba gente\b/.test(t)) return 'vocab_a_gente';
    if (/\bpra\b/.test(t)) return 'vocab_pra';
    if (/\bpro\b/.test(t)) return 'vocab_pro';
    if (/\bta\b/.test(t)) return 'vocab_ta';
    if (/\bce\b/.test(t)) return 'vocab_ce';
  }
  if (/(^|[.!?…]\s+|\p{Extended_Pictographic}\s+)(me|te)\s+\p{L}/iu.test(reply)) return 'vocab_pronome_inicio';
  return null;
}

// Correção determinística de último recurso dos ofensores mecânicos:
// contrações coloquiais viram a forma cheia, preservando o resto da
// frase. ("a gente" e o pronome inicial ficam de fora de propósito —
// ver o comentário da guarda.)
function fixFormal(reply) {
  if (typeof reply !== 'string' || !reply) return reply;
  return reply
    .replace(/\bpras\b/gi, 'para as')
    .replace(/\bpros\b/gi, 'para os')
    .replace(/\bpra\b/gi, 'para')
    .replace(/\bpro\b/gi, 'para o')
    // "tá"/"cê": o \b do JS é ASCII e não enxerga fronteira depois de
    // vogal acentuada — a troca usa início/espaço + pontuação/espaço.
    .replace(/(^|\s)tá(?=\s|$|[.!?…,;:])/gi, '$1está')
    .replace(/(^|\s)cê(?=\s|$|[.!?…,;:])/gi, '$1você');
}

// Lembrete da guarda de vocabulário: entra na regeneração quando a reply
// traz um dos ofensores objetivos da regra 14.
const FORMAL_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior usou vocabulário coloquial, VETADO no atendimento de alto padrão desta loja (regra 14): nada de "pra" (use "para"), "pro" (use "para o"), "a gente" (use "nós"), "tá" (use "está") ou "cê" (use "você"), e NUNCA comece uma frase com pronome oblíquo ("Me conta" vira "Conte-me"; "Me manda" vira "Envie-me"). Reescreva a mesma resposta com vocabulário elegante e cortês, mantendo o restante igual e CURTO. Responda SOMENTE com o JSON do contrato, com a "reply" sem aspas duplas.';

// Conta as frases da reply do mesmo jeito que o corte do aviso conta
// os trechos: fronteira é pontuação final ou emoji.
function countReplySentences(reply) {
  if (typeof reply !== 'string' || !reply) return 0;
  return reply
    .split(/(?<=[.!?…])\s+|(?<=\p{Extended_Pictographic})\s+/u)
    .filter(s => /\p{L}/u.test(s)).length;
}

// Guarda suave de tamanho: turno escandaloso (muito longo ou com
// frases demais) é violação e regenera uma vez com o LENGTH_REMINDER.
function lengthViolation(reply) {
  if (typeof reply !== 'string' || !reply) return null;
  if (reply.trim().length > 340) return 'resposta_longa';
  if (countReplySentences(reply) > 3) return 'resposta_longa';
  return null;
}

// Lembrete da guarda de tamanho: entra na regeneração quando o turno
// sai longo demais para o padrão curto da regra 13.
const LENGTH_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior ficou LONGA demais. O padrão desta loja é resposta CURTA: no máximo duas frases curtas — uma frase breve de acolhida ou comentário (SEM descrever nem enaltecer o produto) e a pergunta da vez. Reescreva enxuta, mantendo o calor e a pergunta, sem o enfeite. Responda SOMENTE com o JSON do contrato, com a "reply" sem aspas duplas.';

const FACT_REMINDER = violation => violation === 'fato_troca_peca_usada'
  ? 'LEMBRETE DO SISTEMA: a pessoa perguntou se a loja pega a peça usada dela na troca, e a resposta anterior desviou ou respondeu errado. FATO DA LOJA: a loja NÃO pega a peça usada do cliente — responda isso DIRETO, com clareza e simpatia (a "troca" é ela substituir o móvel atual por um novo, e a peça antiga não entra na negociação), sem deixar a consultora explicar nenhum jeito de pegar, sem prometer indicação de quem retire a peça e sem falar em desconto ou abatimento pela peça usada. Depois siga a coleta normalmente. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.'
  : 'LEMBRETE DO SISTEMA: a pessoa perguntou se a loja entrega em fazenda, e a resposta anterior desviou ou respondeu errado. FATO DA LOJA: SIM, a loja entrega em fazenda — responda SIM, direto e com naturalidade, sem desviar a pergunta para a consultora confirmar e sem inventar condição nenhuma (nada de frete, distância ou prazo: o detalhe logístico concreto é combinado depois com a consultora). Depois siga a coleta normalmente. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.';

function buildContextNote(state, event, history) {
  const flags = [];
  flags.push(`has_media=${event.has_media ? 'true' : 'false'}`);
  flags.push(`project_described=${state?.collected?.project_described ? 'true' : 'false'}`);
  flags.push(`foto_ou_projeto_recebido=${hasMediaOrProject(state, event, history) ? 'sim' : 'nao'}`);
  // Áudio deste turno (determinístico, do adaptador): sem transcrição, o
  // sinal liga a regra 11 do prompt (pedir por escrito, sem travar o
  // funil); COM transcrição (event.audio_transcribed, da flag
  // BRIDGE_AUDIO_IN), o segundo sinal avisa que a mensagem do histórico É
  // a fala do cliente transcrita — a agente a trata como texto escrito.
  flags.push(`audio_recebido=${event.has_audio ? 'sim' : 'nao'}`);
  flags.push(`audio_transcrito=${event.audio_transcribed ? 'sim' : 'nao'}`);
  flags.push(`cliente_prefere_audio=${state?.collected?.prefers_audio ? 'sim' : 'nao'}`);
  // Anti-repetição e válvula (determinístico): o que JÁ foi coletado, quantas
  // vezes foto/projeto já foi pedido/recusado e se a válvula está aberta.
  const filled = filledFields(state?.collected);
  flags.push(`campos_coletados=${filled.length ? filled.join('|') : 'nenhum'}`);
  // Perguntas já feitas (v2, 18/12/2026): quantas vezes a agente já
  // perguntou cada campo AINDA sem resposta. Sem este sinal, o modelo não
  // tinha como saber que já perguntou a cidade 3 vezes — o contexto antigo
  // só dizia o que já foi COLETADO.
  const asked = countAskedQuestions(history);
  const askedList = FIELD_QUESTION_PATTERNS
    .map(([field]) => field)
    .filter(field => !filled.includes(field) && (asked[field] || 0) > 0)
    .map(field => `${field}:${asked[field]}`);
  flags.push(`perguntas_feitas=${askedList.length ? askedList.join('|') : 'nenhuma'}`);
  // Aviso de recesso (19/12/2026): o aviso já saiu nesta conversa? Vale a
  // trava persistida OU o histórico (conversa anterior a esta correção já
  // pode ter o aviso numa resposta passada). É o sinal que liga a regra
  // "avise uma única vez" do prompt — e a guarda recessViolation é a rede.
  const recessNoticeGiven = Boolean(state?.collected?.recess_notice_sent_at)
    || (Array.isArray(history) && history.some(m => m && m.role === 'assistant' && recessNoticeInText(m.text)));
  flags.push(`aviso_recesso_dado=${recessNoticeGiven ? 'sim' : 'nao'}`);
  flags.push(`pedidos_foto_projeto=${state?.collected?.media_asks || 0}`);
  flags.push(`recusas_foto_projeto=${state?.collected?.media_refusals || 0}`);
  flags.push(`valvula_escape=${state?.collected?.direct_handoff ? 'sim' : 'nao'}`);
  if (event.channel === 'instagram') {
    flags.push(`whatsapp_coletado=${normalizePhoneBR(state?.collected?.phone) ? 'sim' : 'nao'}`);
  }
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  flags.push(`data_hoje=${today}`);
  if (event.profile_name) flags.push(`nome_no_perfil=${event.profile_name}`);
  // Identidade da loja (determinístico, da conta receptora — ver
  // storeIdentityFor): a agente atende como equipe DESTA loja.
  const store = storeIdentityFor(event);
  if (store) flags.push(`loja_atendimento=${store.name}`);
  return `[contexto do sistema: ${flags.join(', ')}; canal=${event.channel}]`;
}

// Lembrete de sistema das tentativas de reparo (2ª em diante): a falha
// anthropic_invalid_output pode ser DETERMINÍSTICA para um mesmo histórico
// (JSON truncado, aspas sem escape dentro do reply, resposta em texto puro) —
// repetir a chamada idêntica não destrava. O lembrete pede só o JSON do
// contrato, com o reply curto e sem aspas duplas, sem tocar no prompt
// principal nem nas regras de atendimento.
const REPAIR_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior NÃO veio no formato exigido. Responda SOMENTE com o objeto JSON do contrato, sem nenhum texto fora dele e sem blocos de código: {"reply": "...", "collected": {...}, "ready": false}. A "reply" deve ser CURTA (uma ou duas frases) e NÃO pode conter aspas duplas — se precisar citar algo, use aspas simples.';

// Devolve { text, stopReason }: o stop_reason da Anthropic é o sinal
// DETERMINÍSTICO de truncamento ('max_tokens') — sem ele, uma resposta
// cortada no meio da frase era indistinguível de uma completa e o
// salvamento a mandava ao cliente como se estivesse inteira (item 2 da
// Fase 1, 18/12/2026: "…só falta u" e "…a consultora precisa" foram
// ENVIADAS a clientes reais).
async function fetchClaudeText(config, messages, fetchImpl, repair, maxTokens = 600) {
  const response = await fetchImpl(ANTHROPIC_URL, {
    method: 'POST',
    headers: {
      'x-api-key': config.key,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: maxTokens,
      system: repair
        ? [{ type: 'text', text: SYSTEM_PROMPT }, { type: 'text', text: typeof repair === 'string' ? repair : REPAIR_REMINDER }]
        : SYSTEM_PROMPT,
      messages,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Object.assign(new Error('anthropic_error_' + response.status), { code: 'anthropic_error' });
  const data = await response.json();
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  return { text, stopReason: typeof data.stop_reason === 'string' ? data.stop_reason : null };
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

async function requestClaude(config, messages, fetchImpl, repair = false, maxTokens = 600) {
  const { text, stopReason } = await fetchClaudeText(config, messages, fetchImpl, repair, maxTokens);
  const parsed = parseClaudeJson(text);
  if (!parsed) {
    // O texto bruto acompanha o erro SÓ em memória (propriedade interna,
    // nunca logada e nunca incluída na message): é a matéria-prima do
    // salvamento em callClaude.
    throw Object.assign(new Error('anthropic_invalid_output'), { code: 'anthropic_invalid_output', outputText: text, stopReason });
  }
  return { parsed, stopReason };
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

// Uma reply só está COMPLETA se termina com pontuação final ou emoji.
// É a trava do item 2 da Fase 1: o salvamento extraía o "reply" parcial de
// um JSON truncado e o devolvia como resposta válida — frase cortada no
// meio ("…só falta u") ia para o cliente como se estivesse inteira. Reply
// extraída sem terminação completa é DESCARTADA, sem exceção.
function endsComplete(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/[.!?…]$/.test(t)) return true;
  const chars = [...t];
  return /\p{Extended_Pictographic}/u.test(chars[chars.length - 1] || '');
}

// Fechamento determinístico do truncamento: quando nem as tentativas nem o
// salvamento produzem uma resposta completa, o cliente recebe esta frase
// curta, completa e sem pergunta nenhuma (não interage com a guarda
// anti-repetição nem promete nada) — silêncio ou frase cortada, nunca.
const TRUNCATION_FALLBACK_REPLY = 'Obrigado pela mensagem! Só um momento, que já continuo o seu atendimento por aqui 😊';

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
  if (!endsComplete(reply)) return null;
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
  if (!t.includes('{') && looksLikeServiceReply(t) && endsComplete(t)) {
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

// Lembrete da guarda anti-repetição: a reply reperguntou um campo já
// coletado ou insistiu em foto/projeto com o pedido bloqueado. A regeneração
// é UMA (a tentativa seguinte); persistindo a violação, quem decide é o
// processEvent (no handoff pela válvula, a reply é substituída pela
// determinística — o cliente nunca recebe a pergunta repetida).
const ANTI_REPEAT_REMINDER = violation => `LEMBRETE DO SISTEMA: a resposta anterior repetiu uma pergunta sobre algo que o cliente JÁ respondeu nesta conversa, ou insistiu num pedido que não pode mais ser feito (${violation}). NÃO pergunte de novo nada que esteja em "campos_coletados" no contexto do sistema. NÃO peça foto/projeto se "valvula_escape" estiver "sim", se "foto_ou_projeto_recebido" estiver "sim" ou se "pedidos_foto_projeto" já for 2. E NÃO repita a última pergunta que você já fez e a pessoa ainda não respondeu (veja "perguntas_feitas" no contexto): se ela respondeu falando de outra coisa, reconheça o que ela disse e avance para outro ponto que falta — ou simplesmente acolha e aguarde, sem mandar a mesma pergunta de novo. Reaja ao que a pessoa acabou de dizer e avance para o que falta — ou, se a válvula estiver aberta, encerre avisando que vai passar para a consultora agora e marque "ready": true. Responda SOMENTE com o JSON do contrato, com a "reply" curta e sem aspas duplas.`;

// Lembrete do truncamento (item 2 da Fase 1): a tentativa anterior foi
// CORTADA pelo limite de saída (stop_reason=max_tokens). O retry pede a
// reply bem curta e roda com orçamento maior (600 → 1000 tokens).
const TRUNCATION_REMINDER = 'LEMBRETE DO SISTEMA: a resposta anterior foi CORTADA no meio pelo limite de tamanho da saída. Responda de novo, SOMENTE com o JSON do contrato, com a "reply" BEM curta (uma frase, no máximo duas) e completa, sem aspas duplas.';

async function callClaude(config, history, state, event, fetchImpl = fetch, options = {}) {
  const messages = history.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text }));
  messages.push({ role: 'user', content: buildContextNote(state, event, history) + '\n' + (event.text || '') });
  // Até 3 tentativas no total: a 1ª é a chamada normal; da 2ª em diante entra
  // o lembrete de reparo no sistema (o retry idêntico do PR #280 não bastou:
  // em 17/12/2026, no WhatsApp, TODAS as chamadas falharam de um ponto da
  // conversa em diante). Erros que não são de formato (HTTP, timeout) seguem
  // o fluxo de sempre: propagam na hora, sem retry. A guarda anti-repetição
  // (options.guard) usa o mesmo ciclo: violação consome uma tentativa e a
  // seguinte regenera com o lembrete específico.
  const attemptTexts = [];
  let reminder = null;
  let maxTokens = 600;
  for (let attempt = 1; attempt <= 3; attempt++) {
    let outcome;
    try {
      outcome = await requestClaude(config, messages, fetchImpl, reminder, maxTokens);
    } catch (err) {
      if (err?.code !== 'anthropic_invalid_output') throw err;
      attemptTexts.push(typeof err.outputText === 'string' ? err.outputText : '');
      // Truncamento é erro PRÓPRIO (não é "formato"): a próxima tentativa
      // ganha orçamento maior e o lembrete de reply curta.
      if (err.stopReason === 'max_tokens') {
        maxTokens = 1000;
        reminder = REPAIR_REMINDER + '\n' + TRUNCATION_REMINDER;
      } else {
        reminder = REPAIR_REMINDER;
      }
      continue;
    }
    const { parsed, stopReason } = outcome;
    // JSON parseável mas gerado sob truncamento, com a reply sem terminação
    // completa: é frase cortada disfarçada — trata como saída inválida.
    if (stopReason === 'max_tokens' && !endsComplete(parsed.reply)) {
      attemptTexts.push('');
      maxTokens = 1000;
      reminder = REPAIR_REMINDER + '\n' + TRUNCATION_REMINDER;
      continue;
    }
    if (typeof options.guard === 'function') {
      const violation = options.guard(parsed);
      if (violation && attempt < 3) {
        // Violação de identidade da loja regenera com o lembrete específico
        // dela (options.storeReminder); violação de fato da loja, com o
        // dela (options.factReminder); as demais, com o da anti-repetição.
        let specific;
        if (typeof violation === 'string' && violation.startsWith('loja_errada') && typeof options.storeReminder === 'function') {
          specific = options.storeReminder(violation);
        } else if (typeof violation === 'string' && violation.startsWith('fato_') && typeof options.factReminder === 'function') {
          specific = options.factReminder(violation);
        } else if (typeof violation === 'string' && violation.startsWith('tour_') && typeof options.tourReminder === 'function') {
          specific = options.tourReminder(violation);
        } else if (violation === 'aviso_recesso_repetido' && typeof options.recessReminder === 'function') {
          specific = options.recessReminder(violation);
        } else if (violation === 'aviso_recesso_impreciso' && typeof options.recessPrecisionReminder === 'function') {
          specific = options.recessPrecisionReminder(violation);
        } else if ((violation === 'tom_giria_curte' || violation === 'resposta_longa' || (typeof violation === 'string' && violation.startsWith('vocab_'))) && typeof options.toneReminder === 'function') {
          specific = options.toneReminder(violation);
        } else {
          specific = ANTI_REPEAT_REMINDER(violation);
        }
        reminder = REPAIR_REMINDER + '\n' + specific;
        continue;
      }
      if (violation) console.error('anthropic_repetition_guard', violation);
    }
    return parsed;
  }
  // Nem com reparo veio JSON válido: tenta salvar uma resposta dos textos
  // das tentativas (da última para a primeira) antes de descartar a vez.
  for (let i = attemptTexts.length - 1; i >= 0; i--) {
    const salvaged = salvageClaudeOutput(attemptTexts[i]);
    if (salvaged) return salvaged;
  }
  const lastText = attemptTexts[attemptTexts.length - 1] || '';
  console.error(`anthropic_output_shape len=${lastText.length} class=${classifyOutputShape(lastText)}`);
  // Último recurso (item 2 da Fase 1): NADA de frase cortada nem de
  // silêncio — o cliente recebe o fechamento determinístico, curto e
  // completo. O collected volta vazio (o estado fica inalterado) e quem
  // decide o ready é o cálculo determinístico de sempre (isReady).
  if (attemptTexts.length) {
    console.error('anthropic_truncation_fallback');
    return { reply: TRUNCATION_FALLBACK_REPLY, collected: {}, ready: false, salvaged: true };
  }
  throw Object.assign(new Error('anthropic_invalid_output'), { code: 'anthropic_invalid_output' });
}

function isReady(collected, event) {
  if (!collected) return false;
  // Válvula de escape (determinística, ordem urgente do Bruno em 17/12/2026):
  // o cliente pediu a consultora/atendente, recusou o material, ameaçou
  // desistir ou o limite de insistência estourou → encaminha com o que já
  // foi coletado, MESMO sem projeto/foto. O mínimo é o nome (exigência do
  // contrato de ingest do CRM); no Direct, a válvula também dispensa o
  // WhatsApp coletado — a consultora recebe o contato do Direct no card e a
  // nota no resumo avisa a situação. Travar esse cliente seria repetir o
  // loop do caso Carlos.
  if (collected.direct_handoff) return Boolean(collected.name);
  const hasCore = Boolean(collected.name && collected.city && collected.product_interest);
  const hasProof = Boolean(collected.project_described || collected.media_received || event.has_media);
  if (!hasCore || !hasProof) return false;
  // Direct (decisão do Bruno, 17/12/2026): sem um WhatsApp coletado e válido,
  // NÃO encaminha — a consultora continua o atendimento pelo WhatsApp.
  // No canal whatsapp nada muda: o número é o próprio canal.
  if (event.channel === 'instagram' && !normalizePhoneBR(collected.phone)) return false;
  return true;
}

function buildLeadPayload(event, collected) {
  const isTest = Boolean(event.is_test);
  // Contrato de homologacao do CRM: lead de teste exige external_event_id
  // comecando com "test-" e nome do contato prefixado com "[TESTE MUSE]".
  const eventId = (isTest
    ? `test-bridge-${event.channel}-${event.external_conversation_id}`
    : `bridge-${event.channel}-${event.external_conversation_id}`).slice(0, 160);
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
  // Nota da válvula de escape: o contrato 1.0 do CRM só aceita as chaves
  // atuais de qualification (normalizePayload é whitelist) — a nota vai no
  // texto do summary, que a consultora lê no card.
  if (collected.handoff_note) {
    qualification.summary = `${qualification.summary} Atendimento direto: ${collected.handoff_note}.`;
  }
  // Loja real do atendimento no summary do card (identidade determinística
  // da conta receptora): routing.store_id segue 'casa_bonita' pelo contrato
  // 1.0, mas a consultora precisa ver em qual loja a conversa aconteceu.
  const store = storeIdentityFor(event);
  if (store) {
    qualification.summary = `Loja do atendimento: ${store.name}. ${qualification.summary}`;
  }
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
    // Sem consultant: o CRM aplica o rodízio Aline → Juliana → Grasiele.
    // Exceção (regra do Bruno, 26/12/2026): telefone da frente de
    // visitantes de Porto Rico fixa a Aline — ver lib/porto-rico-routing.cjs.
    routing: portoRicoRouting.routingForPhone(phone),
    handoff: { status: 'ready_for_human' },
    attachments: [],
  };
}

// ---------------------------------------------------------------------------
// Orquestração da conversa (usada pelo endpoint /api/muse-bridge e pelos
// adaptadores de canal): carrega/cria a conversa no Supabase, anexa as
// mensagens, chama a Muse e, ao qualificar, ingere o card no CRM.
// ---------------------------------------------------------------------------
const integration = require('./muse-integration.cjs');
const replyDelay = require('./reply-delay.cjs');

const CONV_TABLE = 'crm_bridge_conversations';
const MSG_TABLE = 'crm_bridge_messages';

async function loadConversation(config, event) {
  const rows = await integration.rest(config, integration.query(CONV_TABLE, {
    select: 'id,collected,status,lead_id',
    channel: 'eq.' + event.channel,
    external_conversation_id: 'eq.' + event.external_conversation_id,
    limit: '1',
  }));
  return rows?.[0] || null;
}

async function createConversation(config, event) {
  const rows = await integration.rest(config, CONV_TABLE, {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      channel: event.channel,
      channel_account_id: event.channel_account_id,
      external_contact_id: event.external_contact_id,
      external_conversation_id: event.external_conversation_id,
      collected: {},
      status: 'collecting',
      is_test: Boolean(event.is_test),
    }),
  });
  return rows?.[0] || null;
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
//          external_conversation_id, text, has_media, has_audio,
//          project_described, phone, is_test }
// Retorna { reply, ready, lead_id, consultant?, duplicate?,
// already_handed_off?, handoff?, reply_audio?, client_name? } — reply_audio=true diz
// ao adaptador que ESTA reply pode sair como nota de voz (Parte 2 do
// áudio bidirecional; a flag BRIDGE_AUDIO_OUT decide no adaptador).
// handoff só vem num handoff novo
// concluído (não no atalho de conversa já entregue).
async function processEvent(config, event, options = {}) {
  // Relógio injetável (testes): os adaptadores chamam sem options e vale o
  // relógio real; a janela do tour no recesso é avaliada contra este now.
  const now = options.now !== undefined ? new Date(options.now) : new Date();
  let conversation = await loadConversation(config, event);
  if (!conversation) conversation = await createConversation(config, event);
  if (!conversation?.id) throw new Error('conversation_unavailable');
  if (conversation.status === 'handed_off') {
    // SIM tardio do consentimento (18/12/2026): a conversa já foi entregue
    // e a ponte não responde mais nada — mas, se a pergunta de opt-in foi
    // feita no encaminhamento e o cliente responde com um SIM curto e
    // inequívoco, o consentimento é registrado no collected da conversa
    // (data/hora; a origem — canal e loja — já está em consent_channel/
    // consent_store, gravada quando a pergunta saiu). A mensagem dele
    // entra no histórico para a consultora ver a resposta no contexto.
    // NÃO, outra conversa ou silêncio: nada é gravado, nada é insistido.
    // Falha ao gravar nunca quebra o atendimento (que já terminou): vira
    // log e o retorno é o de sempre.
    const priorCollected = conversation.collected || {};
    if (priorCollected.consent_asked_at && !priorCollected.consent_granted_at
      && event.text && isConsentAffirmative(event.text)) {
      try {
        await appendMessage(config, conversation.id, 'user', event.text);
        await saveState(config, conversation.id, {
          collected: { ...priorCollected, consent_granted_at: new Date().toISOString() },
        });
        console.error('bridge_consent_granted', 'conversation=' + conversation.id);
        return { reply: null, ready: true, lead_id: conversation.lead_id, already_handed_off: true, consent_recorded: true };
      } catch (error) {
        console.error('bridge_consent_record_failed', String(error?.code || error?.message || 'consent_failed').slice(0, 120));
      }
    }
    return { reply: null, ready: true, lead_id: conversation.lead_id, already_handed_off: true };
  }

  const history = await loadHistory(config, conversation.id);
  // Turno sem texto: foto do ambiente vira MEDIA_PLACEHOLDER e áudio de voz
  // vira AUDIO_PLACEHOLDER — o turno NUNCA é descartado (antes, um áudio
  // caía como mensagem vazia e a conversa morria em silêncio). Áudio COM
  // transcrição (Parte 1 do áudio bidirecional): o turno entra como
  // "[áudio do cliente] <transcrição>" — o histórico registra que a fala
  // veio de áudio E guarda a transcrição, e a coleta lê o conteúdo.
  await appendMessage(config, conversation.id, 'user',
    event.audio_transcribed && event.text
      ? AUDIO_PLACEHOLDER + ' ' + event.text
      : (event.text || (event.has_audio ? AUDIO_PLACEHOLDER : MEDIA_PLACEHOLDER)));

  const anthropic = bridgeConfig();
  const state = { collected: conversation.collected || {} };
  // Nome do perfil (WhatsApp/Instagram): regra do Bruno — usar esse nome e só
  // perguntar se ele não existir. Semeia o collected sem sobrescrever o que a
  // conversa já confirmou.
  if (event.profile_name && !state.collected.name) {
    state.collected = { ...state.collected, name: String(event.profile_name).slice(0, 120) };
  }
  // Preferência por áudio (Parte 2 do áudio bidirecional) — ESPELHO
  // ESTRITO POR TURNO (regra do Bruno, 24/12/2026): o canal da ÚLTIMA
  // mensagem do cliente decide ESTA resposta. Turno de áudio (o
  // adaptador sinalizou has_audio, com ou sem transcrição) →
  // prefers_audio true; turno de escrita (ou foto/projeto sem áudio) →
  // false. A marca NÃO gruda mais: quem mandou áudio num turno e
  // escreveu no seguinte recebe escrita, e vice-versa. Sem transcrição,
  // a reply é o pedido para escrever — e também segue o espelho do
  // turno. Escrita SÓ do sistema, a partir do sinal do adaptador — o
  // JSON do modelo nunca a cria nem a apaga (proteção AUDIO_FIELDS
  // abaixo).
  state.collected = { ...state.collected, prefers_audio: Boolean(event.audio_transcribed || event.has_audio) };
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
  // --- Válvula de escape, limite de insistência e anti-repetição -----------
  // (determinístico, correção urgente de 17/12/2026 — caso Carlos). Tudo é
  // calculado pelo SISTEMA a partir do texto e do histórico, ANTES da
  // chamada ao modelo, e semeado no estado: o contexto avisa a agente
  // (campos_coletados, pedidos_foto_projeto, valvula_escape) e o isReady
  // decide o encaminhamento sem depender do JSON que o modelo devolver.
  const hasProofNow = hasMediaOrProject(state, event, history);
  const signals = detectClientSignals(event.text);
  const mediaAsks = Math.max(countMediaAsks(history), Number(state.collected.media_asks) || 0);
  const mediaRefusals = Math.max(countMediaRefusals(history), Number(state.collected.media_refusals) || 0)
    + (signals.refuses_media ? 1 : 0);
  state.collected = { ...state.collected, media_asks: mediaAsks, media_refusals: mediaRefusals };
  // Prazo coloquial ("pra amanhã", "pro natal", "essa semana") e tipo de
  // projeto dito com todas as letras ("projeto novo", "quero trocar") viram
  // campo preenchido, como o telefone: a agente não repergunta o que o
  // cliente já respondeu.
  const timingSeed = extractPurchaseTiming(event.text);
  if (timingSeed && !state.collected.purchase_timing) {
    state.collected = { ...state.collected, purchase_timing: timingSeed };
  }
  const typeSeed = extractProjectType(event.text);
  if (typeSeed && !state.collected.project_type) {
    state.collected = { ...state.collected, project_type: typeSeed };
  }
  // A válvula abre (sempre SEM projeto/foto) quando:
  // (a) sinal explícito NESTA mensagem — pediu consultora/atendente humano,
  //     recusou enviar o material ou ameaçou desistir/bloquear/outro lugar;
  // (b) limite de insistência — 2 recusas acumuladas, ou 2 pedidos de
  //     foto/projeto já feitos e o cliente respondeu de novo sem enviar.
  let handoffNote = null;
  if (!hasProofNow && signals.any) {
    handoffNote = 'sem projeto/foto — cliente pediu atendimento direto';
  } else if (!hasProofNow && (mediaRefusals >= 2 || mediaAsks >= 2)) {
    handoffNote = 'sem projeto/foto — cliente não enviou o material (limite de insistência)';
  }
  if (handoffNote) {
    state.collected = { ...state.collected, direct_handoff: true, handoff_note: handoffNote };
  }
  const guardContext = {
    mediaReceived: hasProofNow,
    valve: Boolean(state.collected.direct_handoff),
    mediaAsks,
    // Anti-repetição v2: retrato das perguntas já feitas, calculado do
    // histórico ANTES deste turno (a mensagem atual do cliente já entrou no
    // banco, mas não no array `history` carregado acima — mesmo retrato que
    // alimenta mediaAsks/mediaRefusals).
    askedQuestions: countAskedQuestions(history),
    lastAskedField: lastAskedField(history),
    // Aviso de recesso (19/12/2026): a trava persistida OU qualquer
    // resposta anterior da agente no histórico que já seja o aviso —
    // conversa em andamento quando a correção entrou nasce travada.
    recessNoticeSent: Boolean(state.collected.recess_notice_sent_at)
      || history.some(m => m && m.role === 'assistant' && recessNoticeInText(m.text)),
  };
  // Identidade da loja desta conversa (determinístico, da conta receptora):
  // alimenta a guarda e as correções pós-chamada abaixo.
  const store = storeIdentityFor(event);
  const guard = parsed => {
    // Null/vazio do modelo não "despreenche" um campo que o sistema já tem:
    // a guarda avalia a reply contra o estado real da conversa.
    const parsedCollected = {};
    for (const [k, v] of Object.entries(parsed?.collected || {})) {
      if (v !== null && v !== undefined && v !== '') parsedCollected[k] = v;
    }
    const merged = { ...state.collected, ...parsedCollected };
    return repetitionViolation(parsed?.reply, merged, guardContext)
      || storeViolation(parsed?.reply, store)
      || factViolation(parsed?.reply, event.text)
      || tourAccessViolation(parsed?.reply, event.text, recessTourActive(now))
      || recessPrecisionViolation(parsed?.reply)
      || recessViolation(parsed?.reply, guardContext)
      || slangViolation(parsed?.reply)
      || formalViolation(parsed?.reply)
      || lengthViolation(parsed?.reply);
  };
  // Turno de áudio SEM transcrição: para o MODELO, o texto da vez é o
  // marcador de áudio (o evento original segue com text vazio para os
  // extratores determinísticos acima — nenhum sinal da válvula,
  // telefone, prazo ou tipo de projeto pode nascer de um áudio que
  // ninguém ouviu). COM transcrição (event.audio_transcribed), o texto
  // do evento É a fala do cliente transcrita pelo adaptador: modelo e
  // extratores a enxergam como mensagem escrita, que é exatamente o
  // desenho da Parte 1 do áudio bidirecional (23/12/2026).
  const modelEvent = event.has_audio && !event.text ? { ...event, text: AUDIO_PLACEHOLDER } : event;
  const result = await callClaude(anthropic, history, state, modelEvent, fetch, {
    guard,
    storeReminder: violation => STORE_REMINDER(store, violation),
    factReminder: violation => FACT_REMINDER(violation),
    tourReminder: violation => TOUR_REMINDER(violation),
    recessReminder: () => RECESS_REMINDER,
    recessPrecisionReminder: () => RECESS_PRECISION_REMINDER,
    toneReminder: violation => (violation === 'tom_giria_curte'
      ? SLANG_REMINDER
      : (typeof violation === 'string' && violation.startsWith('vocab_') ? FORMAL_REMINDER : LENGTH_REMINDER)),
  });

  const collected = { ...state.collected, ...(result.collected || {}) };
  if (event.project_described) collected.project_described = true;
  if (state.collected.media_received) collected.media_received = true;
  // Campos de consentimento são escritos SÓ pelo sistema (a pergunta no
  // turno do handoff, abaixo, e o SIM no ramo handed_off): o JSON do
  // modelo nunca os cria, altera ou apaga — o valor que vale é o do
  // estado persistido, como o telefone e os fatos da válvula.
  for (const key of CONSENT_FIELDS) {
    if (state.collected[key] !== undefined) collected[key] = state.collected[key];
    else delete collected[key];
  }
  // tour_sent_at também é escrito SÓ pelo sistema (o anexo do link do
  // tour, abaixo): mesma proteção dos campos de consentimento.
  for (const key of TOUR_FIELDS) {
    if (state.collected[key] !== undefined) collected[key] = state.collected[key];
    else delete collected[key];
  }
  // recess_notice_sent_at também é escrito SÓ pelo sistema (a trava do
  // aviso de recesso, abaixo): mesma proteção dos campos de consentimento.
  for (const key of RECESS_NOTICE_FIELDS) {
    if (state.collected[key] !== undefined) collected[key] = state.collected[key];
    else delete collected[key];
  }
  // prefers_audio também é escrito SÓ pelo sistema (espelho estrito do
  // canal do turno atual, semeado acima a partir do sinal do adaptador):
  // mesma proteção.
  for (const key of AUDIO_FIELDS) {
    if (state.collected[key] !== undefined) collected[key] = state.collected[key];
    else delete collected[key];
  }
  // resume_sent_at/resume_missing também são escritos SÓ pelo sistema
  // (a trava da retomada, gravada pelo varredor): mesma proteção.
  for (const key of RESUME_FIELDS) {
    if (state.collected[key] !== undefined) collected[key] = state.collected[key];
    else delete collected[key];
  }
  // Fatos determinísticos da válvula e dos contadores: o JSON do modelo não
  // apaga nem altera o que o sistema calculou (mesma lógica do telefone).
  collected.media_asks = mediaAsks + (mediaAskInText(result.reply) ? 1 : 0);
  collected.media_refusals = mediaRefusals;
  if (state.collected.direct_handoff) {
    collected.direct_handoff = true;
    collected.handoff_note = state.collected.handoff_note;
  }
  // Telefone coletado é fato cumulativo do sistema: um "phone": null (ou um
  // formato solto) devolvido pelo modelo não apaga um número válido já
  // ancorado, e o estado persiste sempre a forma normalizada (só dígitos,
  // com 55).
  const anchoredPhone = normalizePhoneBR(collected.phone)
    || normalizePhoneBR(state.collected.phone)
    || extractPhoneBR(event.text);
  if (anchoredPhone) collected.phone = anchoredPhone;
  // Prazo e tipo de projeto semeados pelo sistema também são cumulativos:
  // um null do modelo não apaga o que o cliente já respondeu com todas as
  // letras (a mesma proteção do telefone, acima).
  if (state.collected.purchase_timing && !collected.purchase_timing) collected.purchase_timing = state.collected.purchase_timing;
  if (state.collected.project_type && !collected.project_type) collected.project_type = state.collected.project_type;
  const ready = isReady(collected, event);
  let reply = result.reply;
  // Áudio bidirecional (Parte 2): a reply só pode sair como nota de voz
  // se for o texto DO MODELO deste turno — reply substituída por um
  // fechamento determinístico do sistema, ou com bloco do sistema
  // anexado (tour/consentimento), sai em TEXTO. As duas marcas abaixo
  // alimentam a decisão reply_audio, ao final.
  let replyFromSystem = Boolean(result.salvaged);
  let systemBlockAppended = false;
  // Identidade da loja: se, mesmo após a regeneração da guarda, a reply
  // ainda nomeia a loja errada, o sistema corrige — no handoff, com o
  // fechamento determinístico em nome da loja certa; na conversa em
  // andamento, trocando o nome errado pelo certo no texto.
  if (storeViolation(reply, store)) {
    if (ready) replyFromSystem = true;
    reply = ready ? storeClosingReply(collected, store) : fixStoreNames(reply, store);
  }
  // Precisão do recesso (19/12/2026): se, mesmo após a regeneração da
  // guarda, a reply ainda traz a formulação antiga "(21/12 a 03/01)",
  // o sistema corrige o intervalo na reply final — a segunda 21/12
  // aberta até as 18h nunca é dada como dia fechado ao cliente.
  if (recessImpreciseInText(reply)) {
    reply = fixRecessPrecision(reply);
  }
  // Tom (19/12/2026): se a gíria vetada sobreviveu à regeneração, a
  // palavra é trocada na reply final — "curte" nunca chega ao cliente.
  if (slangViolation(reply)) {
    reply = fixSlang(reply);
  }
  // Vocabulário elegante (23/12/2026): se um ofensor mecânico sobreviveu
  // à regeneração, a forma cheia entra na reply final — a contração
  // coloquial nunca chega ao cliente.
  if (formalViolation(reply)) {
    reply = fixFormal(reply);
  }
  // Aviso de recesso (19/12/2026): se, mesmo após a regeneração da
  // guarda, a reply repete o aviso que já saiu nesta conversa, o sistema
  // CORTA as frases do aviso e preserva o resto da mensagem. Se a reply
  // era SÓ o aviso, entra o fechamento determinístico (no handoff) ou o
  // aceno neutro (na coleta) — o cliente nunca recebe o aviso 2 vezes.
  if (guardContext.recessNoticeSent && recessNoticeInText(reply)) {
    const stripped = stripRecessNotice(reply);
    if (!stripped) replyFromSystem = true;
    reply = stripped
      || (ready ? storeClosingReply(collected, store) : TRUNCATION_FALLBACK_REPLY);
  }
  if (ready && collected.direct_handoff && repetitionViolation(reply, collected, guardContext)) {
    // Handoff pela válvula com a reply ainda pedindo foto/projeto ou
    // reperguntando campo coletado (mesmo após a regeneração da guarda):
    // o cliente recebe o fechamento determinístico — nunca um novo pedido
    // no turno do encaminhamento.
    replyFromSystem = true;
    reply = valveClosingReply(collected);
  }
  // Link do tour no recesso (ordem do Bruno, 19/12/2026): bloco fixo
  // anexado pelo SISTEMA, UMA vez por conversa (trava: tour_sent_at do
  // estado persistido), num momento natural — no turno do encaminhamento
  // (normal ou pela válvula: a válvula segue intacta, o bloco é um
  // convite, não uma pergunta de coleta), no turno em que o cliente
  // demonstra interesse em ver a loja/produtos ou no turno em que ele
  // PEDE o acesso/link (asksTourAccess, correção de 26/12/2026) — o
  // que vier primeiro.
  // Entra ANTES da pergunta de consentimento, que continua sendo a
  // última linha do atendimento. Fora da janela do recesso, nada muda.
  // Não bloqueia nem atrasa o card: a ingestão abaixo segue neste turno.
  if (recessTourActive(now) && !state.collected.tour_sent_at
    && (ready || showsTourInterest(event.text) || asksTourAccess(event.text))) {
    reply = reply + '\n\n' + TOUR_BLOCK;
    collected.tour_sent_at = now.toISOString();
    systemBlockAppended = true;
  }
  // Pergunta de consentimento (opt-in de marketing, 18/12/2026): última
  // linha do atendimento, anexada pelo SISTEMA à reply do encaminhamento
  // NORMAL — uma única vez (consent_asked_at do estado persistido é a
  // trava; o handoff deste turno encerra a conversa). NÃO entra na
  // válvula de escape: quem pediu a consultora, recusou o material ou
  // desistiu é encaminhado sem pergunta nenhuma. E NÃO bloqueia nem
  // atrasa o card: a ingestão abaixo segue o fluxo de sempre, neste
  // mesmo turno — o SIM, se vier depois, é registrado no ramo
  // handed_off de processEvent.
  if (ready && !collected.direct_handoff && !state.collected.consent_asked_at) {
    const question = consentQuestionFor(store);
    if (question) {
      reply = reply + '\n\n' + question;
      collected.consent_asked_at = new Date().toISOString();
      collected.consent_channel = event.channel;
      collected.consent_store = store.label;
      systemBlockAppended = true;
    }
  }
  // Trava do aviso de recesso (19/12/2026): a reply final deste turno É o
  // aviso (ou a trava já vinha do histórico)? Grava o recess_notice_sent_at
  // no collected — a partir daqui, a guarda barra qualquer repetição.
  // Escrita só do sistema, como o consentimento e o tour.
  if (!collected.recess_notice_sent_at
    && (guardContext.recessNoticeSent || recessNoticeInText(reply))) {
    collected.recess_notice_sent_at = now.toISOString();
  }
  // Decisão áudio×texto DESTE turno (Parte 2 do áudio bidirecional): o
  // adaptador só transforma em nota de voz se reply_audio vier true E a
  // flag BRIDGE_AUDIO_OUT estiver ativa para a conversa — aqui decide-se
  // apenas o "pode": cliente prefere áudio, reply do modelo, sem link e
  // sem bloco do sistema. O histórico guarda sempre o TEXTO da reply
  // (a nota de voz é só o meio de entrega deste turno).
  const replyAudio = !systemBlockAppended && !replyFromSystem
    && bridgeAudio.decideAudioReply({ text: reply, clientPrefersAudio: Boolean(collected.prefers_audio) });
  await appendMessage(config, conversation.id, 'assistant', reply);

  if (!ready) {
    await saveState(config, conversation.id, { collected });
    return { reply, ready: false, lead_id: null, reply_audio: replyAudio, client_name: collected.name || null };
  }

  const built = buildLeadPayload(event, collected);
  const payload = integration.normalizePayload(built, built.external_event_id);
  const ingest = await integration.rest(config, 'rpc/crm_muse_ingest', {
    method: 'POST',
    body: JSON.stringify({ p_payload: payload, p_event_id: payload.external_event_id, p_request_hash: integration.payloadHash(payload) }),
  });
  await saveState(config, conversation.id, { collected, status: 'handed_off', lead_id: ingest?.lead_id || null });
  // Despachante com juízo (item 3 da Fase 1): no momento do handoff, tudo
  // o que ainda estava na fila de envios desta conversa é CANCELADO — a
  // consultora assumiu e nenhuma pergunta atrasada pode chegar depois. O
  // encerramento NÃO é afetado: ele é enfileirado pelo adaptador DEPOIS
  // deste retorno (e o despachante o reconhece como a última mensagem da
  // assistente). Falha aqui nunca quebra o handoff.
  try {
    const cancelled = await replyDelay.cancelPendingSends(integration, {
      recipients: [event.external_conversation_id],
      reason: 'conversation_handed_off',
    });
    if (cancelled) console.error('bridge_handoff_pending_cancelled count=' + cancelled);
  } catch (error) {
    console.error('bridge_handoff_cancel_failed', String(error?.code || error?.message || 'cancel_failed').slice(0, 120));
  }
  // Resumo do handoff para os avisos internos (hoje: o aviso à consultora
  // no WhatsApp, lib/consultant-notify.cjs). O telefone aqui é o do cliente,
  // para a consultora chamá-lo: no WhatsApp, o do próprio canal; no Direct,
  // o coletado na conversa. Vale também em teste — o card de teste segue
  // sem telefone pelo contrato de homologação, mas o aviso é interno e o
  // teste deliberado com as consultoras precisa do número de quem testou.
  const handoff = {
    consultant: ingest?.consultant || null,
    is_test: Boolean(event.is_test),
    client_name: collected.name || null,
    city: collected.city || null,
    product_interest: collected.product_interest || null,
    client_phone: event.channel === 'instagram'
      ? (normalizePhoneBR(collected.phone) || event.phone || null)
      : (event.phone || normalizePhoneBR(collected.phone) || null),
  };
  return {
    reply,
    ready: true,
    lead_id: ingest?.lead_id || null,
    consultant: ingest?.consultant || null,
    duplicate: Boolean(ingest?.duplicate),
    handoff,
    reply_audio: replyAudio,
    // Nome do cliente para a porta do nome da síntese de voz (ajuste
    // pós-teste de 26/12/2026): o adaptador o repassa ao envio em áudio
    // (imediato ou pela fila) e a síntese confere o nome falado.
    client_name: collected.name || null,
  };
}

module.exports = { SYSTEM_PROMPT, bridgeConfig, buildContextNote, hasMediaOrProject, normalizePhoneBR, extractPhoneBR, callClaude, isReady, buildLeadPayload, processEvent, MAX_HISTORY, MEDIA_PLACEHOLDER, AUDIO_PLACEHOLDER, foldText, detectClientSignals, mediaAskInText, countMediaAsks, countMediaRefusals, extractPurchaseTiming, extractProjectType, filledFields, repetitionViolation, valveClosingReply, STORE_NAMES, storeIdentityFor, storeViolation, fixStoreNames, storeClosingReply, askedFieldsInText, countAskedQuestions, lastAskedField, endsComplete, salvageClaudeOutput, TRUNCATION_FALLBACK_REPLY, CONSENT_FIELDS, consentQuestionFor, isConsentAffirmative, factViolation, asksUsedPieceTradeIn, asksFarmDelivery, deflectsToConsultant, answersUsedPieceNo, answersUsedPieceYes, answersFarmYes, answersFarmNo, FACT_REMINDER, TOUR_URL, TOUR_BLOCK, TOUR_FIELDS, recessTourActive, showsTourInterest, asksTourAccess, tourAccessViolation, promisesTourCode, TOUR_REMINDER, RECESS_NOTICE_FIELDS, recessNoticeInText, recessViolation, stripRecessNotice, RECESS_REMINDER, recessImpreciseInText, recessPrecisionViolation, fixRecessPrecision, RECESS_PRECISION_REMINDER, slangViolation, fixSlang, SLANG_REMINDER, formalViolation, fixFormal, FORMAL_REMINDER, AUDIO_FIELDS, RESUME_FIELDS, lengthViolation, countReplySentences, LENGTH_REMINDER };
