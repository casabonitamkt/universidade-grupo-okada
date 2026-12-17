-- Frase/dica do dia das consultoras (pedido do Bruno, 16/12/2026):
-- banco de frases motivacionais de vendas e dicas práticas de venda
-- consultiva exibido no topo do Início (Meu Dia) da consultora, em
-- crm-piloto.html. Um item por dia para TODAS as consultoras (ritual de
-- equipe), em rotação determinística: a tela ordena por `position` e
-- escolhe o índice = dias corridos (fuso America/Sao_Paulo) módulo o
-- total de itens ativos — sem aleatoriedade, sem repetir até esgotar
-- o banco. Os tipos alternam ao longo do ciclo (posições pares =
-- 'frase', ímpares = 'dica').
--
-- Edição futura: basta inserir/alterar/desativar (active = false)
-- linhas nesta tabela; a rotação se ajusta sozinha ao total de ativos.
-- Escrita restrita à direção (crm_is_admin) e ao service_role, no
-- mesmo padrão de crm_monthly_goals / crm_copilot_topics.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE public.crm_daily_phrases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  position integer NOT NULL UNIQUE CHECK (position >= 0),
  kind text NOT NULL CHECK (kind IN ('frase','dica')),
  text text NOT NULL CHECK (char_length(text) BETWEEN 1 AND 300),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_daily_phrases_active_idx
  ON public.crm_daily_phrases (active, position);

-- --------------------------------------------------------------------- RLS
-- Leitura: qualquer usuário autenticado (a frase do dia é a mesma para
-- toda a equipe). Escrita: só a direção, via crm_is_admin(), e o
-- service_role.
ALTER TABLE public.crm_daily_phrases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_daily_phrases FROM PUBLIC, anon;
GRANT SELECT ON public.crm_daily_phrases TO authenticated;
GRANT INSERT, UPDATE, DELETE ON public.crm_daily_phrases TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_daily_phrases TO service_role;

CREATE POLICY crm_daily_phrases_read ON public.crm_daily_phrases
FOR SELECT TO authenticated USING (true);
CREATE POLICY crm_daily_phrases_insert ON public.crm_daily_phrases
FOR INSERT TO authenticated WITH CHECK (public.crm_is_admin());
CREATE POLICY crm_daily_phrases_update ON public.crm_daily_phrases
FOR UPDATE TO authenticated USING (public.crm_is_admin())
WITH CHECK (public.crm_is_admin());
CREATE POLICY crm_daily_phrases_delete ON public.crm_daily_phrases
FOR DELETE TO authenticated USING (public.crm_is_admin());

