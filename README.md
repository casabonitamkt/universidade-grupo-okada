# Ponte do pré-atendimento (Proposta B) — pacote de instalação

Construído pela Muse em 15/12/2026, a partir dos padrões do repositório
(lib/muse-integration.cjs, api/muse-leads.js, api/instagram-inbound.js).

## Arquivos

- `lib/muse-bridge.cjs` → instalar em `lib/muse-bridge.cjs`
  Prompt do pré-atendimento, chamada à API da Anthropic, regra de prontidão
  (nome + cidade + produto + projeto OU foto) e montagem do payload do lead
  (schema 1.0, sem `consultant`, para o CRM aplicar o rodízio).
- `api/muse-bridge.js` → instalar em `api/muse-bridge.js`
  Endpoint POST autenticado pela credencial da Muse. Recebe o evento
  normalizado do canal, carrega o histórico do Supabase, chama a Muse,
  grava as mensagens e, ao qualificar, ingere o card pela rpc
  `crm_muse_ingest` (mesmo caminho do /api/muse-leads).
- `supabase/migrations/20261215_muse_bridge.sql`
  Tabelas `crm_bridge_conversations` e `crm_bridge_messages`.
  **JÁ APLICADA** pela Muse em 15/12/2026 via Management API (HTTP 201).

## Verificações já feitas pela Muse

- Sintaxe dos dois arquivos JS: OK (node --check).
- Testes unitários das funções puras (isReady, buildLeadPayload): OK.
- Credencial do /api/muse-leads: validada (status 200, lead 201, duplicate 200).

## O que falta

1. ~~Commit dos arquivos~~ — feito pela Muse em 15/12/2026 (PR #229, merge na
   `main`), após a instalação do GitHub App na conta casabonitamkt.
2. ~~ANTHROPIC_API_KEY na Vercel~~ — cadastrada em 15/12/2026 (US$ 20 de crédito
   comprados no Console da Anthropic, recarga automática ativa).
3. ~~Deploy~~ — produção deployada a partir da `main`.
4. **Adaptadores de canal**: zappy-inbound e instagram-inbound passam a
   chamar a ponte com o evento normalizado e entregam `reply` pelo canal.
   É o próximo passo, junto com o plano de migração do número oficial.

## Teste de simulação — APROVADO em 15/12/2026

