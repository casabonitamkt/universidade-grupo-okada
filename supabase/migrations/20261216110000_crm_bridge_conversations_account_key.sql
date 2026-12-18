-- Ponte do pré-atendimento (migração do número oficial, 16/12/2026):
-- a conversa passa a ser única por canal + CONTA do canal + conversa +
-- modo (teste/ao vivo). Antes a unicidade era só (canal, conversa), o que
-- fazia a conversa de teste de um número (ex.: o teste real no piloto do
-- Thiago, já handed_off) travar a conversa real do mesmo número na
-- instância oficial. A nova chave é estritamente mais permissiva: nenhum
-- dado existente viola a nova restrição.
ALTER TABLE public.crm_bridge_conversations
  DROP CONSTRAINT crm_bridge_conversations_channel_external_conversation_id_key;

ALTER TABLE public.crm_bridge_conversations
  ADD CONSTRAINT crm_bridge_conversations_channel_account_conversation_test_key
  UNIQUE (channel, channel_account_id, external_conversation_id, is_test);
