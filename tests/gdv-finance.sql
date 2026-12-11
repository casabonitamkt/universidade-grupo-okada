\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create role service_role bypassrls;
\ir ../migrations/2026-12-09-gdv-anuncios.sql
\ir ../migrations/2026-12-11-gdv-financeiro.sql
\ir ../migrations/2026-12-11-gdv-hotmart.sql

insert into public.gdv_listings (listing_key,title,kind,channel,market,status,destination_url,source_url,checked_at)
values ('fixture:01','Anúncio fictício','afiliado','Teste','Brasil','ativo','https://example.test/','https://example.test/',now()),
       ('hotmart:9179041','Oferta fictícia','proprio','Hotmart','EUA','ativo','https://example.test/','https://example.test/',now());

do $$
begin
  if has_table_privilege('authenticated','public.gdv_finance_entries','SELECT,INSERT') or
     has_table_privilege('anon','public.gdv_finance_entries','SELECT,INSERT') or
     has_table_privilege('service_role','public.gdv_finance_entries','UPDATE,DELETE') or
     has_function_privilege('authenticated','public.gdv_record_hotmart_purchase(jsonb)','EXECUTE') or
     has_function_privilege('anon','public.gdv_record_hotmart_purchase(jsonb)','EXECUTE') then
    raise exception 'Permissões inesperadas no financeiro da Global';
  end if;
end $$;

set role service_role;
do $$
declare
  sale jsonb := '{"product_id":9179041,"reference":"HP123456","entry_status":"confirmed","amount_cents":2575,"currency":"USD","occurred_on":"2026-11-14"}';
  reversal jsonb := sale || '{"entry_status":"reversed","amount_cents":0,"currency":null,"occurred_on":"2026-12-01"}';
begin
  if not public.gdv_record_hotmart_purchase(sale) or not public.gdv_record_hotmart_purchase(sale) then
    raise exception 'Venda Hotmart válida não registrada';
  end if;
  if (select count(*) from public.gdv_finance_entries where reference='HP123456' and status='confirmed' and amount_cents=2575) <> 1 then
    raise exception 'Venda repetida no histórico';
  end if;
  perform public.gdv_record_hotmart_purchase((reversal || '{"entry_status":"review"}')::jsonb);
  if not exists (select 1 from public.gdv_finance_entries where reference='HP123456' and status='review') then
    raise exception 'Reembolso parcial contado como venda confirmada';
  end if;
  perform public.gdv_record_hotmart_purchase(reversal);
  perform public.gdv_record_hotmart_purchase(sale);
  perform public.gdv_record_hotmart_purchase(reversal || '{"reference":"HP000001"}');
  perform public.gdv_record_hotmart_purchase(sale || '{"reference":"HP000001"}');
  if (select count(*) from public.gdv_finance_entries where reference in ('HP123456','HP000001')
    and status='reversed' and occurred_on='2026-11-14' and amount_cents=2575 and currency='USD') <> 2 then
    raise exception 'Estorno perdeu registro ou foi reativado por aprovação atrasada';
  end if;
  if public.gdv_record_hotmart_purchase(sale || '{"product_id":42,"reference":"HP999999"}') then
    raise exception 'Venda de produto Hotmart fora da Global aceita';
  end if;
end $$;

insert into public.gdv_finance_entries (listing_key,kind,amount_cents,currency,occurred_on,reference)
values ('fixture:01','sale',10000,'BRL','2026-11-15','pedido-1'),
       ('fixture:01','commission',1250,'USD','2026-11-15','repasse-1');

do $$
begin
  if (select count(*) from public.gdv_finance_entries where source='manual' and status='confirmed') <> 2 then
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
