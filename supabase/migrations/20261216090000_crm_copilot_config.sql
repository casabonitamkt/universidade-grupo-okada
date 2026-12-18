-- Copiloto Fase 1 (16/12/2026): conteúdo configurável do Copiloto.
-- Tabelas-fonte única de objeções, temas de qualificação e argumentos oficiais,
-- com vigência (starts_on/ends_on) e ativo/inativo, gerenciáveis pelo Master.
-- Leitura: qualquer usuário autenticado. Escrita: só papel admin (direção).
-- Registro de uso: crm_copilot_generations (sem conteúdo de cliente), já
-- preparada para o log de ações automáticas da Fase 2.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Helper: o usuário atual é direção (perfil admin)?
CREATE OR REPLACE FUNCTION public.crm_is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND role = 'admin'
  )
$$;
REVOKE ALL ON FUNCTION public.crm_is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_is_admin() TO authenticated, service_role;

-- Data de hoje no fuso da operação (para interpretar a vigência).
CREATE OR REPLACE FUNCTION public.crm_copilot_local_today()
RETURNS date
LANGUAGE sql
STABLE
AS $$
  SELECT (now() AT TIME ZONE 'America/Sao_Paulo')::date
$$;
REVOKE ALL ON FUNCTION public.crm_copilot_local_today() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.crm_copilot_local_today() TO authenticated, service_role;

-- ---------------------------------------------------------------- objeções
CREATE TABLE public.crm_copilot_objections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  signals text[] NOT NULL DEFAULT '{}',
  patterns text[] NOT NULL DEFAULT '{}',
  argument text NOT NULL,
  model_message text NOT NULL,
  model_message_with_material text,
  live_tip text,
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  starts_on date,
  ends_on date,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_copilot_objections_window CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);

-- -------------------------------------------------------------------- temas
CREATE TABLE public.crm_copilot_topics (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  name text NOT NULL,
  patterns text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  starts_on date,
  ends_on date,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_copilot_topics_window CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);

-- --------------------------------------------------------------- argumentos
CREATE TABLE public.crm_copilot_arguments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL UNIQUE,
  title text NOT NULL,
  body text NOT NULL,
  patterns text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  starts_on date,
  ends_on date,
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT crm_copilot_arguments_window CHECK (ends_on IS NULL OR starts_on IS NULL OR ends_on >= starts_on)
);

-- ------------------------------------------------------- registro de uso/ações
-- Fase 1 grava event_type='geracao'. A Fase 2 (automação supervisionada) usa a
-- mesma tabela com event_type='acao_automatica', action_type/action_payload e
-- reverted_at para o log auditável com desfazer. Sem conteúdo de cliente.
CREATE TABLE public.crm_copilot_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  consultant_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  lead_id uuid REFERENCES public.crm_pilot_leads(id) ON DELETE SET NULL,
  event_type text NOT NULL DEFAULT 'geracao'
    CHECK (event_type IN ('geracao','acao_automatica')),
  purpose text,
  outcome text CHECK (outcome IN ('gerada','usada','editada','descartada')),
  action_type text,
  action_payload jsonb,
  reverted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX crm_copilot_generations_consultant_idx
  ON public.crm_copilot_generations (consultant_id, created_at DESC);
CREATE INDEX crm_copilot_generations_lead_idx
  ON public.crm_copilot_generations (lead_id, created_at DESC);

-- --------------------------------------------------------------------- RLS
ALTER TABLE public.crm_copilot_objections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_copilot_topics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_copilot_arguments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_copilot_generations ENABLE ROW LEVEL SECURITY;

-- Configuração: leitura para todo usuário autenticado (o front filtra a
-- vigência); escrita só da direção (Master).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['crm_copilot_objections','crm_copilot_topics','crm_copilot_arguments'] LOOP
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', t);
    EXECUTE format('GRANT SELECT ON public.%I TO authenticated, service_role', t);
    EXECUTE format('GRANT INSERT, UPDATE, DELETE ON public.%I TO authenticated', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (true)',
                   t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.crm_is_admin())',
                   t || '_insert_admin', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.crm_is_admin()) WITH CHECK (public.crm_is_admin())',
                   t || '_update_admin', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.crm_is_admin())',
                   t || '_delete_admin', t);
  END LOOP;
