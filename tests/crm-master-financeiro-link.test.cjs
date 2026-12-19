'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const master = fs.readFileSync(path.join(__dirname, '..', 'crm-master.html'), 'utf8');
const URL_FINANCEIRO = 'https://casa-bonita-cadastro-demo.vercel.app/financeiro.html';

test('Master: item Financeiro na lateral abre o portal financeiro em nova aba', () => {
  const nav = master.match(/<nav class="nav" id="nav"[\s\S]*?<\/nav>/);
  assert.ok(nav, 'nav do Master encontrada');
  const link = nav[0].match(/<a class="nav-link"[^>]*>[\s\S]*?Financeiro<\/a>/);
  assert.ok(link, 'link Financeiro presente dentro da nav');
  assert.ok(link[0].includes(`href="${URL_FINANCEIRO}"`), 'href aponta para o portal financeiro');
  assert.ok(link[0].includes('target="_blank"'), 'abre em nova aba');
  assert.ok(link[0].includes('rel="noopener"'), 'rel noopener presente');
  assert.ok(!link[0].includes('data-view'), 'link externo não participa da troca de telas');
});

test('Master: link Financeiro aparece uma única vez e só no Master', () => {
  assert.equal(master.split(URL_FINANCEIRO).length - 1, 1, 'URL aparece uma vez no crm-master.html');
  for (const outra of ['crm-piloto.html', 'marketing-tarefas.html']) {
    const html = fs.readFileSync(path.join(__dirname, '..', outra), 'utf8');
    assert.ok(!html.includes(URL_FINANCEIRO), `${outra} não contém o link do Financeiro`);
  }
});
