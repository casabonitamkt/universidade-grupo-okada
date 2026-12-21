-- Ranking da frente corporativa do Thiago: posição na ordem de ataque
-- (pedido do Bruno em 21/12/2026).
--
-- Até aqui a ordem de ataque vivia só nas notas da operação
-- (prospeccao-corporativa-thiago.md, seção "PRIORIZAÇÃO — Ordem de
-- ataque do Thiago", de 19–20/12/2026). A tela "Thiago · Construtoras"
-- do Master (PR #348) listava a frente em ordem alfabética porque o
-- modelo de dados não tinha campo de ranking.
--
-- attack_position: inteiro >= 1; NULL = sem posição registrada (a
-- construtora vai para o fim da lista do Master, em ordem alfabética).
-- O Master ordena por posição e mostra o número; o Thiago ajusta a
-- posição no editor do lead no crm-piloto, pelo mesmo mecanismo do
-- is_builder (updateLeadFields + GRANT UPDATE por coluna, padrão da
-- migração 2026-11-25-crm-prospeccao-construtoras.sql).
--
-- Semeadura: UPDATEs por nome, a partir da ordem registrada no arquivo
-- da operação (o item do arquivo vai entre parênteses em cada bloco).
-- Só alcança lead que JÁ exista marcado como construtora (is_builder);
-- registro que não existir fica sem posição — esta migração não cria
-- lead nenhum e não chuta posição para quem não está na ordem
-- registrada. Os UPDATEs são idempotentes: só preenchem quem ainda
-- está sem posição.
--
-- Aplicado em produção em 21/12/2026 (Management API), junto do PR do
-- ranking. Este arquivo é o registro versionado da mudança.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.crm_pilot_leads
  ADD COLUMN attack_position integer;
ALTER TABLE public.crm_pilot_leads
  ADD CONSTRAINT crm_pilot_leads_attack_position_check
  CHECK (attack_position IS NULL OR attack_position >= 1);
GRANT UPDATE (attack_position) ON public.crm_pilot_leads TO authenticated;

-- 1º — Paseo by Plaenge, Campo Grande-MS (item 81; exceção aprovada
-- pelo Bruno em 19/12/2026, abre a priorização pela entrega em 2026)
UPDATE public.crm_pilot_leads SET attack_position = 1
 WHERE is_builder AND attack_position IS NULL
   AND display_name ILIKE '%paseo by plaenge%';

-- 2º — OG3 / Célis Park, Maringá (itens 10 e 65)
UPDATE public.crm_pilot_leads SET attack_position = 2
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%og3%' OR display_name ILIKE '%célis%' OR display_name ILIKE '%celis%');

-- 3º — Destro / Infinity Home Club, Umuarama (itens 2 e 59)
UPDATE public.crm_pilot_leads SET attack_position = 3
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%destro%' OR display_name ILIKE '%infinity home%');

-- 4º — Novo Teto / Zahara Club Residence, Umuarama (itens 3 e 58)
UPDATE public.crm_pilot_leads SET attack_position = 4
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%novo teto%' OR display_name ILIKE '%zahara%');

-- 5º — Ciplart / Fascino + Avanti, Maringá (itens 8 e 67)
UPDATE public.crm_pilot_leads SET attack_position = 5
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%ciplart%' OR display_name ILIKE '%fascino%' OR display_name ILIKE '%avanti%');

-- 6º — Grupo Machado Mariano / Palazzo Milano + Paris Palace, Cascavel
-- (itens 16, 69 e 70)
UPDATE public.crm_pilot_leads SET attack_position = 6
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%machado mariano%' OR display_name ILIKE '%palazzo milano%' OR display_name ILIKE '%paris palace%');

-- 7º — Renaissance – Hospital da Plástica, Umuarama (item 62)
UPDATE public.crm_pilot_leads SET attack_position = 7
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%renaissance%' OR display_name ILIKE '%hospital da plástica%' OR display_name ILIKE '%hospital da plastica%');

-- 8º — EXALT, Dourados-MS (item 51)
UPDATE public.crm_pilot_leads SET attack_position = 8
 WHERE is_builder AND attack_position IS NULL
   AND display_name ILIKE '%exalt%';

-- 9º — Quadra 1 / Reserva Hause, Umuarama (itens 1 e 60)
UPDATE public.crm_pilot_leads SET attack_position = 9
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%quadra 1%' OR display_name ILIKE '%reserva hause%');

-- 10º — Morena, Umuarama (itens 4 e 64 — Vivare Residence)
UPDATE public.crm_pilot_leads SET attack_position = 10
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%morena%' OR display_name ILIKE '%vivare%');

-- 11º — São Bento / Ares Park & Club, Dourados-MS (itens 30 e 78)
UPDATE public.crm_pilot_leads SET attack_position = 11
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%são bento%' OR display_name ILIKE '%sao bento%' OR display_name ILIKE '%ares park%');

-- 12º — LBX / Royal Porto Dourado + Living Residence (itens 82, 83 e
-- 84; incluída a pedido do Bruno em 20/12/2026)
UPDATE public.crm_pilot_leads SET attack_position = 12
 WHERE is_builder AND attack_position IS NULL
   AND (display_name ILIKE '%lbx%' OR display_name ILIKE '%royal porto dourado%' OR display_name ILIKE '%living residence%');

COMMIT;
