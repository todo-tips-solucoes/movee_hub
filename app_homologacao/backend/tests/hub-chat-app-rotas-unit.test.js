'use strict';
/** routes/hub-chat-app.js — node --test tests/hub-chat-app-rotas-unit.test.js */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-unit-hub-chat-app';

const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const Module = require('module');

let permissoes = new Set();
let modulos = new Set(['chat_app']);
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === '../lib/hub-rbac-cache' || request === './hub-rbac-cache') {
    return {
      obterPermissoesEfetivas: async () => permissoes,
      obterPermissoesEfetivasPorEntidade: async () => permissoes,
      obterModulosAtivosPorEntidade: async () => modulos,
    };
  }
  return originalLoad.apply(this, arguments);
};
const express = require('express');
const cookieParser = require('cookie-parser');
const { criarRouterChatApp } = require('../routes/hub-chat-app.js');
const { CmvErro } = require('../lib/cmv-client');
const { criarLeitorSetores } = require('../lib/cmv-setores');
Module._load = originalLoad;

const SAUDE = {
  pendentes: 1, comErro: 0, semTelefone: 2, cpfPendente: 3, sincronizados: 4, pedidoMaisAntigoEm: null,
  webhookUltimoEm: null, pushSemVinculo: 0, pushAmbiguo: 0, alertaErroEm: null, alertaErroQtd: 0, alertaWebhookEm: null,
};
let forcados = [];
let ordem; let ativo; let setoresCmv; let erroListar; let erroAtualizar; let cfg; let grupoOk;
const cliente = {
  ativo: () => ativo,
  listarSetores: async () => { ordem.push('listar'); if (erroListar) throw erroListar; return setoresCmv; },
  atualizarConexao: async (c) => { ordem.push(['atualizar', c]); if (erroAtualizar) throw erroAtualizar; },
};
const rpc = async (nome, args) => {
  ordem.push(nome);
  if (nome === 'hub_cmv_saude') return SAUDE;
  if (nome === 'hub_chat_app_config') return cfg;
  return { antes: { setorIds: [3], saudacao: 'a' }, depois: { setorIds: args.p_setor_ids, saudacao: args.p_saudacao } };
};
const auditar = async (e) => { ordem.push(['auditar', e]); return { ok: true }; };