Conversa fictícia de 4 turnos (sofá para apartamento novo + foto do ambiente):
respostas naturais, coleta uma coisa por vez, nenhum valor informado; no turno
da foto, `ready: true`, card criado no CRM e consultora atribuída pelo rodízio
(`aline`). Ajuste feito no caminho (PR #230): em modo de teste, a ponte prefixa
o `external_event_id` com `test-` e o nome com `[TESTE MUSE]`, como exige o
contrato de homologação do `crm_muse_ingest` (a 1ª tentativa retornou
422 `invalid_test_contact`).

## Módulos novos (16/12/2026) — desligados, aguardando liberações

Dois módulos foram construídos e testados localmente (node --check + testes
com fetch sentinela: nenhuma chamada de rede). **Nenhum dos dois foi
commitado/deployado** — vivem só neste pacote até a liberação.

### 1. Comentários + boas-vindas (Instagram)

- `lib/instagram-comments.cjs` — classifica comentários do webhook
  (`entry[].changes[]`, field `comments`) por palavras-chave: `reclamacao`,
  `preco`, `produto`, `elogio`, `outro`. Preço **nunca** é respondido com
  valor — fluxo definido pelo Bruno em 16/12/2026: a resposta pública avisa
  que chamamos a pessoa no Direct e uma abertura privada (resposta privada
  ao comentário, `recipient: {comment_id}`) inicia o pré-atendimento por
  lá, até o card às consultoras. Reclamação **não** recebe resposta
  pública — só é registrada (`instagram_comment_complaint`) para tratativa
  humana.
- `api/instagram-inbound.js` — o receptor passou a chamar
  `maybeHandleComment(event, env)` **somente** com a flag ligada, sem tocar
  no fluxo de Direct (que segue intacto e testado).
- `lib/instagram-welcome.cjs` + gancho mínimo em `lib/instagram-bridge.cjs` —
  boas-vindas de primeiro contato no Direct: com a flag ligada e sem
  conversa registrada para o contato, a primeira resposta ganha a saudação
  prefixada — texto **definido pelo Bruno** em 16/12/2026 ("Olá! Que bom
  ter você por aqui 😁 Você está buscando alguma peça em específico ou
  apenas inspirações para um ambiente? Será um prazer te atender 😍").
  Com a flag desligada, zero mudança de comportamento.
- Flags: `BRIDGE_INSTAGRAM_COMMENTS_ENABLED` (padrão off),
  `BRIDGE_INSTAGRAM_COMMENTS_DRY_RUN` (padrão dry-run: loga
  `instagram_comment_dry_run` com categoria e texto que seria enviado, sem
  enviar), `BRIDGE_INSTAGRAM_WELCOME_ENABLED` (padrão off).
- **Textos e ativação APROVADOS pelo Bruno em 16/12/2026** (ativar Direct +
  comentários em 17/12/2026, comentários começando em dry-run/observação).
  **Falta para ligar:** criar as flags na Vercel
  (`BRIDGE_INSTAGRAM_WELCOME_ENABLED=true`,
  `BRIDGE_INSTAGRAM_COMMENTS_ENABLED=true`), assinar o campo `comments` no
  webhook do app da Meta e incluir `instagram_manage_comments` no app
  review (passos de painel, com o Kauã).

### 2. Disparador de reativação (outbound WhatsApp Cloud)

- `lib/outbound-sender.cjs` — `processOutboundBatch(contacts, env, options)`
  processa um lote da lista de reativação (`{phone, name, interest}`), com
  texto parametrizável (`{{nome}}`, `{{interesse}}`), lotes pequenos
  (`batchSize`), espaçamento entre mensagens (`intervalMs`) e **opt-out
  absoluto** (`registerOptOut` + `options.optOut` filtram a fila).
- Flags: `BRIDGE_OUTBOUND_ENABLED` (padrão off), `BRIDGE_OUTBOUND_DRY_RUN`
  (padrão dry-run: loga `outbound_dry_run` com destino e prévia, sem rede).
  O envio real, quando ligado, reutiliza o padrão do
  `lib/whatsapp-cloud-bridge.cjs` (POST `/{phone_number_id}/messages`).
- **Falta para ligar:** (a) destrave do envio no número oficial (erro #10 da
  Meta — conta de mensagens pagas, frente separada em andamento); (b) lista
  final de telefones aprovada pelo Bruno; (c) template de mensagem aprovado
  na WABA — fora da janela de 24h a Meta só aceita template, não texto
  livre. Cronograma aprovado: lotes diários a partir de 26/12/2026.

### Arquivos trazidos do repositório (16/12/2026)

O pacote local estava incompleto: faltavam `api/instagram-inbound.js`,
`lib/instagram-pilot.cjs` e `lib/muse-integration.cjs`. Os três foram
copiados da `main` do repositório (os demais arquivos conferidos —
`lib/muse-bridge.cjs` e `lib/instagram-bridge.cjs` — estavam idênticos ao
repo). Só `api/instagram-inbound.js` e `lib/instagram-bridge.cjs` receberam
alterações (módulo de comentários e gancho das boas-vindas).

## Atraso humanizado de resposta (16/12/2026) — construído, NÃO deployado

Pedido do Bruno: a IA espera **~1 minuto** para responder o cliente, para
não parecer robô atendendo na hora.

### Desenho

Dormir dentro do webhook é inviável (timeout da Meta e da função). Então:

1. O adaptador (Instagram, WhatsApp Cloud e Zappy) gera a resposta na
   hora — `processEvent`, histórico e card no CRM seguem exatamente como
   hoje — mas, em vez de enviar, **enfileira** o envio em
   `crm_bridge_pending_sends` com `send_after = agora + atraso ± jitter`.
   O webhook responde 200 na hora e o adaptador retorna status `queued`.
2. O despachante `api/bridge-dispatch.js` roda por cron a cada minuto,
   busca até 20 pendentes vencidos (`status='pending'`,
   `send_after <= agora`), envia cada um pelo canal de origem (reutiliza
   `sendInstagramText` / `sendCloudText` / `sendZappyText` dos próprios
   adaptadores) e marca `sent` + `sent_at`. Falha: `attempts + 1` e
   `last_error` (só o código curto); com 10 tentativas a linha vira
   `failed` e sai da fila.
3. Se a gravação na fila falhar, o adaptador cai para o **envio
   imediato** — melhor uma resposta rápida do que nenhuma.

### Arquivos

- `supabase/migrations/20261216_bridge_pending_sends.sql` — tabela
  `crm_bridge_pending_sends` + índice `(status, send_after)` + RLS ligada
  sem policies públicas (mesmo padrão da migration de 15/12).
  **Ainda NÃO aplicada.**
- `lib/reply-delay.cjs` — config e enfileiramento:
  `replyDelayConfig(env)`, `computeSendAfter(env, now)`,
  `enqueuePendingSend(integration, row)`, `enqueueReply(...)` (porta dos
  adaptadores: devolve `false` com o atraso desligado).
- `api/bridge-dispatch.js` — endpoint do despachante (detalhes abaixo).
- Gancho mínimo nos três adaptadores: com o atraso ligado, retornam
  `queued`; a saudação de boas-vindas do Instagram continua aplicada
  **antes** do enfileiramento (o texto enfileirado já é o texto final).
- `vercel.json` (neste pacote) — **proposta mesclada**: o repo já tem um
  `vercel.json` na raiz (só `redirects`); este arquivo preserva esses
  redirects e soma o cron. No deploy, conferir e mesclar na raiz do repo
  — nunca sobrescrever o `vercel.json` do repo sem conferir o conteúdo.

### Configuração (envs)

| Env | Padrão | Efeito |
| --- | --- | --- |
| `BRIDGE_REPLY_DELAY_MS` | `60000` | Atraso base. `0` desliga (envio imediato, comportamento original). |
| `BRIDGE_REPLY_DELAY_JITTER_MS` | `15000` | Jitter simétrico, limitado ao atraso. Com os padrões: envio entre +45s e +75s. |
| `BRIDGE_DISPATCH_SECRET` | — | Segredo do header `x-bridge-dispatch-secret` (chamadas manuais e cron externo). |
| `CRON_SECRET` | — | Segredo que o cron NATIVO da Vercel envia como `Authorization: Bearer <CRON_SECRET>`. Basta UMA das duas envs configurada para o despachante aceitar a chamada correspondente. |

O despachante aceita as duas credenciais (correção de 16/12/2026): o
header próprio e o Bearer do cron nativo da Vercel — que não envia
headers customizados.

### Passo a passo do deploy futuro

1. Aplicar a migration `20261216_bridge_pending_sends.sql` no Supabase
   (mesmo caminho da de 15/12: Management API ou SQL editor).
2. Commit dos arquivos novos/alterados: `lib/reply-delay.cjs`,
   `api/bridge-dispatch.js`, os três adaptadores (`lib/instagram-bridge.cjs`,
   `lib/whatsapp-cloud-bridge.cjs`, `lib/zappy-bridge.cjs` — ganharam o
   gancho do atraso e exportam a função de envio para o despachante).
3. Mesclar o `vercel.json` deste pacote no `vercel.json` da **raiz do
   repo**, preservando os `redirects` existentes e somando:
   `"crons": [{ "path": "/api/bridge-dispatch", "schedule": "* * * * *" }]`.
   Atenção: cron a cada minuto exige plano Vercel compatível (no Hobby o
   cron é limitado); se o plano não permitir, usar um cron externo
   (ex.: cron-job.org) chamando a URL com o header do segredo.
4. Criar na Vercel as envs `BRIDGE_DISPATCH_SECRET` **e** `CRON_SECRET`
   (valores longos e aleatórios, gerados por quem deploya; nunca por
   chat). Opcionais: `BRIDGE_REPLY_DELAY_MS=60000` e
   `BRIDGE_REPLY_DELAY_JITTER_MS=15000` (os padrões do código já são esses).
5. ~~Ressalva do cron da Vercel~~ **RESOLVIDA em 16/12/2026**: o
   despachante aceita também `Authorization: Bearer <CRON_SECRET>`, que é
   o que o cron nativo da Vercel envia — os dois caminhos foram testados
   localmente (sem credencial → 403; Bearer do CRON_SECRET → passa;
   header próprio → passa). O cron nativo pode ser usado direto.
6. Testar: mandar mensagem de teste no canal piloto → a resposta NÃO
   chega na hora; em até ~2 min o despachante envia (log
   `bridge_dispatch_result sent=1 failed=0`) e a linha fica `sent` na
   tabela. Para desligar tudo: `BRIDGE_REPLY_DELAY_MS=0` (os adaptadores
   voltam ao envio imediato; o que já estiver na fila ainda é despachado).

## Teste de simulação (após deploy, sem canal real)

```bash
curl -X POST https://universidade-grupo-okada.vercel.app/api/muse-bridge \
  -H "Authorization: Bearer <redacted>" -H "Content-Type: application/json" \
  -d '{"channel":"whatsapp","channel_account_id":"simulacao","external_contact_id":"sim-contato-001","external_conversation_id":"sim-conversa-001","text":"Oi, quero um sofá para minha sala nova","is_test":true}'
```

Repetir a conversa no mesmo `external_conversation_id`, informando
`has_media: true` na mensagem da foto, até a resposta trazer
`"ready": true` e um `lead_id` — o card deve aparecer no CRM como teste.

## Coexistência das consultoras — Fase 0 (17/12/2026, construído e testado localmente)

Decisão do Bruno (17/12/2026): conectar os números de WhatsApp Business
da Aline (99773-0215), da Juliana (99773-0183) e da Grasiele (99773-0208)
à Cloud API em modo **coexistência**, para o CRM acompanhar as conversas
delas e o Copiloto dar nota — elas continuam atendendo pelo app. Piloto:
Grasiele, com **histórico de 180 dias compartilhado** (aprovado pelo
Bruno; o aceite final é dela, no app). Plano completo:
`files/conexao-coexistencia-consultoras/plano-coexistencia-consultoras.md`
(na pasta do goal, fora deste pacote).

### Arquivos desta fase

- `supabase/migrations/20261217_consultant_coexistence.sql` — tabelas
  `crm_consultant_channels` (número → consultora, com o termômetro
  `last_echo_at`), `crm_consultant_conversations`,
  `crm_consultant_messages` (dedup por `wamid`),
  `crm_consultant_history_jobs` (fila do histórico),
  `crm_consultant_signup_events` (session logging) e
  `crm_consultant_alerts` (silêncio). Pré-cadastra as 3 consultoras como
  `pending`, sem `phone_number_id`. **APLICADA em 18/12/2026** via
  Management API e conferida: as 6 tabelas existem e
  `crm_consultant_channels` traz as 3 consultoras `pending` (Grasiele com
  `history_shared=true`, todas sem `phone_number_id`).
- `lib/consultant-coexistence.cjs` — módulo **SÓ-INGESTÃO**: consome
  `messages`, `smb_message_echoes` (incl. edit/revoke),
  `smb_app_state_sync`, `history` (enfileira; processamento assíncrono) e
  `account_update` dos `phone_number_id`s de consultoras; dedup por
  wamid; vínculo ao lead por telefone+consultora (sem match = conversa
  `unlinked`/`suggested`, nunca cria card). **Trava central: nenhum
  caminho de envio** — o módulo não importa adaptador de envio nem chama
  a Graph API; a ponte nunca atende cliente nesses números. Flag
  `BRIDGE_CONSULTANT_COEX_ENABLED` (default **false**).
- `api/whatsapp-inbound.js` — roteador multicanal: o fluxo do número
  oficial roda **exatamente como antes**; ao final, o gancho da
  coexistência processa os números de consultora (com a flag desligada,
  devolve `disabled` sem tocar em rede/banco). Único outro ajuste:
  `MAX_BODY` de 256 KB → 4 MB (payloads de history).
- `lib/embedded-signup-coexistence.cjs` +
  `api/embedded-signup-session.js` — o nosso lado do Embedded Signup de
  coexistência: `buildLaunchConfig` (extras do FB.login com
  `featureType: whatsapp_business_app_onboarding`, sessionInfoVersion 3)
  e o endpoint de **session logging** (protegido pela credencial dos
  despachantes; grava só o resumo do evento — `code`/token são removidos
  na sanitização; na conclusão, amarra o `phone_number_id` ao canal da
  consultora, sem ativar nada).
- `lib/embedded-signup-admin.cjs` + `api/embedded-signup-config.js` +
  `conectar-whatsapp-consultora.html` — **página de lançamento do
  Embedded Signup (construída em 18/12/2026)**: página restrita ao
  Master (login do CRM + profile `role='admin'` + diretores, mesmo
  critério do `crm-acesso`); o front busca appId/config_id na rota
  protegida `GET /api/embedded-signup-config` (JWT do CRM validado no
  servidor — nenhum segredo vai ao navegador; sem a env do config_id,
  responde 422 `signup_not_configured` e a página mostra "cadastro
  ainda não liberado"), carrega o SDK do Facebook, lança o `FB.login`
  com os `extras` de coexistência e registra os eventos
  `WA_EMBEDDED_SIGNUP` em `/api/embedded-signup-session` — que passou a
  aceitar, além da credencial dos despachantes, o JWT de Master. A
  página **não ativa nada**: a flag segue desligada.
- `api/consultant-history-dispatch.js` — drena a fila de history
  (cron de 1 min no `vercel.json` do pacote; com a flag desligada,
  responde 200 sem tocar na fila).
- `api/consultant-coex-monitor.js` — monitor de silêncio: número ativo
  com último eco ou conexão há mais de 48h em dia útil (America/Sao_Paulo)
  gera alerta em `crm_consultant_alerts` (máx. 1/número/24h). O contador
  `unverified` indica canais ativos sem ID do número ou horário verificável.
  Cron seg–sex 12:00 UTC (09:00 em SP) no `vercel.json` do pacote.
- `tests/consultant-coexistence.test.cjs` — 12 cenários com Supabase
  falso em memória: flag desligada, messages, echoes + dedup,
  edit/revoke, history em lote + dedup cruzada, account_update, número
  oficial ignorado, vínculo linked × suggested, monitor de silêncio,
  trava de só-ingestão no código-fonte, embedded signup/session logging
  e regressão do adaptador oficial. **Todos passando em 17/12/2026.**

### Para deployar (junto do lote, sem ativar nada)

1. ~~Aplicar a migration no Supabase~~ **FEITO em 18/12/2026**
   (Management API; verificação registrada acima).
2. Merge do PR desta fase; conferir que o `vercel.json` da raiz soma os
   2 crons novos **sem** perder os redirects nem o cron do
   bridge-dispatch (atenção ao limite de crons do plano Vercel — se
   bater, o despachante de history pode ser chamado por cron externo
   com o header do segredo, como já documentado para o bridge-dispatch).
3. **NÃO** criar `BRIDGE_CONSULTANT_COEX_ENABLED` ainda (ou criar em
   `false`): a flag só liga na sessão do piloto, para o número da
   Grasiele, depois da assinatura dos campos novos.
4. Regressão pós-deploy: `/api/muse-status` 200, receptor WhatsApp
   respondendo 503/401 como hoje, e uma mensagem de teste no número
   oficial fechando o fluxo normal.

### Pendências de painel / sessão conjunta (NÃO são código)

1. **Configuração de Embedded Signup no app Casa Bonita CRM** (painel
   Meta, com o Kauã no Mac): criar a configuração de login para
   empresas com a feature de onboarding de Business app users + session
   logging apontando para `/api/embedded-signup-session`, e obter o
   **config_id** → env `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` na Vercel.
2. ~~**Página de lançamento** do fluxo~~ **CONSTRUÍDA em 18/12/2026**:
   `conectar-whatsapp-consultora.html` no ar (restrita ao Master), com
   SDK do Facebook, config via `/api/embedded-signup-config` e session
   logging via `/api/embedded-signup-session`. Só falta a env
   `WHATSAPP_EMBEDDED_SIGNUP_CONFIG_ID` (item 1) para o botão liberar o
   fluxo.
3. **Assinatura dos campos novos** (`smb_message_echoes`,
   `smb_app_state_sync`, `history`, `account_update`) no
   `subscribed_apps` da WABA para o app Casa Bonita CRM: preparada, mas
   **não executada** nesta fase — fazer na sessão do piloto, conferindo
   em seguida que o campo `messages` do número oficial segue intacto.
4. **Sessão do piloto com a Grasiele** (~30–45 min): Kauã no Mac +
   Grasiele com o celular (app ≥ 2.24.17, aberto) + Bruno disponível
   para aprovações de admin da WABA. Nela: rodar o Embedded Signup,
   ela aceitar compartilhar o histórico, disparar a sincronização
   (janela única de 24h), atribuir o `phone_number_id` ao usuário de
   sistema Ponte Muse, ligar a flag e rodar os testes de aceite da
   seção 7.4 do plano.
5. Pergunta prévia à Grasiele (bloqueadora): ela usa **listas de
   transmissão** nesse número hoje? (viram somente leitura na
   coexistência.)
