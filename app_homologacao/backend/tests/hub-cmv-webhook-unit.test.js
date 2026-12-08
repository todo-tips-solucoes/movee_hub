'use strict';
/** routes/cmv-webhook.js — node --test tests/hub-cmv-webhook-unit.test.js */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const express = require('express');
const fixture = require('./fixtures/cmv-aviso-resposta-atendente.json');
const { criarRouterWebhook } = require('../routes/cmv-webhook');

const CHAVE = 'CHAVE-FALSA-DO-TESTE';
const env = {};
let rpcs; let rpcResp; let logs; let server; let base;
const log = { warn: (m) => logs.push(String(m)), info: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)) };
const rpc = async (nome, args) => {
  rpcs.push({ nome, args });
  if (rpcResp instanceof Error) throw rpcResp;
  return rpcResp;
};

before(async () => {
  const app = express();
  // igual ao server.js: o parser global NÃO pode consumir o corpo desta rota (ela vem antes dele)
  app.use('/api/v1/integracoes/cmv/webhook', criarRouterWebhook({ rpc, env, log }));
  app.use(express.json());
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1/integracoes/cmv/webhook`;
});
after(() => server.close());
beforeEach(() => { rpcs = []; rpcResp = 'push'; env.CMV_EMPRESA_TOKEN = CHAVE; logs = []; });

const assinar = (corpo) => `sha256=${crypto.createHmac('sha256', CHAVE).update(corpo).digest('hex')}`;
async function enviar(objOuTexto, { assinatura, semAssinatura = false } = {}) {
  const corpo = typeof objOuTexto === 'string' ? objOuTexto : JSON.stringify(objOuTexto);
  const headers = { 'content-type': 'application/json' };
  if (!semAssinatura) headers['x-assinatura-conexao'] = assinatura ?? assinar(corpo);
  const r = await fetch(base, { method: 'POST', headers, body: corpo });
  return { status: r.status, json: await r.json().catch(() => null) };
}
const com = (extra) => ({ ...fixture, ...extra });

test('assinatura certa → RPC com push=true e as duas formas do telefone', async () => {
  const r = await enviar(fixture);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { resultado: 'push' });
  assert.deepEqual(rpcs, [{
    nome: 'hub_cmv_webhook_registrar',
    args: { p_evento_id: fixture.eventoId, p_telefones: ['554199999999', '5541999999999'], p_push: true },
  }]);
});

test('sender de 13 dígitos devolve com e sem o 9', async () => {
  await enviar(com({ sender: '5541999999999' }));
  assert.deepEqual(rpcs[0].args.p_telefones, ['5541999999999', '554199999999']);
});

test('1 byte alterado → 401 e RPC não chamada', async () => {
  const corpo = JSON.stringify(fixture);
  const r = await enviar(corpo.replace('42', '43'), { assinatura: assinar(corpo) });
  assert.equal(r.status, 401);
  assert.equal(rpcs.length, 0);
});

test('cabeçalho ausente ou de outro tamanho → 401', async () => {
  assert.equal((await enviar(fixture, { semAssinatura: true })).status, 401);
  assert.equal((await enviar(fixture, { assinatura: 'sha256=abc' })).status, 401);
  assert.equal(rpcs.length, 0);
});

test('chave ausente → 503, sem RPC', async () => {
  delete env.CMV_EMPRESA_TOKEN;
  assert.equal((await enviar(fixture)).status, 503);
  assert.equal(rpcs.length, 0);
});

test('JSON inválido assinado → 400', async () => {
  const r = await enviar('{nao-e-json');
  assert.equal(r.status, 400);
  assert.equal(rpcs.length, 0);
});

test('eventoId ausente → ignorado sem RPC', async () => {
  const { eventoId, ...resto } = fixture;
  const r = await enviar(resto);
  assert.deepEqual([r.status, r.json], [200, { resultado: 'ignorado' }]);
  assert.equal(rpcs.length, 0);
});

test('push=false: fromMe:false, mensagem lista, userId null, sender fora do padrão', async () => {
  const casos = [
    com({ fromMe: false }),
    com({ mensagem: [{ body: 'x' }] }),
    com({ mensagem: { ...fixture.mensagem, userId: null } }),
    com({ sender: '14155550100' }),
  ];
  for (const c of casos) {
    rpcs = [];
    rpcResp = 'registrado';
    const r = await enviar(c);
    assert.equal(r.status, 200);
    assert.equal(rpcs[0].args.p_push, false);
  }
});

test('erro do banco → 500', async () => {
  rpcResp = new Error('pg caiu com TOKEN-FALSO');
  const r = await enviar(fixture);
  assert.equal(r.status, 500);
});

test('o log nunca recebe token, sender nem corpo', async () => {
  await enviar(fixture);
  rpcResp = new Error('x');
  await enviar(fixture);
  await enviar(fixture, { assinatura: 'sha256=ruim' });
  delete env.CMV_EMPRESA_TOKEN;
  await enviar(fixture);
  const todo = logs.join('\n');
  assert.ok(logs.length > 0);
  for (const proibido of ['TOKEN-FALSO', '554199999999', 'Texto sintetico', CHAVE, fixture.eventoId]) {
    assert.ok(!todo.includes(proibido), `log vazou ${proibido}`);
  }
  assert.ok(logs.every((l) => /^\[cmv-webhook\] (resultado=\w+|desligado: sem_chave)$/.test(l)));
});
