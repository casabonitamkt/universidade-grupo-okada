-- M1 (Leva 1): valores da proposta/venda no lead + anexo de PDF da proposta.
-- Aditivo e nao destrutivo: registros antigos ficam com valores nulos.
-- value_source marca a origem do lancamento: 'manual' (tela da consultora)
-- ou 'sistema' (futura sincronizacao com o sistema de pedidos da loja).
-- external_order_ref guarda a referencia do pedido no sistema externo para
-- a sincronizacao futura casar o pedido com o lead sem sobrescrever lancamentos.

ALTER TABLE public.crm_pilot_leads
  ADD COLUMN IF NOT EXISTS proposal_value numeric(12,2),
  ADD COLUMN IF NOT EXISTS sale_value numeric(12,2),
  ADD COLUMN IF NOT EXISTS value_source text,
  ADD COLUMN IF NOT EXISTS external_order_ref text;

ALTER TABLE public.crm_pilot_leads
  DROP CONSTRAINT IF EXISTS crm_pilot_leads_proposal_value_check,
  DROP CONSTRAINT IF EXISTS crm_pilot_leads_sale_value_check,
  DROP CONSTRAINT IF EXISTS crm_pilot_leads_value_source_check,
  DROP CONSTRAINT IF EXISTS crm_pilot_leads_external_order_ref_check;

ALTER TABLE public.crm_pilot_leads
  ADD CONSTRAINT crm_pilot_leads_proposal_value_check
    CHECK (proposal_value IS NULL OR proposal_value >= 0),
  ADD CONSTRAINT crm_pilot_leads_sale_value_check
    CHECK (sale_value IS NULL OR sale_value >= 0),
  ADD CONSTRAINT crm_pilot_leads_value_source_check
    CHECK (value_source IS NULL OR value_source IN ('manual','sistema')),
  ADD CONSTRAINT crm_pilot_leads_external_order_ref_check
    CHECK (external_order_ref IS NULL OR char_length(external_order_ref) BETWEEN 1 AND 120);

-- Anexos de PDF da proposta (Modelo 7). Mesmo padrao de crm_muse_uploads:
-- linha reservada antes do upload, bucket privado, acesso so via API com
-- service_role apos verificar a dona do lead (ou Master).
CREATE TABLE IF NOT EXISTS public.crm_lead_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  lead_id uuid NOT NULL REFERENCES public.crm_pilot_leads(id) ON DELETE CASCADE,
  object_path text NOT NULL UNIQUE CHECK (char_length(object_path) BETWEEN 1 AND 300 AND position('..' IN object_path) = 0),
  filename text NOT NULL CHECK (char_length(filename) BETWEEN 1 AND 180),
  mime_type text NOT NULL DEFAULT 'application/pdf' CHECK (mime_type = 'application/pdf'),
  byte_size integer NOT NULL CHECK (byte_size BETWEEN 1 AND 10485760),
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','ready')),
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS crm_lead_proposals_lead_idx ON public.crm_lead_proposals(lead_id);

ALTER TABLE public.crm_lead_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.crm_lead_proposals FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.crm_lead_proposals TO service_role;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('crm-lead-proposals', 'crm-lead-proposals', false, 10485760, ARRAY['application/pdf'])
ON CONFLICT (id) DO NOTHING;
-- No storage.objects policy: only the server service_role accesses this
-- private bucket. The API verifies lead owner/Master before serving bytes.
