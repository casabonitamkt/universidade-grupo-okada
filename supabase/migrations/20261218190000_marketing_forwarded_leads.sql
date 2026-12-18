-- Aba "Acompanhar Leads" da tela de marketing (marketing-tarefas.html):
-- os leads que a ponte do pré-atendimento encaminhou para as consultoras,
-- organizados por consultora, SOMENTE LEITURA para o marketing acompanhar.
--
-- Ajuste de permissão MÍNIMO: nenhuma policy nova em crm_pilot_leads nem em
-- crm_muse_lead_details (as tabelas seguem fechadas: consultora só vê os
-- próprios leads). A leitura acontece só por esta RPC security definer, que
-- exige papel marketing/admin e devolve apenas as colunas de acompanhamento
-- (nome, data do encaminhamento, canal, loja, produto/interesse, etapa) —
-- sem telefone, sem anotações, sem valores.

CREATE OR REPLACE FUNCTION public.mkt_forwarded_leads(p_days integer DEFAULT 30)
 RETURNS TABLE(lead_id uuid, display_name text, is_test boolean, stage text, store text,
               lead_created_at timestamptz, owner_consultant_id uuid, owner_name text,
               channel text, product_interest text, room text, city text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_days integer := LEAST(GREATEST(COALESCE(p_days, 30), 1), 90);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid()) AND role IN ('marketing', 'admin')) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  RETURN QUERY
  SELECT l.id, l.display_name, l.is_test, l.stage, l.store, l.created_at,
         l.owner_consultant_id, p.full_name, d.channel, d.product_interest, d.room, d.city
    FROM public.crm_pilot_leads l
    LEFT JOIN public.crm_muse_lead_details d ON d.lead_id = l.id
    LEFT JOIN public.profiles p ON p.id = l.owner_consultant_id
   WHERE l.source = 'muse'
     AND l.archived_at IS NULL
     AND l.created_at >= now() - make_interval(days => v_days)
   ORDER BY l.created_at DESC
   LIMIT 500;
END
$function$;

REVOKE ALL ON FUNCTION public.mkt_forwarded_leads(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.mkt_forwarded_leads(integer) TO authenticated;
