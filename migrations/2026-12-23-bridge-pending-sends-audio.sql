-- Áudio bidirecional da ponte (23/12/2026): a fila do atraso humanizado
-- ganha a marca de que a reply daquela linha deve sair como NOTA DE VOZ
-- (Parte 2 — resposta em áudio). Aditiva e inerte: default false, e sem
-- a flag BRIDGE_AUDIO_OUT ligada nenhum adaptador grava true.
-- Aplicada em produção em 23/12/2026 via Management API (Supabase SQL).
alter table public.crm_bridge_pending_sends
  add column if not exists send_as_audio boolean not null default false;

comment on column public.crm_bridge_pending_sends.send_as_audio is
  'true = o despachante entrega esta reply como nota de voz (lib/bridge-audio.cjs), com fallback para texto se a síntese/envio falhar';
