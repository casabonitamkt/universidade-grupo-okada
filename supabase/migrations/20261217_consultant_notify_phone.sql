-- Aviso à consultora no WhatsApp (decisão do Bruno, 17/12/2026): quando um
-- card do pré-atendimento cai para uma consultora, a ponte avisa no
-- WhatsApp pessoal dela pelo número oficial da loja (template
-- novo_lead_consultora, via Cloud API, ver lib/consultant-notify.cjs).
-- Esta coluna guarda o número de aviso de cada consultora.
-- Aplicar no projeto Supabase Universidade Grupo Okada (mjtphztvjnfjlhtxtwjz).
-- Preenchimento manual, um UPDATE por consultora, com o número dela com
-- código do país e só dígitos (ex.: '5544999990000'). NULL = a consultora
-- ainda não recebe o aviso: a ponte registra consultant_notify_skipped
-- no_phone e segue o fluxo normalmente.

alter table public.crm_muse_consultants
  add column if not exists notify_phone text;
