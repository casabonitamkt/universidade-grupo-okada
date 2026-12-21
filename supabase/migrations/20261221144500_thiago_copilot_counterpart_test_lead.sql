-- Contraparte de teste do Copiloto para os cenários 8–11 da homologação
-- 0.3.53 do Thiago (21/12/2026) — complemento da liberação temporária da
-- migração 20261221120000_thiago_pilot_test_access.sql.
--
-- O BLOQUEIO (diagnosticado em 21/12/2026 com a tela do Thiago aberta):
-- a lista de contatos do painel da extensão 0.3.53 (loadContacts em
-- panel.js) lê crm_pilot_leads via PostgREST com a sessão do usuário, mas
-- com um filtro que a 0.3.24 não tinha:
--     owner_consultant_id = auth.uid() AND source <> 'muse'
-- (copilotSourceFilter = 'neq.muse' — a extensão exclui leads da ponte
-- porque o histórico do canal deles ainda não é sincronizado com o
-- Copiloto do WhatsApp).
--
-- Para o Thiago, o resultado é vazio por dois motivos empilhados:
--   1. TODOS os contatos de teste dele são source = 'muse' (os 4 fictícios
--      [TESTE MUSE] + o card da homologação), sem telefone por desenho —
--      o filtro da extensão os exclui, mesmo com a RLS liberando;
--   2. Os leads dele com source <> 'muse' são os 94 de clientes
--      (source = 'zapi'), que a RLS bloqueia corretamente desde o corte
--      de 19/12 — e continuam bloqueados.
-- Prova (sessão simulada dele, consulta EXATA da extensão): 0 linhas.
-- Sem o filtro de source: 81 linhas (76 construtoras + 5 de teste) e
-- 0 de cliente — a RLS da liberação (20261221120000) está correta; o
-- gargalo é o filtro de source da extensão contra os leads de teste.
--
-- A CORREÇÃO (mínima, sem tocar na extensão nem nas policies):
-- os contatos fictícios não podem mudar de source — a constraint
-- (source = 'muse' OR phone IS NOT NULL) exigiria inventar telefone
-- para contato fictício, o que é proibido nesta operação. Em vez disso,
-- cria-se UM lead de teste novo, a contraparte da conversa de teste dos
-- cenários 8–11 (que, pelo roteiro, é uma conversa de verdade com um
-- número real), já nascendo com source <> 'muse':
--   - source = 'zapi', is_test = true, dono = Thiago;
--   - phone = WhatsApp pessoal do Bruno (coordenador do teste; é ele
--     quem contracena/encaminha as mensagens da homologação). Se a
--     contraparte for outro número, basta atualizar o phone deste lead;
--     a seleção manual + "Vincular conversa aberta" do painel não
--     depende do casamento automático por telefone;
--   - a visibilidade para o Thiago NÃO vem de policy nova: a policy
--     crm_pilot_leads_test_read (migração 20261221120000) já cobre
--     qualquer lead is_test = true dele, sem olhar o source — ou seja,
--     este lead só é visível para ele enquanto crm_pilot_test_access()
--     estiver ativa, até 21/12/2026 às 19:00 (America/Sao_Paulo), e some
--     da lista dele na expiração, como todo o resto da liberação.
--
-- Provas executadas na aplicação (sessão simulada do Thiago, consulta
-- exata da extensão, select id,display_name,phone,stage,
-- next_contact_on,next_contact_action + owner + source <> 'muse'):
--   antes: 0 contatos · depois: exatamente este lead ·
--   pós-expiração simulada (pilot_test_until no passado, transação
--   revertida): função false e 0 contatos · leads de cliente visíveis
--   para ele: 0 em todos os momentos.
--
-- Reversão: a expiração das 19:00 esconde o lead do Thiago sozinha; o
-- registro pode ser apagado depois da homologação com
--   DELETE FROM public.crm_pilot_leads
--    WHERE id = '86dac334-5010-4600-a5ec-b1c4d080ae6b' AND is_test;
--
-- Aplicado em produção em 21/12/2026 (Management API), junto do PR que
-- versiona esta migração. O job de conferência/reversão das 19:00 segue
-- intacto e a expiração não muda.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

INSERT INTO public.crm_pilot_leads
  (id, source, phone, display_name, store, owner_consultant_id, stage,
   notes, is_builder, is_test)
SELECT
  '86dac334-5010-4600-a5ec-b1c4d080ae6b',
  'zapi',
  '5544999936434',
  '[TESTE MUSE] Contraparte Homologação',
  'Casa Bonita Móveis',
  'c6e732c0-30d8-4d70-85b1-573a853f71e8',
  'novo',
  'Contato de teste da homologação do Copiloto 0.3.53 (cenários 8–11, 21/12/2026). A extensão 0.3.53 só lista no painel leads com source <> muse; os contatos fictícios do Thiago são todos source=muse e sem telefone, e a lista dele voltava vazia. Este lead é a contraparte da conversa de teste, selecionável no painel. Visível para o Thiago só enquanto crm_pilot_test_access() estiver ativa (até 21/12/2026 19:00), pela policy crm_pilot_leads_test_read (migração 20261221120000). Não é cliente; não usar para atendimento real.',
  false,
  true
WHERE NOT EXISTS (
  SELECT 1 FROM public.crm_pilot_leads
   WHERE id = '86dac334-5010-4600-a5ec-b1c4d080ae6b'
);

COMMIT;
