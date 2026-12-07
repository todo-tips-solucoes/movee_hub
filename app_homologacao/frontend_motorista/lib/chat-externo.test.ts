/**
 * Teste unitário — lib/chat-externo.ts (chat-motorista 6.1.1).
 *
 *   node --experimental-strip-types --test lib/chat-externo.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urlChatExterno } from './chat-externo.ts';

test('urlChatExterno: vazio, ausente ou so espaco -> null', () => {
  assert.equal(urlChatExterno(undefined), null);
  assert.equal(urlChatExterno(null), null);
  assert.equal(urlChatExterno(''), null);
  assert.equal(urlChatExterno('   '), null);
});

test('urlChatExterno: so https; http, javascript e outros esquemas -> null', () => {
  assert.equal(urlChatExterno('http://chat.exemplo.invalid/e?x=1'), null);
  assert.equal(urlChatExterno('javascript:alert(1)'), null);
  assert.equal(urlChatExterno('data:text/html,x'), null);
  assert.equal(urlChatExterno('//chat.exemplo.invalid'), null);
});

test('urlChatExterno: https mal formada -> null', () => {
  assert.equal(urlChatExterno('https://'), null);
  assert.equal(urlChatExterno('https:// espaco.invalid'), null);
});

test('urlChatExterno: https valida volta inteira (query preservada)', () => {
  assert.equal(urlChatExterno('https://exemplo.invalid/e?x=1'), 'https://exemplo.invalid/e?x=1');
  assert.equal(urlChatExterno('  https://exemplo.invalid/e?x=1 '), 'https://exemplo.invalid/e?x=1');
});