END $$;

-- Gerações: a consultora lê/insere/atualiza só as próprias (e só em leads da
-- própria carteira); a direção lê tudo.
REVOKE ALL ON public.crm_copilot_generations FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE ON public.crm_copilot_generations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.crm_copilot_generations TO service_role;

CREATE POLICY crm_copilot_generations_read ON public.crm_copilot_generations
FOR SELECT TO authenticated USING (
  consultant_id = (SELECT auth.uid()) OR public.crm_is_admin()
);
CREATE POLICY crm_copilot_generations_insert ON public.crm_copilot_generations
FOR INSERT TO authenticated WITH CHECK (
  consultant_id = (SELECT auth.uid())
  AND (lead_id IS NULL OR EXISTS (
    SELECT 1 FROM public.crm_pilot_leads l
    WHERE l.id = crm_copilot_generations.lead_id
      AND l.owner_consultant_id = (SELECT auth.uid())
  ))
);
CREATE POLICY crm_copilot_generations_update ON public.crm_copilot_generations
FOR UPDATE TO authenticated USING (
  consultant_id = (SELECT auth.uid())
) WITH CHECK (
  consultant_id = (SELECT auth.uid())
);

-- Feedback das dicas: aceitar também as chaves das objeções da base.
ALTER TABLE public.crm_copilot_tip_feedback
  DROP CONSTRAINT crm_copilot_tip_feedback_tip_kind_check;
ALTER TABLE public.crm_copilot_tip_feedback
  ADD CONSTRAINT crm_copilot_tip_feedback_tip_kind_check
  CHECK (tip_kind IN (
    'medidas','preco','distancia',
    'preco_orcamento','vou_pensar','conjuge','parecido_barato','concorrente',
    'desconto_vista','prazo_entrega','medo_medidas','esperar_promocao',
    'arquiteto_outra_loja','outra_cidade','depois_da_obra'
  ));

COMMIT;
-- Seed da Fase 1: minuta aprovada pelo Bruno em 16/12/2026.
-- Nenhum texto inventa preço, desconto ou prazo; a única frase promocional é a
-- oficial da Troca de Mostruário, com vigência 04/01/2027 a 31/01/2027.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- -------------------------------------------------------------------- temas
INSERT INTO public.crm_copilot_topics (key, name, patterns, sort_order) VALUES
('apresentacao','Apresentação do consultor', ARRAY['\b(?:meu nome e|eu sou|aqui e o|aqui e a)\b'], 10),
('projeto_ou_renovacao','Projeto novo ou renovação', ARRAY['\b(?:projeto novo|novo projeto|reforma|renovacao|renovar)\b'], 20),
('projeto_ou_foto','Projeto ou foto do espaço', ARRAY['\b(?:enviar|mandar|compartilhar)\s+(?:(?:uma|a|o|seu)\s+)?(?:foto|projeto|planta)\b'], 30),
('uso','Uso do espaço ou da peça', ARRAY['\b(?:como (?:vai|pretende) usar|uso do espaco|uso no dia a dia|como sera o uso)\b'], 40),
('ambiente','Ambiente', ARRAY['\b(?:ambiente|sala|quarto|varanda)\b'], 50),
('medidas','Medidas', ARRAY['\b(?:medidas?|largura|altura|profundidade|metragem)\b'], 60),
('estilo_acabamento','Estilo e acabamento', ARRAY['\b(?:estilo|tecidos?|acabamentos?|materiais|cor|cores)\b'], 70),
('investimento','Investimento', ARRAY['\b(?:investimento|orcamento|faixa de valor)\b'], 80),
('prazo','Prazo', ARRAY['\b(?:prazo|data de entrega|quando precisa)\b'], 90),
('proximo_passo','Próximo passo', ARRAY['\b(?:proximo passo|posso retornar|vamos agendar|combinamos)\b'], 100)
ON CONFLICT (key) DO NOTHING;

-- --------------------------------------------------------------- argumentos
INSERT INTO public.crm_copilot_arguments (key, title, body, patterns, sort_order) VALUES
('historia_12_anos','Mais de 12 anos de história',
 'A Casa Bonita tem mais de 12 anos de mercado.',
 ARRAY['12 anos'], 10),
