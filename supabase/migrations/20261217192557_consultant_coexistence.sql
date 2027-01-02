-- Coexistência WhatsApp das consultoras (Fase 0 — decisão do Bruno,
-- 17/12/2026): os números de WhatsApp Business da Aline, da Juliana e da
-- Grasiele entram na Cloud API em modo coexistência (continuam no app do
-- celular delas) e o CRM passa a REGISTRAR as conversas inteiras para o
-- Copiloto acompanhar e dar nota. A ponte NUNCA envia nem responde nesses
-- números — o módulo lib/consultant-coexistence.cjs é só-ingestão.
-- Aplicar no projeto Supabase Universidade Grupo Okada
-- (mjtphztvjnfjlhtxtwjz). Acesso apenas via service_role (a API roda no
-- servidor); RLS ligado e sem policies públicas de propósito, como nas
-- demais tabelas da ponte.

-- 1) Canal por consultora: 1 linha por número conectado (ou a conectar).
--    O phone_number_id real só nasce no cadastro (Embedded Signup) e é
--    gravado aqui; as linhas nascem 'pending' com o número de exibição.
create table if not exists public.crm_consultant_channels (
  id uuid primary key default gen_random_uuid(),
  consultant_slug text not null check (consultant_slug in ('aline', 'juliana', 'grasiele')),
  consultant_id uuid,
  phone_number_id text unique,
  display_phone_number text,
  waba_id text,
  mode text not null default 'coexistence' check (mode in ('coexistence')),
  status text not null default 'pending' check (status in ('pending', 'active', 'disconnected')),
  history_shared boolean not null default false,
  connected_at timestamptz,
  last_echo_at timestamptz,
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (consultant_slug)
);

create index if not exists crm_consultant_channels_status_idx
  on public.crm_consultant_channels (status);

-- 2) Fio de conversa por (número da consultora, cliente). lead_id é o
--    vínculo com o card do CRM quando o telefone casa com um lead daquela
--    consultora; sem casamento, a conversa nasce 'unlinked' e o vínculo é
--    apenas SUGERIDO (link_status) — nunca se cria card duplicado.
create table if not exists public.crm_consultant_conversations (
  id uuid primary key default gen_random_uuid(),
  consultant_slug text not null,
  phone_number_id text not null,
  customer_phone text not null,
  customer_name text,
  lead_id uuid,
  link_status text not null default 'unlinked' check (link_status in ('linked', 'suggested', 'unlinked')),
  origin text not null default 'live' check (origin in ('history_sync', 'live')),
  status text not null default 'open' check (status in ('open', 'closed')),
  first_seen_at timestamptz not null default now(),
  last_message_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (phone_number_id, customer_phone)
);

create index if not exists crm_consultant_conversations_lead_idx
  on public.crm_consultant_conversations (lead_id);
create index if not exists crm_consultant_conversations_consultant_idx
  on public.crm_consultant_conversations (consultant_slug, last_message_at desc);

-- 3) Mensagens do fio. wamid é a chave de deduplicação entre os campos
--    messages, smb_message_echoes e history (a mesma mensagem pode chegar
--    por mais de um campo). raw_summary guarda só metadados resumidos
--    (tipo, flags de edição etc.) — nunca credencial.
create table if not exists public.crm_consultant_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.crm_consultant_conversations (id) on delete cascade,
  wamid text not null unique,
  direction text not null check (direction in ('in', 'out')),
  origin text not null check (origin in ('inbound', 'app_echo', 'api', 'history')),
  type text not null default 'text',
  body text,
  media_id text,
  media_mime text,
  sent_at timestamptz,
  edited_from_wamid text,
  revoked boolean not null default false,
  raw_summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists crm_consultant_messages_conversation_idx
  on public.crm_consultant_messages (conversation_id, sent_at);

-- 4) Fila da sincronização de histórico (180 dias): o webhook de history
--    pode trazer milhares de mensagens de uma vez; o receptor responde
--    200 rápido gravando o payload aqui e o despachante
--    (api/consultant-history-dispatch.js) processa em lotes.
create table if not exists public.crm_consultant_history_jobs (
  id uuid primary key default gen_random_uuid(),
  phone_number_id text not null,
  consultant_slug text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  processed_at timestamptz
);

create index if not exists crm_consultant_history_jobs_status_idx
  on public.crm_consultant_history_jobs (status, created_at);

-- 5) Session logging do Embedded Signup de coexistência: cada evento da
--    sessão de cadastro (início, número informado, conclusão, erro) é
--    registrado pelo endpoint api/embedded-signup-session.js. NUNCA se
--    grava código de autorização nem token aqui — só o resumo do evento.
create table if not exists public.crm_consultant_signup_events (
  id uuid primary key default gen_random_uuid(),
  session_id text,
  event text not null,
  consultant_slug text,
  phone_number_id text,
  waba_id text,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists crm_consultant_signup_events_session_idx
  on public.crm_consultant_signup_events (session_id, created_at);

-- 6) Alertas do monitoramento de silêncio: 1 linha por alerta emitido
--    (o termômetro last_echo_at mora em crm_consultant_channels; esta
--    tabela evita repetir o mesmo alerta a cada rodada).
create table if not exists public.crm_consultant_alerts (
  id uuid primary key default gen_random_uuid(),
  phone_number_id text not null,
  consultant_slug text,
  kind text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists crm_consultant_alerts_lookup_idx
  on public.crm_consultant_alerts (phone_number_id, kind, created_at desc);

alter table public.crm_consultant_channels enable row level security;
alter table public.crm_consultant_conversations enable row level security;
alter table public.crm_consultant_messages enable row level security;
alter table public.crm_consultant_history_jobs enable row level security;
alter table public.crm_consultant_signup_events enable row level security;
alter table public.crm_consultant_alerts enable row level security;

-- Pré-cadastro das 3 consultoras (pending, sem phone_number_id — nasce no
-- Embedded Signup). consultant_id = mesmos UUIDs de
-- lib/muse-integration.cjs (CONSULTANTS). WABA = a mesma do número
-- oficial (Casa Bonita Móveis). history_shared do piloto da Grasiele foi
-- aprovado pelo Bruno em 17/12/2026; o aceite final é dela, no app, e a
-- coluna é atualizada na sessão de cadastro.
insert into public.crm_consultant_channels
  (consultant_slug, consultant_id, display_phone_number, waba_id, status, history_shared)
values
  ('aline',    'b3ccd23e-905b-49fa-b9f2-a8679f031a58', '5544997730215', '1850697478969543', 'pending', false),
  ('juliana',  '26a3b44c-39ad-44c7-a053-4a22043f9ece', '5544997730183', '1850697478969543', 'pending', false),
  ('grasiele', 'af95dee3-e9fe-44d3-b599-ce6a771992fe', '5544997730208', '1850697478969543', 'pending', true)
on conflict (consultant_slug) do nothing;
