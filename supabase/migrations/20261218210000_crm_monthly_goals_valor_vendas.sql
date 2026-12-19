-- Extensão da M3 (metas mensais): nova métrica MONETÁRIA valor_vendas em
-- public.crm_monthly_goals. Decisão do Bruno em 18/12/2026: as metas de 2027
-- das consultoras são de VENDA EM DINHEIRO (Juliana R$ 500.000/mês, Aline
-- R$ 350.000/mês, Grasiele R$ 350.000/mês), e a tabela só aceitava métricas de
-- contagem (leads_atendidos, propostas_enviadas, vendas) — gravar 500000 em
-- "vendas" faria o Master exibir "500.000 vendas fechadas no mês".
--
-- A métrica nova NÃO muda o comportamento das três existentes. O alvo
-- (monthly_target/daily_target) continua integer, agora interpretado em
-- REAIS para valor_vendas (os valores do Bruno são milhares exatos).
--
-- Realizado de valor_vendas (calculado no Master, crm-master.html, das
-- tabelas reais de leads, public.crm_pilot_leads, excluindo leads de teste
-- e no fuso America/Sao_Paulo — mesma janela da métrica "vendas"):
--   soma de sale_value (colunas da M1) dos leads CRIADOS no mês da meta
--   cujo estágio ATUAL é 'ganho'; consultora = owner_consultant_id da meta,
--   loja = todos os leads. sale_value nulo soma 0.
--
-- A carga das 36 linhas de 2027 (3 consultoras x 12 meses) é operação de
-- dados separada, feita depois desta extensão estar no ar — não é seed
-- desta migração.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.crm_monthly_goals
  DROP CONSTRAINT crm_monthly_goals_metric_check;
ALTER TABLE public.crm_monthly_goals
  ADD CONSTRAINT crm_monthly_goals_metric_check
  CHECK (metric IN ('leads_atendidos','propostas_enviadas','vendas','valor_vendas'));

COMMIT;