-- -------------------------------------------------------------------- seed
-- Banco inicial: 60 itens (30 frases motivacionais de vendas + 30 dicas
-- práticas de venda consultiva de alto padrão), alternados por posição.
-- Frases sem atribuição de autor; dicas sem valores, descontos ou
-- condições comerciais — só prática de atendimento da loja.
INSERT INTO public.crm_daily_phrases (position, kind, text) VALUES
  (0, 'frase', 'Quem entende o cliente antes de mostrar o produto já percorreu metade do caminho da venda.'),
  (1, 'dica', 'Antes de mostrar qualquer peça, pergunte como é o ambiente e como o cliente vive nele.'),
  (2, 'frase', 'Venda não é sorte: é o próximo passo, dado todos os dias.'),
  (3, 'dica', 'Peça a foto do ambiente logo no início: com ela, a sua indicação já nasce certa.'),
  (4, 'frase', 'O cliente pode esquecer um preço, mas não esquece como foi atendido.'),
  (5, 'dica', 'Cliente com projeto? Peça o projeto e as medidas antes de sugerir qualquer produto.'),
  (6, 'frase', 'Cada conversa é uma semente: regada com atenção, ela vira projeto.'),
  (7, 'dica', 'Indique uma solução de cada vez, explicando o porquê — despejar fotos confunde e afasta.'),
  (8, 'frase', 'Quem pergunta bem, indica certo. Quem indica certo, fecha.'),
  (9, 'dica', 'Ao fim de toda conversa, combine o próximo passo e o dia do retorno. Sempre.'),
  (10, 'frase', 'O seu dia rende o que a sua primeira hora decide.'),
  (11, 'dica', 'O cliente achou mais barato? Peça o orçamento dele, com educação, para comparar o mesmo produto.'),
  (12, 'frase', 'Confiança se constrói em minutos e se perde em segundos — cuide de cada resposta.'),
  (13, 'dica', 'Retorno prometido é retorno cumprido no dia combinado — nem depois, nem esquecido.'),
  (14, 'frase', 'Não existe cliente difícil; existe cliente ainda não compreendido.'),
  (15, 'dica', 'Pergunte o prazo do cliente: obra, mudança ou casamento mudam a urgência da indicação.'),
  (16, 'frase', 'A venda começa quando o cliente percebe que você entendeu a casa dele.'),
  (17, 'dica', 'Se o cliente já enviou foto ou projeto, nunca peça de novo: use o que ele já mandou.'),
  (18, 'frase', 'Persistência educada não é insistência: é presença.'),
  (19, 'dica', 'Descreva o benefício na vida do cliente, não só o material da peça.'),
  (20, 'frase', 'Um retorno feito no dia combinado vale mais que dez promessas.'),
  (21, 'dica', 'Quando o cliente trouxer uma referência, trabalhe a partir dela: é o gosto dele falando.'),
  (22, 'frase', 'Você não vende móveis: você entrega o ambiente onde a vida acontece.'),
  (23, 'dica', 'Confirme o que entendeu antes de indicar: resuma o pedido e ouça o “é isso mesmo”.'),
  (24, 'frase', 'Quem conhece o produto de verdade nunca precisa pressionar.'),
  (25, 'dica', 'Anote no CRM cada combinado na hora: memória não é sistema.'),
  (26, 'frase', 'O silêncio depois da pergunta certa vale ouro: deixe o cliente pensar.'),
  (27, 'dica', 'Cliente em dúvida entre duas peças? Compare o que cada uma muda no ambiente dele.'),
  (28, 'frase', 'Atendimento comum se esquece; atendimento memorável se indica.'),
  (29, 'dica', 'Feche cada atendimento com um resumo curto do que ficou combinado.'),
  (30, 'frase', 'Cada não de hoje carrega uma informação para o sim de amanhã.'),
  (31, 'dica', 'Não sabe uma resposta? Diga que vai confirmar — e confirme. Isso constrói confiança.'),
  (32, 'frase', 'Organização de manhã vira venda à tarde.'),
  (33, 'dica', 'Receba o cliente pelo nome e retome o último assunto: continuidade é relacionamento.'),
  (34, 'frase', 'O cliente compra de quem ele sente que vai cuidar dele depois da compra.'),
  (35, 'dica', 'Para um ambiente novo, pergunte o estilo que o cliente imagina antes de abrir o mostruário.'),
  (36, 'frase', 'Pequenas atenções, repetidas, viram reputação.'),
  (37, 'dica', 'Evite apresentar várias peças ao mesmo tempo: uma indicação certeira vale mais que dez opções.'),
  (38, 'frase', 'A melhor propaganda da loja é o seu último atendimento.'),
  (39, 'dica', 'Pergunte quem mais usa o ambiente: crianças, pets e visitas mudam a escolha certa.'),
  (40, 'frase', 'Quem anota, lembra. Quem lembra, encanta.'),
  (41, 'dica', 'Cliente chamou fora do horário? Responda no próximo dia útil, logo cedo, retomando o fio da conversa.'),
  (42, 'frase', 'Venda é consequência de confiança acumulada.'),
  (43, 'dica', 'Mostre a peça no contexto: como ela conversa com o que o cliente já tem em casa.'),
  (44, 'frase', 'Trate cada visita como a única do dia — para o cliente, ela é.'),
  (45, 'dica', 'Surgiu uma objeção de prazo? Entenda a data real do cliente antes de responder.'),
  (46, 'frase', 'O seu entusiasmo pelo ambiente certo é contagiante: use-o.'),
  (47, 'dica', 'Depois da entrega, um retorno curto de satisfação planta a próxima compra — e a indicação.'),
  (48, 'frase', 'Disciplina no retorno vence talento sem rotina.'),
  (49, 'dica', 'Revise suas conversas paradas toda manhã: sempre tem venda dormindo na carteira.'),
  (50, 'frase', 'Um bom dia de vendas começa com a carteira revisada.'),
  (51, 'dica', 'Arquiteto parceiro se cultiva com constância: um contato útil por mês mantém a porta aberta.'),
  (52, 'frase', 'Quem serve bem uma vez, vende para a família inteira.'),
  (53, 'dica', 'O cliente sumiu? Retome com algo útil sobre o ambiente dele, não com um “e aí?”.'),
  (54, 'frase', 'A pressa fecha a conversa; a calma fecha a venda.'),
  (55, 'dica', 'Repare no ambiente do cliente: medidas, luz e circulação guiam a indicação certa.'),
  (56, 'frase', 'Seja a consultora que você gostaria de encontrar ao entrar numa loja.'),
  (57, 'dica', 'Ao apresentar uma campanha da loja, conecte a peça ao ambiente do cliente — não só à oportunidade.'),
  (58, 'frase', 'Resultado é a soma dos dias comuns bem feitos.'),
  (59, 'dica', 'Antes de encerrar o dia, deixe o amanhã pronto: quem você vai chamar, e por quê.')
ON CONFLICT (position) DO NOTHING;

COMMIT;