('familia_70_anos','Família há 70 anos no alto padrão',
 'A Casa Bonita vem de uma família que trabalha com móveis de alto padrão há 70 anos.',
 ARRAY['70 anos'], 20),
('showroom_2000','Showroom de 2.000 m² em Umuarama',
 'Showroom de 2.000 m² na Av. Brasil, 3753, em Umuarama. Convide o cliente para conhecer de perto; para quem não pode ir presencialmente, ofereça o tour virtual da loja: https://lojacasabonitamoveis.com.br/tour-loja',
 ARRAY['showroom','2\.000 m','2000 m'], 30),
('tour_virtual','Tour virtual da loja',
 'Tour virtual oficial da loja: https://lojacasabonitamoveis.com.br/tour-loja — o cliente e o arquiteto entram e veem a loja por dentro, com todos os ambientes montados, do jeito que ela está hoje. Use para quem não pode visitar presencialmente e nas objeções de distância e de combinação de ambiente.',
 ARRAY['tour virtual','tour da loja','conhecer a loja'], 35),
('entrega_brasil','Entrega para todo o Brasil',
 'A Casa Bonita entrega para todo o Brasil.',
 ARRAY['todo o brasil'], 40),
('arquiteta_loja','Arquiteta e decorador na loja',
 'A loja conta com arquiteta e decorador para apoiar o cliente no projeto, validar medidas e composição.',
 ARRAY['arquiteta','decorador'], 50),
('marcas_premium','Marcas Sierra e Natuzzi',
 'A Casa Bonita trabalha com marcas premium como Sierra e Natuzzi.',
 ARRAY['sierra','natuzzi'], 60),
('troca_mostruario','Troca de Mostruário (janeiro/2027)',
 'Troca de Mostruário: produtos com até 50% de desconto, a pronta entrega, com entrega para todo o Brasil. Use somente esta frase oficial, sem criar outras condições.',
 ARRAY['troca de mostruario','mostruario'], 70)
ON CONFLICT (key) DO NOTHING;

UPDATE public.crm_copilot_arguments
SET starts_on = DATE '2027-01-04', ends_on = DATE '2027-01-31'
WHERE key = 'troca_mostruario';

-- ----------------------------------------------------------------- objeções
INSERT INTO public.crm_copilot_objections
  (key, name, signals, patterns, argument, model_message, model_message_with_material, live_tip, sort_order) VALUES
('preco_orcamento','Preço / orçamento ("achei caro")',
 ARRAY['achei caro','fora do meu orçamento','preço alto','muito caro','pesado pra mim'],
 ARRAY['achei caro','fora do (?:meu )?orcamento','preco alto','muito caro','pesado pra mim','salgado'],
 'Não discuta o número de imediato. Valide a preocupação, volte ao projeto e ao que a peça entrega (material, construção, garantia, durabilidade) e ofereça revisar a proposta por prioridades com o cliente. Nunca prometa desconto ou condição sem aprovação da gerência.',
 'Entendo, [nome]. Para eu te ajudar a comparar do jeito certo, me envia uma foto do ambiente ou o projeto? Assim indico a peça que faz mais sentido para o seu espaço e para o que você quer investir.',
 'Entendo, [nome]. Como vi no material que você já me enviou, consigo revisar a proposta por prioridades para caber no que você quer investir, sem abrir mão do que é mais importante no projeto. Posso montar essa revisão para você?',
 'Objeção de preço detectada. Não discuta o número: volte ao projeto e ao que a peça entrega, e ofereça revisar a proposta por prioridades.',
 10),
