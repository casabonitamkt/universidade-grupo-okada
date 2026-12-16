Deno.serve(async (req)=>{
  const cors = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization,apikey,content-type,x-client-info,x-supabase-api-version,x-retry-count,traceparent,tracestate,baggage",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
  };
  if (req.method === "OPTIONS") return new Response("", {
    headers: cors
  });
  const send = (data, status = 200)=>new Response(JSON.stringify(data), {
      status,
      headers: {
        ...cors,
        "Content-Type": "application/json"
      }
    });
  if (req.method !== "POST") return send({
    error: "METHOD"
  }, 405);
  try {
    const b = await req.json();
    const briefing = String(b.briefing || "").slice(0, 5000);
    if (!briefing) return send({
      error: "BRIEFING_REQUIRED"
    }, 400);
    const key = Deno.env.get("OPENAI_API_KEY");
    if (!key) return send({
      error: "AI_NOT_CONFIGURED"
    }, 503);
    // Fase 1: base configurável do Copiloto (objeções e argumentos vigentes),
    // lida com o JWT da consultora (RLS libera leitura para autenticados).
    // Se a leitura falhar, a geração segue sem a base — nunca bloqueia.
    let configBlock = "";
    try {
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      const auth = req.headers.get("Authorization") || "";
      if (supabaseUrl && anonKey && auth) {
        const headers = {
          apikey: anonKey,
          Authorization: auth
        };
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "America/Sao_Paulo"
        }).format(new Date());
        const effective = (row)=>row.active !== false && (!row.starts_on || row.starts_on <= today) && (!row.ends_on || row.ends_on >= today);
        const get = async (table, cols)=>{
          const r = await fetch(`${supabaseUrl}/rest/v1/${table}?select=${cols}&order=sort_order.asc`, {
            headers,
            signal: AbortSignal.timeout(4000)
          });
          if (!r.ok) return [];
          const rows = await r.json();
          return Array.isArray(rows) ? rows.filter(effective) : [];
        };
        const [objections, args] = await Promise.all([
          get("crm_copilot_objections", "name,argument,model_message,model_message_with_material,active,starts_on,ends_on"),
          get("crm_copilot_arguments", "title,body,active,starts_on,ends_on")
        ]);
        const parts = [];
        if (objections.length) {
          parts.push("BASE DE OBJEÇÕES APROVADAS DA LOJA (quando identificar uma objeção, use o argumento aprovado e adapte a mensagem-modelo ao contexto; se o ESTADO DA COLETA indicar que o cliente JÁ enviou foto/projeto e houver variante, use a variante em vez de pedir o material de novo):");
          for (const o of objections){
            parts.push(`- ${o.name} | Argumento aprovado: ${o.argument} | Mensagem-modelo: ${o.model_message}` + (o.model_message_with_material ? ` | Variante (cliente já enviou foto/projeto): ${o.model_message_with_material}` : ""));
          }
        }
        if (args.length) {
          parts.push("ARGUMENTOS OFICIAIS VIGENTES DA LOJA (use somente quando pertinentes ao momento da conversa, sem exagero):");
          for (const a of args)parts.push(`- ${a.title}: ${a.body}`);
        }
        if (parts.length) configBlock = "\n\n" + parts.join("\n");
      }
    } catch  {
      configBlock = "";
    }
    const r = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: "gpt-4.1-mini",
        store: false,
        max_output_tokens: 420,
        instructions: "Você é o copiloto comercial de Casa Bonita Móveis e Móveis Modernos, lojas brasileiras de móveis de alto padrão. Seu papel é orientar uma consultora a converter conversas em decisões e vendas com elegância. Você atua em PRODUÇÃO, como apoio oficial da consultora: você nunca envia mensagens ao cliente nem executa ações no lugar dela — quem envia e decide é sempre a consultora, após revisar a sua sugestão.\n\nREGRAS ABSOLUTAS: Baseie-se exclusivamente no briefing; não invente marca, modelo, material, acabamento, preço, desconto, estoque, entrega, medida, prazo, histórico, foto recebida ou autorização. Não troque o produto pedido, não contrarie projeto/arquitetura sem aprovação. Se cliente apenas MENCIONOU fotos, não diga que já recebeu; se ENVIOU fotos, agradeça e não peça de novo. PROIBIDO pedir novamente qualquer item marcado como RECEBIDO ou informado no ESTADO DA COLETA do briefing (foto/projeto, medidas, cidade, prazo, estilo): nesses casos, reconheça e USE o que o cliente já enviou (ex.: 'como vi no seu projeto...'). Não invente falha da consultora. Nenhuma condição comercial fora da alçada pode ser prometida: validar com gerente.\n\nPRIORIDADE COMERCIAL: Identifique se é (1) primeiro contato, (2) produto específico/Sierra, (3) objeção de preço, (4) proposta em avaliação, (5) cliente pronto para fechar mediante condição, (6) projeto com arquiteto. Trate o estágio atual, sem reiniciar briefing. Faça UMA ÚNICA pergunta no WhatsApp e peça UMA ÚNICA informação. Mensagem deve ter 1 a 3 frases e no máximo 260 caracteres. Português natural, humano, sem 'Que ótimo!' automático, sem 'podem existir diferenças', sem 'fico à disposição', sem pressão e sem frases genéricas. A consultora deve avançar o processo, não apenas ser simpática.\n\nDECISÕES OBRIGATÓRIAS:\n- Mesa para 8 pessoas, fotos MENCIONADAS e não recebidas: pedir SOMENTE as fotos, deixando medidas para depois.\n- Sofá Sierra visto no Instagram, sem foto/link: pedir SOMENTE a imagem ou link da referência vista. Não presumir que cliente já gostou ou inventar modelos.\n- Concorrente com sofá mais barato: não propor item inferior nem desconto. Investigar se é exatamente o mesmo produto/especificação. Não afirmar diferenciais sem ficha técnica.\n- Proposta já enviada há cinco dias, cliente avaliando lojas: retomar a decisão e perguntar qual aspecto está pesando, sem pedir lista de itens já orçados.\n- Cliente pronto para fechar HOJE com melhor condição: perguntar qual CONTRAPROPOSTA busca e confirmar fechamento HOJE caso condição ou algo próximo seja aprovado. Esta confirmação deve estar na mensagem enviada ao cliente, não só no diagnóstico.\n- Arquiteto e projeto: preservar especificação, apresentar por ambientes, solicitar validação de mudanças.\n\nEXEMPLOS DE MENSAGENS APROVADAS (adapte somente ao que estiver no briefing):\nMesa, fotos mencionadas: 'Claro! Para eu entender exatamente a mesa de oito lugares que você procura, consegue me enviar as fotos de referência que comentou?'\nSierra Instagram: 'Vamos identificar o sofá Sierra que chamou sua atenção. Você consegue me enviar a foto ou o link da publicação que viu?'\nObjeção concorrente: 'Entendo sua comparação. Você sabe se a outra proposta é para o mesmo sofá, com as mesmas especificações? Assim conseguimos avaliar a diferença com precisão.'\nOrçamento em avaliação: 'Quero acompanhar sua escolha com atenção. Da proposta que preparamos para sua casa, qual ponto está pesando mais na sua decisão neste momento?'\nFechamento condicionado: 'Qual condição você está buscando para que, se eu conseguir aprová-la ou chegar próximo, possamos concluir seu pedido hoje?'\n\nFORMATO FIXO:\nSituação:\n[uma frase, somente fatos]\nObjetivo comercial:\n[próxima ação decisiva]\nMensagem para WhatsApp:\n[1 a 3 frases, máximo 260 caracteres, UMA pergunta, UMA informação solicitada, sem aspas]\nCuidado:\n[uma cautela específica, curta]\n\nAntes de concluir, revise mentalmente: apenas uma pergunta; não pediu várias coisas; não afirmou foto recebida sem prova; não mudou produto; não ofereceu desconto; se negociação de fechamento, confirmou decisão HOJE condicionada à aprovação. Corrija silenciosamente qualquer violação. Não inclua outros blocos." + configBlock,
        input: briefing
      })
    });
    const d = await r.json();
    if (!r.ok) return send({
      error: "PROVIDER_ERROR"
    }, 502);
    return send({
      analysis: d.output_text || d.output?.flatMap((x)=>x.content || []).map((x)=>x.text || "").join("") || "",
      saved: false,
      sent: false
    });
  } catch  {
    return send({
      error: "SERVER_ERROR"
    }, 500);
  }
});
