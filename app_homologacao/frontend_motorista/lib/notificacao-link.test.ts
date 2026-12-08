/**
 * Teste unitário — lib/notificacao-link.ts (tasks.md 6.5.1).
 *
 *   node --experimental-strip-types --test lib/notificacao-link.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkPermitido } from './notificacao-link.ts';

test('linkPermitido: aceita cada rota da allowlist', () => {
  assert.equal(linkPermitido('/adiantamento'), '/adiantamento');
  assert.equal(linkPermitido('/adiantamento/123'), '/adiantamento/123');
  assert.equal(linkPermitido('/conta-bancaria'), '/conta-bancaria');
  assert.equal(linkPermitido('/avisos/45'), '/avisos/45');
  assert.equal(linkPermitido('/repasse'), '/repasse');
  assert.equal(linkPermitido('/campanhas/12'), '/campanhas/12');
  assert.equal(linkPermitido('/chat'), '/chat');
  assert.equal(linkPermitido('/chat?setor=6'), '/chat?setor=6');
});

test('linkPermitido: recusa null/undefined/vazio', () => {
  assert.equal(linkPermitido(null), null);
  assert.equal(linkPermitido(undefined), null);
  assert.equal(linkPermitido(''), null);
});

test('linkPermitido: recusa rota fora da allowlist (defesa em profundidade)', () => {
  assert.equal(linkPermitido('/admin'), null);
  assert.equal(linkPermitido('https://evil.example/adiantamento'), null);
  assert.equal(linkPermitido('/adiantamento/abc'), null);
  assert.equal(linkPermitido('/avisos/'), null);
  assert.equal(linkPermitido('/campanhas/abc'), null);
  assert.equal(linkPermitido('/campanhas/'), null);
  assert.equal(linkPermitido('/chat/1'), null);
  assert.equal(linkPermitido('/chats'), null);
  assert.equal(linkPermitido('/chat?setor=1&x=evil'), null);
  assert.equal(linkPermitido('/chat?x=evil&setor=1'), null);
  assert.equal(linkPermitido('/chat?setor=abc'), null);
  assert.equal(linkPermitido('/chat?setor=1234567890'), null); // > 9 dígitos: o CHECK do banco e o backend recusam
  assert.equal(linkPermitido('/chat?setor='), null);
  assert.equal(linkPermitido('/chat?setor=1#x'), null);
  assert.equal(linkPermitido('/chat?setor=1\n'), null);
  assert.equal(linkPermitido('https://evil.example/chat?setor=1'), null);
  assert.equal(linkPermitido('//evil.example'), null);
  assert.equal(linkPermitido('/qualquer'), null);
});
