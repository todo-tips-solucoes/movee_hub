/**
 * Teste unitário — lib/chat-externo.ts (chat-motorista V2).
 *
 *   node --experimental-strip-types --test lib/chat-externo.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abrirConversaChat, avisoConversa, erroAberturaChat, urlConversaValida } from './chat-externo.ts';
import { ApiError } from './api-client.ts';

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

test('erroAberturaChat: CMV_OCUPADO espera o Retry-After (padrão 30 s); demais erros não seguram toques', () => {
  assert.deepEqual(erroAberturaChat(new ApiError('x', 429, 'CMV_OCUPADO', undefined, 45)), {
    texto: 'Muitas conversas novas agora. Tente de novo em 45 segundos.', esperaSeg: 45,
  });
  assert.equal(erroAberturaChat(new ApiError('x', 429, 'CMV_OCUPADO')).esperaSeg, 30);
  assert.deepEqual(erroAberturaChat(new ApiError('x', 429, 'LIMITE_EXCEDIDO', undefined, 600)), {
    texto: 'Muitas tentativas. Aguarde um instante e tente de novo.', esperaSeg: 0,
  });
  assert.equal(erroAberturaChat(new ApiError('x', 502)).esperaSeg, 0);
  assert.equal(erroAberturaChat(new Error('rede')).texto, 'Não foi possível abrir o chat. Tente de novo.');
});

test('erroAberturaChat: sem celular (422 CMV_TELEFONE_OBRIGATORIO) explica o cadastro e segura 60 s; toque na espera repete', () => {
  const e = new ApiError('x', 422, 'CMV_TELEFONE_OBRIGATORIO');
  const texto = 'Para usar o chat, seu celular precisa estar no cadastro. Fale com a Movee para atualizar.';
  assert.deepEqual(erroAberturaChat(e), { texto, esperaSeg: 60 });
  assert.equal(erroAberturaChat(e, 12).texto, texto);
  // CMV_OCUPADO na espera mostra o que FALTA, não o total
  assert.equal(erroAberturaChat(new ApiError('x', 429, 'CMV_OCUPADO', undefined, 45), 7).texto,
    'Muitas conversas novas agora. Tente de novo em 7 segundos.');
  // 422 de outro código não vira a mensagem de cadastro
  assert.equal(erroAberturaChat(new ApiError('x', 422, 'VALIDACAO')).esperaSeg, 0);
});

function stubFetch(body: unknown): { corpos: unknown[] } {
  const corpos: unknown[] = [];
  (globalThis as unknown as Record<string, unknown>).fetch = async (_: unknown, init?: RequestInit): Promise<Response> => {
    corpos.push(JSON.parse(String(init?.body)));
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  };
  return { corpos };
}

test('abrirConversaChat: devolve url validada, situacao e setorAtualId; POST leva só { setorId }', async () => {
  const f = stubFetch({ url: OK, situacao: 'em_atendimento', setorAtualId: 9 });
  assert.deepEqual(await abrirConversaChat(83), { url: OK, situacao: 'em_atendimento', setorAtualId: 9 });
  assert.deepEqual(f.corpos, [{ setorId: 83 }]);
  stubFetch({ url: OK, situacao: 'aguardando', setorAtualId: 6 });
  assert.equal((await abrirConversaChat(83)).situacao, 'aguardando');
  stubFetch({ url: OK, situacao: 'aqui', setorAtualId: 83 });
  assert.deepEqual(await abrirConversaChat(83), { url: OK, situacao: 'aqui', setorAtualId: 83 });
});

test('abrirConversaChat: situacao ausente/desconhecida = aqui (navega como antes); setorAtualId inválido = null', async () => {
  stubFetch({ url: OK });
  assert.deepEqual(await abrirConversaChat(1), { url: OK, situacao: 'aqui', setorAtualId: null });
  stubFetch({ url: 'https://evil.invalid/', situacao: 'xpto', setorAtualId: '9' });
  assert.deepEqual(await abrirConversaChat(1), { url: null, situacao: 'aqui', setorAtualId: null });
});

test('avisoConversa: texto por situacao, com o nome do setor atual', () => {
  assert.equal(avisoConversa('aqui', 'Financeiro'), null);
  assert.equal(avisoConversa('em_atendimento', 'Operacional'), 'Sua conversa está com a equipe Operacional. Continue por aqui.');
  assert.equal(avisoConversa('aguardando', 'Financeiro'), 'Sua conversa está aguardando a equipe Financeiro. Continue por aqui.');
  // setor atual fora da lista do app: não inventa nome
  assert.equal(avisoConversa('em_atendimento', undefined), 'Sua conversa está com outra equipe. Continue por aqui.');
  assert.equal(avisoConversa('aguardando', undefined), 'Sua conversa está aguardando outra equipe. Continue por aqui.');
});
