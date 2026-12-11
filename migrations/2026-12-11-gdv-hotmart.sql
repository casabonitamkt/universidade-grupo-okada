begin;

alter table public.gdv_finance_entries
  add column source text not null default 'manual' check (source in ('manual','hotmart')),
  add column status text not null default 'confirmed' check (status in ('confirmed','review','reversed')),
  alter column currency drop not null,
  drop constraint gdv_finance_entries_amount_cents_check,
  add constraint gdv_finance_amount_check check (
    (amount_cents > 0 and currency is not null)
    or (source = 'hotmart' and status in ('review','reversed') and amount_cents = 0 and currency is null)
  );

grant update (source,status,amount_cents,currency,occurred_on) on public.gdv_finance_entries to service_role;

create function public.gdv_record_hotmart_purchase(purchase_event jsonb)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  with written as (
    insert into public.gdv_finance_entries as previous
      (listing_key,kind,reference,source,status,amount_cents,currency,occurred_on)
    select l.listing_key,'sale',purchase_event->>'reference','hotmart',purchase_event->>'entry_status',
      (purchase_event->>'amount_cents')::integer,purchase_event->>'currency',(purchase_event->>'occurred_on')::date
    from public.gdv_listings l
    where l.listing_key = 'hotmart:' || (purchase_event->>'product_id')
      and l.kind = 'proprio' and l.channel = 'Hotmart'
    on conflict (listing_key,kind,reference) do update set
      source = 'hotmart',
      status = case
        when previous.status = 'reversed' or excluded.status = 'reversed' then 'reversed'
        when previous.status = 'review' or excluded.status = 'review' then 'review'
        else 'confirmed'
      end,
      amount_cents = case when previous.amount_cents = 0 then excluded.amount_cents else previous.amount_cents end,
      currency = coalesce(previous.currency,excluded.currency),
      occurred_on = case when previous.amount_cents = 0 and excluded.amount_cents > 0 then excluded.occurred_on else previous.occurred_on end
    returning 1
  )
  select exists (select 1 from written);
$$;

revoke all on function public.gdv_record_hotmart_purchase(jsonb) from public, anon, authenticated;
grant execute on function public.gdv_record_hotmart_purchase(jsonb) to service_role;

commit;
