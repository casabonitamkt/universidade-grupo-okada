-- Global Digital Ventures has its own contact identifiers and evidence of each interaction.
create table public.gdv_contact_activity (
  id bigint generated always as identity primary key,
  event_key text not null unique check (length(trim(event_key)) between 1 and 400),
  contact_id uuid not null,
  contact_label text not null check (length(trim(contact_label)) between 1 and 180),
  occurred_at timestamptz not null,
  channel text not null check (length(trim(channel)) between 1 and 80),
  direction text not null check (direction in ('recebido','enviado','reuniao')),
  stage text not null check (stage in ('contato','entrevista','amostra','interesse','compra','encerrado')),
  summary text not null check (length(trim(summary)) between 1 and 8000),
  next_action text check (next_action is null or length(trim(next_action)) between 1 and 500),
  next_contact_on date check (next_contact_on is null or next_action is not null)
);
create index gdv_activity_contact_id_idx on public.gdv_contact_activity(contact_id,id desc);
alter table public.gdv_contact_activity enable row level security;
revoke all on public.gdv_contact_activity from public, anon, authenticated, service_role;
grant select on public.gdv_contact_activity to service_role;
revoke all on sequence public.gdv_contact_activity_id_seq from public, anon, authenticated, service_role;
