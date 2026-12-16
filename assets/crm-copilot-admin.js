(function (global) {
  'use strict';
  // Master — "Copiloto · Temas e argumentos" (Fase 1).
  // A direção cria, edita, ativa/desativa e define a vigência dos temas de
  // qualificação, argumentos oficiais e objeções do Copiloto, sem código.
  // A escrita é protegida por RLS no banco (só perfil admin); consultoras
  // apenas leem o efeito (medidor, checklist e sugestões).
  const make = (tag, text) => {
    const e = document.createElement(tag);
    if (text != null) e.textContent = String(text);
    return e;
  };
  const slugify = value => String(value || '')
    .normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48) || 'item';
  const lines = value => String(value || '').split('\n').map(s => s.trim()).filter(Boolean);
  const fmtDate = iso => iso ? String(iso).split('-').reverse().join('/') : '';
  const windowLabel = item => {
    if (item.starts_on && item.ends_on) return 'vigência ' + fmtDate(item.starts_on) + ' a ' + fmtDate(item.ends_on);
    if (item.starts_on) return 'a partir de ' + fmtDate(item.starts_on);
    if (item.ends_on) return 'até ' + fmtDate(item.ends_on);
    return 'sem vigência definida';
  };

  const KINDS = {
    topics: {
      table: 'crm_copilot_topics', title: 'Temas de qualificação',
      hint: 'O que a consultora precisa cobrir em todo atendimento. O medidor e o checklist contam a menção nas mensagens da consultora.',
      nameField: 'name', nameLabel: 'Nome do tema',
      fields: [
        {name: 'patterns', label: 'Palavras/padrões de detecção (um por linha)', type: 'lines', from: item => (item.patterns || []).join('\n')},
      ],
    },
    arguments: {
      table: 'crm_copilot_arguments', title: 'Argumentos oficiais',
      hint: 'Fatos e argumentos da loja que a IA pode usar e que entram no medidor quando têm padrões de detecção. Campanhas entram e saem sozinhas pela vigência.',
      nameField: 'title', nameLabel: 'Título do argumento',
      fields: [
        {name: 'body', label: 'Texto do argumento', type: 'area', from: item => item.body || ''},
        {name: 'patterns', label: 'Palavras/padrões de detecção (um por linha, opcional)', type: 'lines', from: item => (item.patterns || []).join('\n')},
      ],
    },
    objections: {
      table: 'crm_copilot_objections', title: 'Objeções e quebras aprovadas',
      hint: 'Quando o cliente demonstra uma objeção, a IA usa o argumento aprovado e adapta a mensagem-modelo. A variante é usada quando o cliente já enviou foto/projeto.',
      nameField: 'name', nameLabel: 'Nome da objeção',
      fields: [
        {name: 'signals', label: 'Sinais do cliente (frases típicas, uma por linha)', type: 'lines', from: item => (item.signals || []).join('\n')},
        {name: 'patterns', label: 'Padrões de detecção (um por linha)', type: 'lines', from: item => (item.patterns || []).join('\n')},
        {name: 'argument', label: 'Argumento aprovado', type: 'area', from: item => item.argument || ''},
        {name: 'model_message', label: 'Mensagem-modelo (copiar e colar)', type: 'area', from: item => item.model_message || ''},
        {name: 'model_message_with_material', label: 'Variante — cliente já enviou foto/projeto (opcional)', type: 'area', from: item => item.model_message_with_material || ''},
        {name: 'live_tip', label: 'Dica ao vivo (curta, opcional)', type: 'area', from: item => item.live_tip || ''},
      ],
    },
  };

  function create({container, client, onChange}) {
    let data = {topics: [], arguments: [], objections: []};
    let editing = null; // {kind, id|null}
    let pending = false;

    const status = make('p', 'Carregando a configuração do Copiloto…');
    status.setAttribute('role', 'status');
    const sectionsRoot = make('div');
    container.replaceChildren(
      make('h2', 'Copiloto · Temas e argumentos'),
      make('p', 'Edite aqui o que o Copiloto cobra em todo atendimento e o que ele sugere nas objeções. Item inativo ou fora da vigência sai sozinho do medidor, do checklist e das sugestões da IA. Exemplo: o argumento da Troca de Mostruário fica vigente só de 04/01/2027 a 31/01/2027. Nenhum texto pode inventar preço, desconto ou prazo além da frase oficial vigente.'),
      status, sectionsRoot);

    function notifyChange() { if (typeof onChange === 'function') { try { onChange(); } catch { /* sem efeito */ } } }

    function fieldInput(field, item) {
      const input = field.type === 'lines' || field.type === 'area'
        ? make('textarea') : make('input');
      if (input.tagName === 'TEXTAREA') { input.rows = field.type === 'lines' ? 3 : 2; }
      else input.type = 'text';
      input.value = item ? field.from(item) : '';
      input.style.width = '100%';
      input.dataset.field = field.name;
      return input;
    }

    function formFor(kind, item) {
      const cfg = KINDS[kind];
      const form = make('form');
      form.className = 'panel';
      form.style.marginTop = '10px';
      const title = make('h3', (item ? 'Editar: ' : 'Novo item em ') + (item ? (item[cfg.nameField] || '') : cfg.title));
      form.append(title);
      const grid = make('div');
      const nameInput = make('input');
      nameInput.type = 'text'; nameInput.required = true; nameInput.style.width = '100%';
      nameInput.value = item ? (item[cfg.nameField] || '') : '';
      nameInput.dataset.field = cfg.nameField;
      const nameLabel = make('label', cfg.nameLabel); nameLabel.append(nameInput);
      grid.append(nameLabel);
      const inputs = {[cfg.nameField]: nameInput};
      for (const field of cfg.fields) {
        const input = fieldInput(field, item);
        const label = make('label', field.label); label.append(input);
        grid.append(label);
        inputs[field.name] = input;
      }
      const orderInput = make('input');
      orderInput.type = 'number'; orderInput.value = item ? (item.sort_order || 0) : 0;
      orderInput.dataset.field = 'sort_order';
      const orderLabel = make('label', 'Ordem'); orderLabel.append(orderInput);
      const startInput = make('input');
      startInput.type = 'date'; startInput.value = item && item.starts_on ? item.starts_on : '';
      startInput.dataset.field = 'starts_on';
      const startLabel = make('label', 'Vigência — início (opcional)'); startLabel.append(startInput);
      const endInput = make('input');
      endInput.type = 'date'; endInput.value = item && item.ends_on ? item.ends_on : '';
      endInput.dataset.field = 'ends_on';
      const endLabel = make('label', 'Vigência — fim (opcional)'); endLabel.append(endInput);
      const activeInput = make('input');
      activeInput.type = 'checkbox'; activeInput.checked = item ? item.active !== false : true;
      activeInput.dataset.field = 'active';
      const activeLabel = make('label', ' Ativo'); activeLabel.prepend(activeInput);
      grid.append(orderLabel, startLabel, endLabel, activeLabel);
      form.append(grid);
      const feedback = make('p'); feedback.setAttribute('role', 'status');
      const save = make('button', item ? 'Salvar alterações' : 'Criar item');
      save.type = 'submit'; save.className = 'refresh';
      const cancel = make('button', 'Cancelar');
      cancel.type = 'button'; cancel.className = 'refresh';
      cancel.onclick = () => { editing = null; render(); };
      form.append(save, cancel, feedback);
      form.onsubmit = async event => {
        event.preventDefault();
        if (pending) return;
        pending = true; save.disabled = true; feedback.textContent = 'Salvando…';
        try {
          const {data: userData} = await client.auth.getUser();
          const payload = {
            [cfg.nameField]: nameInput.value.trim(),
            sort_order: Number(orderInput.value) || 0,
            starts_on: startInput.value || null,
            ends_on: endInput.value || null,
            active: activeInput.checked,
            updated_by: userData && userData.user ? userData.user.id : null,
            updated_at: new Date().toISOString(),
          };
          if (!payload[cfg.nameField]) throw new Error('Informe o nome/título do item.');
          if (payload.starts_on && payload.ends_on && payload.ends_on < payload.starts_on)
            throw new Error('A vigência final não pode ser anterior ao início.');
          for (const field of cfg.fields) {
            payload[field.name] = field.type === 'lines' ? lines(inputs[field.name].value) : inputs[field.name].value.trim();
          }
          if (item) {
            const {error} = await client.from(cfg.table).update(payload).eq('id', item.id);
            if (error) throw error;
          } else {
            let key = slugify(payload[cfg.nameField]);
            const existing = new Set(data[kind].map(row => row.key));
            if (existing.has(key)) { let n = 2; while (existing.has(key + '_' + n)) n++; key = key + '_' + n; }
            const {error} = await client.from(cfg.table).insert({...payload, key});
            if (error) throw error;
          }
          editing = null;
          feedback.textContent = 'Salvo.';
          await load();
          notifyChange();
        } catch (error) {
          feedback.textContent = 'Não foi possível salvar. ' + (error && error.message ? error.message : 'Verifique se sua conta é da direção.');
        } finally { pending = false; save.disabled = false; }
      };
      return form;
    }

    function rowFor(kind, item) {
      const cfg = KINDS[kind];
      const card = make('article');
      card.className = 'panel'; card.style.marginTop = '10px';
      const state = item.active === false ? 'Inativo' : 'Ativo';
      card.append(
        make('h3', item[cfg.nameField] || '(sem nome)'),
        make('p', state + ' · ' + windowLabel(item) + ' · ordem ' + (item.sort_order || 0)));
      const edit = make('button', 'Editar');
      edit.type = 'button'; edit.className = 'refresh';
      edit.onclick = () => { editing = {kind, id: item.id}; render(); };
      const toggle = make('button', item.active === false ? 'Ativar' : 'Desativar');
      toggle.type = 'button'; toggle.className = 'refresh';
      toggle.onclick = async () => {
        if (pending) return;
        pending = true; toggle.disabled = true;
        try {
          const {data: userData} = await client.auth.getUser();
          const {error} = await client.from(cfg.table)
            .update({active: item.active === false, updated_by: userData && userData.user ? userData.user.id : null, updated_at: new Date().toISOString()})
            .eq('id', item.id);
          if (error) throw error;
          await load();
          notifyChange();
        } catch (error) {
          status.textContent = 'Não foi possível alterar o item. ' + (error && error.message ? error.message : '');
        } finally { pending = false; }
      };
      card.append(edit, toggle);
      if (editing && editing.kind === kind && editing.id === item.id) card.append(formFor(kind, item));
      return card;
    }

    function render() {
      sectionsRoot.replaceChildren();
      for (const kind of Object.keys(KINDS)) {
        const cfg = KINDS[kind];
        const section = make('section');
        section.append(make('h3', cfg.title), make('p', cfg.hint));
        const add = make('button', 'Novo item');
        add.type = 'button'; add.className = 'refresh';
        add.onclick = () => { editing = {kind, id: null}; render(); };
        section.append(add);
        if (editing && editing.kind === kind && editing.id === null) section.append(formFor(kind, null));
        for (const item of data[kind]) section.append(rowFor(kind, item));
        if (!data[kind].length) section.append(make('p', 'Nenhum item cadastrado.'));
        sectionsRoot.append(section);
      }
    }

    async function load() {
      try {
        const results = {};
        for (const kind of Object.keys(KINDS)) {
          const {data: rows, error} = await client.from(KINDS[kind].table)
            .select('*').order('sort_order', {ascending: true});
          if (error) throw error;
          results[kind] = rows || [];
        }
        data = results;
        const total = data.topics.length + data.arguments.length + data.objections.length;
        status.textContent = total + ' item(ns) na configuração do Copiloto. Só a direção edita; as consultoras veem apenas o efeito no atendimento.';
        render();
      } catch (error) {
        status.textContent = 'Não foi possível carregar a configuração do Copiloto. ' + (error && error.message ? error.message : '');
      }
    }

    function reset() { editing = null; }
    return Object.freeze({load, reset, dispose: reset});
  }

  global.CrmCopilotAdmin = Object.freeze({create});
})(window);
