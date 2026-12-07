'use strict';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-unit-hub-rota';
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const jwt = require('jsonwebtoken');

let permissoes = new Set();
const orig = Module._load;
Module._load = function (request) {
  if (request === './hub-rbac-cache') return { obterPermissoesEfetivasPorEntidade: async () => permissoes };
  return orig.apply(this, arguments);
};
const { criarRota } = require('../lib/hub-rota');
Module._load = orig;

const res = () => ({ s: null, b: null, status(s) { this.s = s; return this; }, json(b) { this.b = b; return this; } });
const reqCom = (claims) => ({ headers: {}, cookies: { hub_accessToken: jwt.sign(claims, process.env.JWT_SECRET, { algorithm: 'HS256' }) } });
const base = { sub: 'u1', entidade_ativa: 6 };

test('sem entidade ativa → 400 ENTIDADE_NAO_SELECIONADA', async () => {
  const { resolverContexto } = criarRota({ modulo: 'x' });
  const r = res();
  assert.equal(await resolverContexto(reqCom({ sub: 'u1' }), r, 'p.x'), null);
  assert.deepEqual([r.s, r.b.erro], [400, 'ENTIDADE_NAO_SELECIONADA']);
});

test('sem permissão na entidade → 403 PERMISSAO_NEGADA', async () => {
  permissoes = new Set();
  const { resolverContexto } = criarRota({ modulo: 'x' });
  const r = res();
  assert.equal(await resolverContexto(reqCom(base), r, 'p.x'), null);
  assert.deepEqual([r.s, r.b.erro], [403, 'PERMISSAO_NEGADA']);
});

test('fora do grupo Movee → 403 FORA_DO_GRUPO_MOVEE; dentro → contexto', async () => {
  permissoes = new Set(['p.x']);
  let ref;
  const { resolverContexto } = criarRota({ modulo: 'x', exigirGrupoMovee: true, mesmoGrupoQue: async (e, g) => { ref = [e, g]; return e === 6; } });
  const r = res();
  assert.equal(await resolverContexto(reqCom({ ...base, entidade_ativa: 9 }), r, 'p.x'), null);
  assert.deepEqual([r.s, r.b.erro], [403, 'FORA_DO_GRUPO_MOVEE']);
  assert.deepEqual(ref, [9, 6]);
  const ctx = await resolverContexto(reqCom(base), res(), 'p.x');
  assert.equal(ctx.entidadeAtiva, 6);
  assert.deepEqual(ctx.claims.escopo, [6]);
});

test('rota: caminho feliz chama fn com o contexto; exceção vira tratarErro', async () => {
  permissoes = new Set(['p.x']);
  const { rota } = criarRota({ modulo: 'x', responderErro: (r, rot) => r.status(418).json({ erro: rot }) });
  const handler = rota('rot', 'p.x', async (ctx, _q, r) => r.status(200).json({ e: ctx.entidadeAtiva })).pop();
  const r = res();
  await handler(reqCom(base), r);
  assert.deepEqual([r.s, r.b.e], [200, 6]);
  const h2 = rota('rot2', 'p.x', async () => { throw new Error('boom'); }).pop();
  const r2 = res();
  await h2(reqCom(base), r2);
  assert.deepEqual([r2.s, r2.b.erro], [418, 'rot2']);
});
