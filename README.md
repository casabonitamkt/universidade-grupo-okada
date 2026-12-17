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