('vou_pensar','"Vou pensar"',
 ARRAY['vou pensar','preciso pensar','vou analisar','vou avaliar','depois eu vejo'],
 ARRAY['vou pensar','preciso pensar','vou analisar','vou avaliar','depois eu vejo'],
 'Respeite o tempo do cliente, mas não deixe a conversa morrer: amarre um próximo passo com data e deixe uma razão concreta para o retorno (revisão da proposta, visita ao showroom, confirmação com a equipe). Nada de urgência artificial.',
 'Claro, [nome], pense com calma. Para não perdermos o fio, posso te chamar na [dia] para saber o que achou e ajustar o que for preciso na proposta?',
 'Claro, [nome], pense com calma. Com o projeto que você já me enviou, deixo a proposta organizada e te chamo na [dia] para revisarmos juntos o que achou. Combinado?',
 '"Vou pensar" detectado. Respeite o tempo do cliente, mas amarre um próximo passo com data antes de encerrar.',
 20),
('conjuge','Precisa falar com o cônjuge',
 ARRAY['falar com meu marido','falar com minha esposa','mostrar para minha esposa','meu marido precisa ver'],
 ARRAY['falar com (?:meu|minha) (?:marido|esposa|mulher|esposo)','(?:marido|esposa) (?:precisa|quer|vai) (?:ver|olhar|aprovar)','mostrar (?:para|pro) (?:meu|minha) (?:marido|esposa)'],
 'Inclua o casal na decisão: convide os dois para conhecer o showroom (ou uma videochamada) e ofereça um resumo curto da proposta para compartilhar. Não pressione uma decisão individual.',
 'Perfeito, [nome], essa decisão é dos dois mesmo. Que tal vocês virem juntos conhecer a peça no nosso showroom de 2.000 m²? Deixo tudo separado para vocês olharem com calma.',
 'Perfeito, [nome]. Com base no projeto que você já me enviou, preparo um resuminho da proposta para você mostrar em casa, e vocês decidem juntos com calma. Quer que eu monte?',
 'Decisão em casal. Convide os dois ao showroom ou ofereça um resumo da proposta para compartilhar.',
 30),
('parecido_barato','"Vi parecido pela metade do preço"',
 ARRAY['vi um parecido mais barato','vi pela metade do preço','mais barato na internet','vi no site por menos'],
 ARRAY['parecido','metade do preco','mais barato (?:na|no|pela) (?:internet|site)','vi (?:um|uma) (?:bem )?mais barato'],
 'Não desqualifique o outro produto. Peça ao cliente o link ou um print do anúncio que ele viu — com leveza, para garantir uma comparação justa — e investigue se é exatamente o mesmo produto e a mesma especificação (modelo, material, medidas, garantia). Se não for, explique a diferença com fatos verificáveis e convide para comparar de perto no showroom. Nunca afirme diferenciais sem ficha técnica.',
 'Entendo a comparação, [nome]! Me manda o link ou um print do anúncio que você viu? Eu confiro se é o mesmo produto — modelo, material e medidas — e comparo com o nosso item por item, com total transparência.',
 'Entendo, [nome]! Me manda o link ou um print do anúncio que você viu? Com o projeto que você já me enviou, confiro se é o mesmo produto para o seu ambiente e comparo as especificações lado a lado.',
 '"Vi parecido mais barato". Investigue se é o mesmo produto e a mesma especificação antes de argumentar diferença.',
 40),
('concorrente','Concorrente mais barato / sem juros',
 ARRAY['a outra loja faz mais barato','parcela sem juros','outra loja me ofereceu','na concorrência está menos'],
 ARRAY['outra loja','concorrenc','sem juros','me ofereceu'],
 'Não entre em leilão de desconto. Reforce o pacote completo (apoio da arquiteta e do decorador no projeto, entrega, montagem e pós-venda da loja) e peça ao cliente o orçamento da outra loja — com leveza, como uma forma de garantir que a comparação seja justa para ele. Confira se é o mesmo produto: mesma marca, material, medidas e o que está incluído. Qualquer condição especial depende de aprovação da gerência.',
 'Entendo, [nome]! Para a comparação ser justa para você, me manda o orçamento que você tem de lá? Eu confiro se é o mesmo produto — marca, material, medidas e o que está incluído — e te mostro lado a lado onde está a diferença.',
 'Entendo, [nome]! Com o projeto que você já me enviou, só falta o orçamento de lá: me manda ele que eu confiro se é o mesmo produto — marca, material, medidas e o que está incluído — e te mostro a comparação lado a lado.',
 'Concorrente citado. Não prometa cobrir preço: compare o pacote completo, item a item.',
 50),
