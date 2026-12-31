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
    // ------------------------------------------------------------------
    // Fase 2 — fechamento do atendimento: motor de automação supervisionada
    // + análise pós-atendimento com nota (rubrica aprovada em 16/12/2026).
    // Regras invioláveis: nunca envia mensagem; nunca passa/inventa valores;
    // nunca marca ganho/perdido; nunca apaga; retorno só com data/ação
    // sustentadas pela conversa; sem evidência -> sem ação.
    if (b.action === "fechamento") {
      const supabaseUrl = Deno.env.get("SUPABASE_URL");
      const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
      const auth = req.headers.get("Authorization") || "";
      if (!supabaseUrl || !anonKey || !auth) return send({ error: "SESSION_REQUIRED" }, 401);
      const leadId = String(b.lead_id || "");
      if (!/^[0-9a-f-]{36}$/i.test(leadId)) return send({ error: "LEAD_REQUIRED" }, 400);
      const restHeaders = { ["api"+"key"]: anonKey, Authorization: auth, "Content-Type": "application/json" };
      const rest = async (path, opts = {}) => {
        const r = await fetch(`${supabaseUrl}/rest/v1/${path}`, { headers: restHeaders, signal: AbortSignal.timeout(6000), ...opts });
        const text = await r.text();
        let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { ok: r.ok, status: r.status, data };
      };
      const userRes = await fetch(`${supabaseUrl}/auth/v1/user`, { headers: restHeaders, signal: AbortSignal.timeout(6000) });
      if (!userRes.ok) return send({ error: "SESSION_REQUIRED" }, 401);
      const user = await userRes.json();
      const leadRes = await rest(`crm_pilot_leads?id=eq.${leadId}&select=id,stage,next_contact_on,next_contact_action,owner_consultant_id`);
      const lead = Array.isArray(leadRes.data) ? leadRes.data[0] : null;
      if (!leadRes.ok || !lead) return send({ error: "LEAD_NOT_FOUND" }, 404);
      if (lead.owner_consultant_id !== user.id) return send({ error: "LEAD_NOT_OWNED" }, 403);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
      const trocaVigente = today >= "2027-01-04" && today <= "2027-01-31";
      // Tempo de resposta: só entra com dados reais passados pelo navegador
      // (gaps cliente->consultora calculados dos horários das mensagens).
      let timing = null;
      if (b.timing && Number.isFinite(Number(b.timing.count)) && Number(b.timing.count) >= 1 && Number.isFinite(Number(b.timing.avg_minutes)) && Number.isFinite(Number(b.timing.max_minutes))) {
        timing = { count: Math.floor(Number(b.timing.count)), avg: Math.max(0, Number(b.timing.avg_minutes)), max: Math.max(0, Number(b.timing.max_minutes)) };
      }
      const materialRecebido = /foto\/projeto RECEBIDO/.test(briefing);
      const prompt = [
        "Você é o Copiloto da Casa Bonita avaliando o FECHAMENTO de um atendimento já realizado por uma consultora. Responda SOMENTE com um JSON válido, sem markdown, neste formato exato:",
        '{"criteria":[{"key":"apresentacao","applicable":true,"obtained":0,"evidence":"trecho curto que sustenta"}], "stage_change":null, "return_created":null, "summary":"uma frase"}',
        "CRITÉRIOS (key, peso): apresentacao 10 (consultora se apresentou com nome+loja no início); foto 10 (buscou/obteve foto do ambiente; se o ESTADO DA COLETA diz foto/projeto RECEBIDO, obtained=10); projeto 10 (buscou/obteve projeto/medidas; idem se já constava); troca 10 (falou da Troca de Mostruário usando só a frase oficial: produtos com até 50% de desconto, a pronta entrega, entrega para todo o Brasil); entendeu 20 (entendeu o que o cliente precisa com perguntas certas e indicou a solução direta para o caso, não um monte de fotos aleatórias; se pediu de novo foto/projeto que já constava, obtained deve ser baixo); objecoes 10 (applicable=false se NÃO houve objeção nenhuma; se houve, avaliou se quebrou com argumentos sem inventar valor/condição); tempo 10 (NÃO avalie: deixe applicable=false, obtained=0, evidence vazia — é calculado pelo sistema); proximo_passo 10 (não fechou na hora -> deixou próximo passo agendado COM DATA combinada com o cliente; applicable=false se a venda foi concluída na conversa); fechamento 10 (conduziu ao fechamento: apresentou proposta e perguntou pela decisão).",
        "obtained é inteiro de 0 até o peso do critério. evidence: trecho/momento curto do atendimento que sustenta a nota (obrigatório quando applicable=true). Sem evidência no briefing, obtained=0.",
        "A nota é do ATENDIMENTO, não da venda: cliente que não fechou pode ter nota alta se o processo foi bem feito.",
        "AÇÕES AUTOMÁTICAS (supervisionadas, a consultora pode desfazer):",
        "- stage_change: {\"to_stage\":\"...\",\"reason\":\"motivo curto com evidência\"} SOMENTE se a conversa sustenta mover a etapa. Etapas válidas: novo, em_atendimento, levantamento, orcamento_a_elaborar, proposta, followup, negociacao. NUNCA ganho, NUNCA perdido. Etapa atual do lead: " + lead.stage + ". Se a etapa atual já reflete a conversa, null.",
        "- return_created: {\"next_contact_on\":\"AAAA-MM-DD\",\"next_contact_action\":\"ação curta\",\"reason\":\"motivo com evidência\"} SOMENTE se o cliente COMBINOU uma data/ação de retorno na conversa (data explícita ou dia da semana inequívoco a partir de hoje, " + today + "). Nunca invente combinado. Se já existe retorno registrado no CRM ou a conversa não combinou data, null.",
        "Nunca sugira enviar mensagem, valores, descontos ou condições: isso não faz parte desta análise.",
        "BRIEFING DO ATENDIMENTO:",
        briefing
      ].join("\n");
      const ai = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: ["Bearer", key].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-4.1-mini", store: false, max_output_tokens: 950, instructions: "Você avalia atendimentos comerciais com rigor e só afirma o que o briefing sustenta. Sua saída é exclusivamente o JSON pedido, sem texto fora dele.", input: prompt })
      });
      const aiData = await ai.json();
      if (!ai.ok) return send({ error: "PROVIDER_ERROR" }, 502);
      const rawText = aiData.output_text || aiData.output?.flatMap((x) => x.content || []).map((x) => x.text || "").join("") || "";
      let parsed = null;
      try { parsed = JSON.parse(rawText.replace(/```json|```/g, "").trim()); } catch { parsed = null; }
      if (!parsed || !Array.isArray(parsed.criteria)) return send({ error: "ANALYSIS_INVALID" }, 502);
      const DEFS = [
        ["apresentacao", "Apresentação", 10], ["foto", "Foto do ambiente", 10], ["projeto", "Projeto", 10],
        ["troca", "Troca de Mostruário", 10], ["entendeu", "Entendeu e indicou a solução direta", 20],
        ["objecoes", "Quebra de objeções", 10], ["tempo", "Tempo de resposta", 10],
        ["proximo_passo", "Próximo passo agendado", 10], ["fechamento", "Tentativa de fechamento", 10]
      ];
      const byKey = new Map(parsed.criteria.map((c) => [String(c?.key || ""), c]));
      const criteria = [];
      let applicablePoints = 0, obtainedPoints = 0;
      for (const [ckey, label, max] of DEFS) {
        const m = byKey.get(ckey) || {};
        let applicable = m.applicable !== false;
        let obtained = Math.max(0, Math.min(max, Math.round(Number(m.obtained) || 0)));
        let evidence = String(m.evidence || "").slice(0, 400);
        if (ckey === "troca" && !trocaVigente) { applicable = false; obtained = 0; evidence = "Fora da vigência da Troca de Mostruário (janeiro/2027): critério fora da conta."; }
        if (ckey === "tempo") {
          if (!timing) { applicable = false; obtained = 0; evidence = "Sem horários de mensagens suficientes para medir: critério fora da conta."; }
          else {
            applicable = true;
            obtained = timing.avg <= 15 ? 10 : timing.avg <= 60 ? 8 : timing.avg <= 180 ? 5 : timing.avg <= 360 ? 3 : 0;
            evidence = `Tempo médio de resposta de ${Math.round(timing.avg)} min em ${timing.count} resposta(s) da consultora; maior espera de ${Math.round(timing.max)} min (medido dos horários reais das mensagens).`;
          }
        }
        if ((ckey === "foto" || ckey === "projeto") && materialRecebido) {
          applicable = true; obtained = max;
          evidence = "Foto/projeto já constava no atendimento (ESTADO DA COLETA: recebido) — critério cumprido sem precisar pedir de novo.";
        }
        if (applicable && !evidence) evidence = "Não identificado no atendimento.";
        if (!applicable) obtained = 0;
        if (applicable) { applicablePoints += max; obtainedPoints += obtained; }
        criteria.push({ key: ckey, label, max_points: max, applicable, obtained_points: applicable ? obtained : 0, evidence });
      }
      if (!applicablePoints) return send({ error: "ANALYSIS_INVALID" }, 502);
      const score = Math.round((obtainedPoints / applicablePoints) * 10000) / 100;
      // ------------------------- motor: validar e executar ações
      const actionsApplied = [];
      let preservedChanges = false;
      const patchLead = async (values, filters = {}) => {
        // Compare os campos na própria gravação: a consultora pode editar enquanto a IA responde.
        const query = new URLSearchParams({
          id: `eq.${leadId}`, owner_consultant_id: `eq.${user.id}`, stage: `eq.${lead.stage}`, ...filters,
        });
        const patch = await rest(`crm_pilot_leads?${query}`, {
          method: "PATCH", headers: { ...restHeaders, Prefer: "return=representation" }, body: JSON.stringify(values),
        });
        if (!patch.ok || !Array.isArray(patch.data)) return false;
        if (patch.data.length) return true;
        preservedChanges = true;
        return false;
      };
      const closed = ["ganho", "perdido"].includes(lead.stage);
      if (!closed && parsed.stage_change && typeof parsed.stage_change === "object") {
        const toStage = String(parsed.stage_change.to_stage || "");
        const reason = String(parsed.stage_change.reason || "").trim().slice(0, 300);
        const allowed = ["novo", "em_atendimento", "levantamento", "orcamento_a_elaborar", "proposta", "followup", "negociacao"];
        if (allowed.includes(toStage) && toStage !== lead.stage && reason && await patchLead({ stage: toStage })) {
          const payload = { from_stage: lead.stage, to_stage: toStage, reason };
          lead.stage = toStage;
          const log = await rest("crm_copilot_generations", { method: "POST", headers: { ...restHeaders, Prefer: "return=representation" }, body: JSON.stringify({ consultant_id: user.id, lead_id: leadId, event_type: "acao_automatica", action_type: "stage_change", action_payload: payload }) });
          if (log.ok) actionsApplied.push({ action_type: "stage_change", action_payload: payload });
        }
      }
      if (!closed && !lead.next_contact_on && parsed.return_created && typeof parsed.return_created === "object") {
        const on = String(parsed.return_created.next_contact_on || "");
        const actionText = String(parsed.return_created.next_contact_action || "").trim().slice(0, 120);
        const reason = String(parsed.return_created.reason || "").trim().slice(0, 300);
        const validDate = /^\d{4}-\d{2}-\d{2}$/.test(on) && on >= today && on <= "2027-12-31" && !Number.isNaN(Date.parse(on + "T12:00:00Z"));
        if (validDate && actionText && reason) {
          const applied = await patchLead({ next_contact_on: on, next_contact_action: actionText }, {
            next_contact_on: "is.null",
            next_contact_action: lead.next_contact_action == null ? "is.null" : `eq.${lead.next_contact_action}`,
          });
          if (applied) {
            // O trigger crm_record_return_task cria a linha em crm_return_tasks
            // a partir de next_contact_on/next_contact_action do lead.
            const payload = { next_contact_on: on, next_contact_action: actionText, reason };
            const log = await rest("crm_copilot_generations", { method: "POST", headers: { ...restHeaders, Prefer: "return=representation" }, body: JSON.stringify({ consultant_id: user.id, lead_id: leadId, event_type: "acao_automatica", action_type: "return_created", action_payload: payload }) });
            if (log.ok) actionsApplied.push({ action_type: "return_created", action_payload: payload });
          }
        }
      }
      const summary = String(parsed.summary || "").slice(0, 400);
      let saved = false;
      const ins = await rest("crm_copilot_analyses", { method: "POST", headers: { ...restHeaders, Prefer: "return=minimal" }, body: JSON.stringify({ lead_id: leadId, consultant_id: user.id, score, applicable_points: applicablePoints, obtained_points: obtainedPoints, criteria, summary }) });
      saved = ins.ok;
      return send({ mode: "fechamento", score, applicable_points: applicablePoints, obtained_points: obtainedPoints, criteria, summary, actions_applied: actionsApplied, preserved_changes: preservedChanges, saved, sent: false });
    }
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
