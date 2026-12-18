create table if not exists public.crm_pilot_leads (
 id uuid primary key default gen_random_uuid(),
 source text not null check (source in ('simulador','zapi')),
 phone text not null,
 display_name text not null default 'Cliente',
 store text not null default 'Sierra - homologação',
 owner_consultant_id uuid null references public.profiles(id),
 stage text not null default 'novo' check(stage in ('novo','atendimento','orcamento','followup','fechado','perdido')),
 last_message_at timestamptz null,
 created_at timestamptz not null default now(),
 unique(source,phone)
);
create table if not exists public.crm_pilot_messages (
 id uuid primary key default gen_random_uuid(),
 lead_id uuid not null references public.crm_pilot_leads(id) on delete cascade,
 source text not null check(source in ('simulador','zapi')),
 instance_id text not null,
 external_message_id text not null,
 direction text not null check(direction in ('entrada','saida')),
 kind text not null default 'text',
 body text not null default '',
 media_name text null,
 event_at timestamptz not null default now(),
 created_at timestamptz not null default now(),
 unique(source,instance_id,external_message_id)
);
create index if not exists crm_pilot_messages_lead_event_idx on public.crm_pilot_messages(lead_id,event_at desc);
create index if not exists crm_pilot_leads_last_idx on public.crm_pilot_leads(last_message_at desc);
alter table public.crm_pilot_leads enable row level security;
alter table public.crm_pilot_messages enable row level security;
revoke all on table public.crm_pilot_leads,public.crm_pilot_messages from anon,authenticated,public;
grant all on table public.crm_pilot_leads,public.crm_pilot_messages to service_role;
comment on table public.crm_pilot_leads is 'HOMOLOGACAO isolada; nao usar dados reais sem aprovacao; acesso apenas pelo backend';
comment on table public.crm_pilot_messages is 'HOMOLOGACAO isolada; nao envia mensagens; acesso apenas pelo backend';