('desconto_vista','Quer desconto à vista',
 ARRAY['desconto à vista','à vista faz por quanto','melhora no pix','desconto no pix'],
 ARRAY['desconto','a vista','avista','no pix'],
 'Acolha o pedido sem prometer percentual. Leve para a proposta formal: monte a proposta completa e apresente a melhor condição dentro da política da loja, com aprovação da gerência.',
 'Consigo verificar a melhor condição para você, [nome]. Deixa eu montar a proposta completa dessa peça e já te apresento com a condição à vista calculada certinho?',
 'Consigo verificar, [nome]. Com o material que você já me enviou, monto a proposta completa e já te apresento com a melhor condição à vista que eu conseguir aprovar. Pode ser?',
 'Pedido de desconto. Não prometa percentual: leve para a proposta formal, com aprovação da gerência.',
 60),
('prazo_entrega','Prazo de entrega longo',
 ARRAY['prazo muito longo','demora muito','preciso para logo','não posso esperar'],
 ARRAY['prazo (?:muito )?longo','demora','demorado','nao posso esperar','preciso (?:disso )?(?:para )?(?:logo|urgente|rapido)'],
 'Explique o motivo do prazo quando for peça sob encomenda (produção e qualidade) e verifique alternativas: pronta entrega e, em janeiro, a Troca de Mostruário. Nunca prometa data sem confirmar com a equipe.',
 'Entendo a pressa, [nome]. Para qual data você precisa da peça? Com isso confirmo com a equipe quais opções atendem ao seu prazo, inclusive as de pronta entrega.',
 'Entendo a pressa, [nome]. Pelo projeto que você já me enviou, verifico com a equipe as opções de pronta entrega que servem para o seu ambiente e te retorno com as datas confirmadas. Para qual data você precisa?',
 'Prazo apertado. Pergunte a data exata e verifique a pronta entrega antes de prometer qualquer data.',
 70),
('medo_medidas','Medo de não caber / não combinar',
 ARRAY['medo de não caber','será que cabe','não sei se combina','tenho medo de errar'],
 ARRAY['nao (?:sei se )?cabe','sera que cabe','medo de (?:nao )?(?:caber|combinar|errar)','nao sei se combina','vai combinar'],
 'Acolha a insegurança e resolva com fatos: medidas do ambiente e foto/projeto permitem à arquiteta da loja validar medidas e composição antes de fechar. Mostre também os ambientes montados no tour virtual da loja (https://lojacasabonitamoveis.com.br/tour-loja) como referência de combinação. É o atendimento consultivo que diferencia a loja.',
 'Essa preocupação é super válida, [nome]. Me envia as medidas do ambiente e uma foto do espaço? Nossa arquiteta valida se a peça cabe e combina antes de você fechar, sem risco.',
 'Essa preocupação é super válida, [nome]. Com o projeto que você já me enviou, nossa arquiteta valida as medidas e a composição da peça no seu ambiente antes de fechar. Quer que eu peça essa validação para você?',
 'Insegurança com medidas ou combinação. Ofereça a validação da arquiteta da loja com a foto e as medidas.',
 80),
('esperar_promocao','Vai esperar promoção / Troca de Mostruário',
 ARRAY['vou esperar uma promoção','vou esperar a troca de mostruário','quando tiver promoção eu compro','vou esperar baixar o preço'],
 ARRAY['esperar (?:uma )?(?:promocao|a troca|baixar)','quando (?:tiver|entrar em) promocao','vou esperar','troca de mostruario'],
 'Fora de campanha: registre o interesse e combine chamar o cliente na abertura da próxima campanha, sem prometer desconto futuro. Durante a Troca de Mostruário (janeiro), use somente a frase oficial e lembre que são peças de mostruário, sujeitas à disponibilidade.',
 'Entendo, [nome]. Quer que eu te avise assim que abrir a próxima campanha? Deixo seu interesse registrado aqui e te chamo em primeira mão.',
 'Entendo, [nome]. Já tenho seu projeto aqui comigo; assim que abrir a próxima campanha, te chamo em primeira mão e já verifico as opções para o seu ambiente. Combinado?',
 'Cliente quer esperar promoção. Registre o interesse e combine o aviso na próxima campanha, sem prometer desconto futuro.',
 90),