let server; let baseUrl; let sub = 100;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  // ttl 0: sem cache entre os testes (o cache de 60 s é coberto em hub-cmv-setores-unit); registra quem pediu leitura fresca
  const leitor = criarLeitorSetores(cliente, { ttlMs: 0 });
  const setores = { listar: (o) => { forcados.push(!!(o && o.forcar)); return leitor.listar(o); } };
  app.use('/api/v1/hub/chat-app', criarRouterChatApp({
    cliente, setores, rpc, auditar, limiteEscrita: (_q, _r, n) => n(), mesmoGrupoQue: async () => grupoOk,
  }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/hub/chat-app`;
});
after(() => server.close());
beforeEach(() => {
  ordem = []; forcados = []; ativo = true; erroListar = null; erroAtualizar = null; grupoOk = true;
  permissoes = new Set(['chat_app.configurar']); modulos = new Set(['chat_app']);
  setoresCmv = [{ id: 3, nome: 'Cadastro' }, { id: 16, nome: 'Financeiro' }];
  cfg = { setorIds: [3], saudacao: 'Olá', gravadoEm: '2026-12-07T18:00:00Z' };
});

function chamar(method, json) {
  const token = jwt.sign({ sub: sub++, entidade_ativa: 6 }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '15m' });
  return new Promise((resolve, reject) => {
    const corpo = json === undefined ? null : Buffer.from(JSON.stringify(json));
    const headers = { Cookie: `hub_accessToken=${token}` };
    if (corpo) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = corpo.length; }
    const u = new URL(baseUrl);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      const p = [];
      res.on('data', (c) => p.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(p).toString() || 'null') }));
    });
    r.on('error', reject);
    if (corpo) r.write(corpo);
    r.end();
  });
}

test('GET feliz: setores com noApp, saudação e os 9 números de saúde', async () => {
  const r = await chamar('GET');
  assert.equal(r.status, 200);
  assert.equal(r.body.cmvDisponivel, true);
  assert.deepEqual(r.body.setores, [{ id: 3, nome: 'Cadastro', noApp: true }, { id: 16, nome: 'Financeiro', noApp: false }]);
  assert.equal(r.body.saudacao, 'Olá');
  assert.deepEqual(Object.keys(r.body.saude).sort(), [
    'cpfPendente', 'comErro', 'pedidoMaisAntigoEm', 'pendentes', 'pushAmbiguo', 'pushSemVinculo', 'semTelefone', 'sincronizados', 'webhookUltimoEm',
  ].sort());
});

test('GET: id gravado que sumiu do CMV volta com nome null para desmarcar', async () => {
  cfg.setorIds = [3, 99];
  const r = await chamar('GET');
  assert.deepEqual(r.body.setores.at(-1), { id: 99, nome: null, noApp: true });
});

test('GET com CMV fora: cmvDisponivel false, só os ids gravados, saúde normal', async () => {
  erroListar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0);
  const r = await chamar('GET');
  assert.equal(r.status, 200);
  assert.equal(r.body.cmvDisponivel, false);
  assert.deepEqual(r.body.setores, [{ id: 3, nome: null, noApp: true }]);
  assert.equal(r.body.saude.pendentes, 1);
});

test('GET com integração desligada → 503 CMV_DESLIGADO', async () => {
  ativo = false;
  const r = await chamar('GET');
  assert.deepEqual([r.status, r.body], [503, { erro: 'CMV_DESLIGADO' }]);
});

test('PUT feliz: CMV → salvar → auditar, nessa ordem, e responde como o GET', async () => {
  const r = await chamar('PUT', { setorIds: [16, 3], saudacao: '  Oi  ' });
  assert.equal(r.status, 200);
  const marcos = ordem.map((o) => (Array.isArray(o) ? o[0] : o));
  assert.deepEqual(marcos.slice(0, 4), ['listar', 'atualizar', 'hub_chat_app_config_salvar', 'auditar']);
  // sem menu, nunca: a conexão do CMV recebe SÓ o setor de entrada (o primeiro); o hub grava a lista inteira
  assert.deepEqual(ordem[1][1], { setorIds: [16], saudacao: 'Oi' });
  const aud = ordem[3][1];
  assert.equal(aud.acao, 'chat_app.setores');
  assert.equal(aud.idEmpresa, 6);
  assert.equal(r.body.cmvDisponivel, true);
});

test('PUT com id desconhecido → 400 SETOR_DESCONHECIDO sem chamar o CMV para gravar', async () => {
  const r = await chamar('PUT', { setorIds: [3, 77], saudacao: 'x' });
  assert.deepEqual([r.status, r.body.erro], [400, 'SETOR_DESCONHECIDO']);
  assert.ok(!ordem.some((o) => Array.isArray(o) && o[0] === 'atualizar'));
  assert.ok(!ordem.includes('hub_chat_app_config_salvar'));
});

test('PUT inválido → 400 VALIDACAO sem tocar o CMV', async () => {
  const ruins = [
    { setorIds: [3], saudacao: '   ' }, { setorIds: [3], saudacao: 'x'.repeat(1001) }, { setorIds: [3, 3], saudacao: 'x' },
    { setorIds: [0], saudacao: 'x' }, { setorIds: ['3'], saudacao: 'x' }, { setorIds: 'x', saudacao: 'x' },
    { setorIds: Array.from({ length: 51 }, (_, i) => i + 1), saudacao: 'x' }, { saudacao: 'x' },
  ];
  for (const c of ruins) {
    ordem = [];
    const r = await chamar('PUT', c);
    assert.deepEqual([r.status, r.body.erro], [400, 'VALIDACAO']);
    assert.equal(ordem.length, 0);
  }
});

test('PUT: CMV recusa → 502 sem salvar nem auditar', async () => {
  erroAtualizar = new CmvErro('negocio', 'CMV_RECUSOU', 422);
  const r = await chamar('PUT', { setorIds: [3], saudacao: 'x' });
  assert.deepEqual([r.status, r.body], [502, { erro: 'CMV_RECUSOU' }]);
  assert.ok(!ordem.includes('hub_chat_app_config_salvar'));
  assert.ok(!ordem.some((o) => Array.isArray(o) && o[0] === 'auditar'));
});

test('PUT: CMV fora → 503 CMV_INDISPONIVEL (na listagem e na gravação), nada gravado', async () => {
  erroListar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0);
  assert.deepEqual((await chamar('PUT', { setorIds: [3], saudacao: 'x' })).body, { erro: 'CMV_INDISPONIVEL' });
  erroListar = null;
  erroAtualizar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 503);
  assert.deepEqual((await chamar('PUT', { setorIds: [3], saudacao: 'x' })).body, { erro: 'CMV_INDISPONIVEL' });
  assert.ok(!ordem.includes('hub_chat_app_config_salvar'));
});

test('sem permissão ou fora do grupo Movee → 403 nas duas rotas', async () => {
  permissoes = new Set();
  assert.equal((await chamar('GET')).status, 403);
  permissoes = new Set(['chat_app.configurar']);
  grupoOk = false;
  const r = await chamar('PUT', { setorIds: [3], saudacao: 'x' });
  assert.deepEqual([r.status, r.body.erro], [403, 'FORA_DO_GRUPO_MOVEE']);
  assert.equal(ordem.length, 0);
});

test('PUT confere os setores contra o CMV VIVO (forcar), o GET pode usar o cache', async () => {
  await chamar('GET');
  assert.deepEqual(forcados, [false]);
  forcados = [];
  await chamar('PUT', { setorIds: [3], saudacao: 'oi' });
  assert.equal(forcados[0], true); // a validação; a resposta final relê do cache
});
