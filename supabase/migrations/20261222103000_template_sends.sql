-- Registro de envios de TEMPLATE da Cloud API pelos endpoints /api/muse-*
-- (reparo de 22/12/2026, frente dos visitantes de Porto Rico no recesso).
--
-- Por que existe: o envio real de template morava só como biblioteca
-- interna (sendCloudTemplate, usada pelo aviso à consultora) — não havia
-- endpoint de envio nem rastro em banco dos disparos de primeiro contato.
-- Esta tabela é o registro de cada envio (quem, quando, message id da
-- Meta) e a base da idempotência e do opt-out por campanha:
-- - UNIQUE (campaign, recipient, template_name): uma linha por destino;
--   status 'sent' nunca é reenviado pela ação send (idempotência).
-- - status 'opt_out' em QUALQUER template da campanha bloqueia todos os
--   envios daquela campanha para o destinatário (opt-out absoluto).
-- - status 'sending' trava envios concorrentes; 'failed' guarda o código
--   sanitizado do erro da Graph e pode ser tentado de novo.
--
-- Acesso: RLS ligada SEM policies — só a service role (endpoints
-- /api/muse-*, atrás do Bearer da Muse) lê e escreve. Nenhuma tela do
-- CRM lê esta tabela.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE IF NOT EXISTS public.crm_template_sends (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign text NOT NULL,
  recipient text NOT NULL,
  template_name text NOT NULL,
  language text NOT NULL DEFAULT 'pt_BR',
  body_params jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'sending'
    CHECK (status IN ('sending', 'sent', 'failed', 'opt_out')),
  wa_message_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (campaign, recipient, template_name)
);

CREATE INDEX IF NOT EXISTS crm_template_sends_campaign_recipient_idx
  ON public.crm_template_sends (campaign, recipient);

ALTER TABLE public.crm_template_sends ENABLE ROW LEVEL SECURITY;

COMMIT;