('arquiteto_outra_loja','Arquiteto indicou outra loja',
 ARRAY['meu arquiteto indicou outra loja','o arquiteto prefere outra loja','o arquiteto já tem a loja dele'],
 ARRAY['arquiteto (?:indicou|prefere|ja tem)','arquiteta (?:indicou|prefere)'],
 'Respeite o profissional, sem desqualificar ninguém. Convide o arquiteto para conhecer o showroom e o apoio à especificação da Casa Bonita (Arq Conecta); para um primeiro contato à distância, envie o tour virtual da loja (https://lojacasabonitamoveis.com.br/tour-loja), onde ele vê todos os ambientes montados. A decisão continua sendo do cliente, com o arquiteto bem atendido.',
 'Sem problema, [nome], respeitamos totalmente o trabalho do seu arquiteto. Se fizer sentido, convido vocês para conhecerem nosso showroom — e, para já irem vendo os ambientes, te mando o tour virtual da loja: https://lojacasabonitamoveis.com.br/tour-loja. Quer que eu agende uma visita?',
 'Sem problema, [nome]. Pelo projeto que você já me enviou, preparo uma apresentação das opções para você e seu arquiteto avaliarem juntos aqui no showroom. Quer que eu monte?',
 'Arquiteto com outra loja. Respeite o profissional e convide os dois ao showroom.',
 100),
('outra_cidade','Receio de comprar de outra cidade',
 ARRAY['tenho receio de comprar de longe','vocês são de outra cidade','medo de comprar à distância','sou de outra cidade'],
 ARRAY['outra cidade','de longe','a distancia','receio de comprar','medo de comprar'],
 'Acolha a preocupação e use os fatos da loja: mais de 12 anos de mercado, showroom de 2.000 m², entrega para todo o Brasil e acompanhamento humano no WhatsApp, com vídeo da peça antes do envio quando possível. Ofereça o tour virtual oficial (https://lojacasabonitamoveis.com.br/tour-loja) para o cliente conhecer a loja por dentro sem sair de casa. Só mencione frete e prazos confirmados.',
 'Entendo sua preocupação, [nome]. A Casa Bonita tem mais de 12 anos de mercado e entrega para todo o Brasil. Para você conhecer a loja por dentro sem sair de casa, te mando nosso tour virtual: https://lojacasabonitamoveis.com.br/tour-loja — e posso te mostrar a peça por vídeo também. O que te deixaria mais à vontade?',
 'Entendo, [nome]. Pelo material que você já me enviou, cuido de tudo por aqui: te mostro a peça por vídeo, acompanho a entrega para a sua cidade e te atualizo em cada etapa. E você pode conhecer a loja por dentro no tour virtual: https://lojacasabonitamoveis.com.br/tour-loja. O que te deixaria mais à vontade para seguir?',
 'Receio de comprar à distância. Acolha a preocupação, use os fatos da loja e ofereça vídeo da peça e a explicação da entrega.',
 110),
('depois_da_obra','"Depois da obra eu vejo"',
 ARRAY['depois da obra eu vejo','quando a obra terminar','ainda estou em obra','a obra não acabou'],
 ARRAY['depois da obra','quando a obra (?:terminar|acabar)','ainda (?:estou|esta) em obra','obra (?:nao )?acabou'],
 'Não force a venda fora de hora: amarre o retorno ao cronograma da obra do cliente. Pergunte a fase atual e combine a data de retomada, deixando projeto e foto já registrados para a conversa continuar de onde parou.',
 'Perfeito, [nome], faz sentido ver isso com a obra mais adiantada. Em que fase ela está agora? Deixo tudo registrado e te chamo na época certa para retomarmos de onde paramos.',
 'Perfeito, [nome]. Seu projeto já está aqui comigo, registrado. Em que fase a obra está? Te chamo na época certa e retomamos direto para as peças do seu ambiente.',
 'Cliente em obra. Amarre o retorno ao cronograma da obra e deixe o próximo passo com data.',
 120)
ON CONFLICT (key) DO NOTHING;

COMMIT;
