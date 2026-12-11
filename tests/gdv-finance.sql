\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role bypassrls;
\ir ../migrations/2026-12-09-gdv-anuncios.sql
\ir ../migrations/2026-12-11-gdv-financeiro.sql

insert into public.gdv_listings (listing_key,title,kind,channel,market,status,destination_url,source_url,checked_at)
values ('fixture:01','Anúncio fictício','afiliado','Teste','Brasil','ativo','https://example.test/','https://example.test/',now());

do $$
begin
  if has_table_privilege('authenticated','public.gdv_finance_entries','SELECT,INSERT') or
     has_table_privilege('anon','public.gdv_finance_entries','SELECT,INSERT') or
     has_table_privilege('service_role','public.gdv_finance_entries','UPDATE,DELETE') then
    raise exception 'Permissões inesperadas no financeiro da Global';
  end if;
end $$;

set role service_role;
insert into public.gdv_finance_entries (listing_key,kind,amount_cents,currency,occurred_on,reference)
values ('fixture:01','sale',10000,'BRL','2026-11-15','pedido-1'),
       ('fixture:01','commission',1250,'USD','2026-11-15','repasse-1');

do $$
begin
  if (select count(*) from public.gdv_finance_entries) <> 2 then
    raise exception 'Lançamentos da Global não foram registrados';
  end if;
  begin
    insert into public.gdv_finance_entries (listing_key,kind,amount_cents,currency,occurred_on,reference)
    values ('fixture:01','commission',1250,'USD','2026-11-16','repasse-1');
    raise exception 'Lançamento duplicado aceito';
  exception when unique_violation then null;
  end;
  begin
    insert into public.gdv_finance_entries (listing_key,kind,amount_cents,currency,occurred_on,reference)
    values ('fixture:02','sale',10000,'BRL','2026-11-16','pedido-2');
    raise exception 'Lançamento para anúncio inexistente aceito';
  exception when foreign_key_violation then null;
  end;
end $$;
