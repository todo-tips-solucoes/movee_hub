/**
 * Teste unitário — lib/chat-externo.ts (chat-motorista V2).
 *
 *   node --experimental-strip-types --test lib/chat-externo.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urlConversaValida } from './chat-externo.ts';

const OK = 'https://app.chatmasterveloz.com/chat/index.html?c=abc&h=def&api=https%3A%2F%2Fx.invalid';

test('urlConversaValida: URL do contrato passa com a query preservada', () => {
  assert.equal(urlConversaValida(OK), OK);
  assert.equal(urlConversaValida(`  ${OK} `), OK);
});

test('urlConversaValida: nao-string, vazio e malformada -> null', () => {
  for (const v of [undefined, null, 42, {}, '', '   ', 'https://', 'https:// x.invalid']) {
    assert.equal(urlConversaValida(v), null);
  }
});

test('urlConversaValida: esquema diferente de https -> null', () => {
  assert.equal(urlConversaValida(OK.replace('https:', 'http:')), null);
  assert.equal(urlConversaValida('javascript:alert(1)'), null);
  assert.equal(urlConversaValida('//app.chatmasterveloz.com/chat/index.html?c=a&h=b'), null);
});

test('urlConversaValida: host que nao seja exatamente app.chatmasterveloz.com -> null', () => {
  assert.equal(urlConversaValida(OK.replace('app.chatmasterveloz.com', 'evil.invalid')), null);
  assert.equal(urlConversaValida(OK.replace('app.chatmasterveloz.com', 'app.chatmasterveloz.com.evil.invalid')), null);
  assert.equal(urlConversaValida(OK.replace('app.chatmasterveloz.com', 'evil.invalid/@app.chatmasterveloz.com')), null);
  assert.equal(urlConversaValida(OK.replace('//app', '//user:pw@app')), null);
  assert.equal(urlConversaValida(OK.replace('.com/', '.com:8443/')), null);
  assert.equal(urlConversaValida(OK.replace('app.', 'sub.app.')), null);
});

test('urlConversaValida: path diferente de /chat/index.html -> null', () => {
  assert.equal(urlConversaValida(OK.replace('/chat/index.html', '/chat/outra.html')), null);
  assert.equal(urlConversaValida(OK.replace('/chat/index.html', '/chat/index.html/x')), null);
  assert.equal(urlConversaValida(OK.replace('/chat/index.html', '/')), null);
});

test('urlConversaValida: c e h obrigatorios e nao vazios -> senao null', () => {
  const base = 'https://app.chatmasterveloz.com/chat/index.html';
  assert.equal(urlConversaValida(base), null);
  assert.equal(urlConversaValida(`${base}?c=a`), null);
  assert.equal(urlConversaValida(`${base}?h=b`), null);
  assert.equal(urlConversaValida(`${base}?c=&h=b`), null);
  assert.equal(urlConversaValida(`${base}?c=a&h=`), null);
});
