-- Historical migration from the Supabase ledger, for disposable database tests.
alter table public.crm_pilot_leads
  add column if not exists notes text not null default '',
  add column if not exists last_read_at timestamptz;
alter table public.crm_pilot_leads
  add constraint crm_pilot_leads_notes_length check (char_length(notes) <= 2000),
  add constraint crm_pilot_leads_stage_allowed check (stage in ('novo','em_atendimento','proposta','negociacao','ganho','perdido'));
create index if not exists crm_pilot_leads_owner_activity_idx
  on public.crm_pilot_leads (owner_consultant_id, last_message_at desc nulls last, created_at desc);

-- O consultor só pode editar estes três campos, nunca a atribuição ou o telefone.
grant update (stage, notes, last_read_at) on public.crm_pilot_leads to authenticated;
create policy crm_pilot_leads_owner_update on public.crm_pilot_leads
  for update to authenticated
  using (owner_consultant_id = (select auth.uid()))
  with check (owner_consultant_id = (select auth.uid()));

-- Registro automático da última interação, sem considerar consultas da interface.
create or replace function public.crm_pilot_touch_last_message()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  update public.crm_pilot_leads
     set last_message_at = greatest(coalesce(last_message_at, NEW.event_at), NEW.event_at)
   where id = NEW.lead_id;
  return NEW;
end;
$$;
drop trigger if exists crm_pilot_messages_touch_last on public.crm_pilot_messages;
create trigger crm_pilot_messages_touch_last
after insert on public.crm_pilot_messages
for each row execute function public.crm_pilot_touch_last_message();

-- Recuperar histórico do piloto sem modificar dono/etapa/nome.
update public.crm_pilot_leads l set last_message_at = s.last_at
from (select lead_id, max(event_at) as last_at from public.crm_pilot_messages group by lead_id) s
where l.id = s.lead_id and (l.last_message_at is null or l.last_message_at < s.last_at);
