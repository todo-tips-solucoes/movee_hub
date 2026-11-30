'use strict';

/**
 * Incidente 2026-11-30: a lista de Motoristas mandava TODOS os ids da empresa
 * num único `in.()`. O PostgREST ecoa a query no header `Content-Location` da
 * resposta e o fetch do Node recusa header > 16 KB (UND_ERR_HEADERS_OVERFLOW)
 * — aos 2.209 entregadores a tela passou a responder 500.
 *
 * Guarda: com 2.209 ids, nenhuma URL enviada ao PostgREST passa de 6 KB, e a
 * lista continua devolvendo as áreas de todo mundo.
 */

const http = require('node:http');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'segredo-teste-unit';

const N = 2209;
const LIMITE_URL = 6000;
const urls = [];

async function fakeHubPostgrestRequest(endpoint) {
  urls.push(endpoint);
  if (endpoint.startsWith('Entregador?')) {
    return Array.from({ length: N }, (_, i) => ({
      id: 100000 + i, nome: `Motorista ${i}`, ativo: true, motorista_id: null, id_externo: null,
    }));
  }
  if (endpoint.startsWith('hub_areas_por_entregador?')) {
    const m = endpoint.match(/entregador_id=in\.\(([^)]*)\)/);
    return m[1].split(',').map((id) => ({ entregador_id: Number(id), subpraca: 'Centro', data_mais_recente: '2026-11-30' }));
  }
  throw new Error(`mock não suporta: ${endpoint}`);
}

const Module = require('module');
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === '../lib/hub-rbac-cache') {
    const perms = new Set(['motoristas.listar']);
    return { obterPermissoesEfetivas: async () => perms, obterPermissoesEfetivasPorEntidade: async () => perms };
  }
  if (request === '../lib/hub-auditoria') return { registrarAuditoria: async () => {} };
  if (request === '../lib/hub-postgrest') return { hubPostgrestRequest: fakeHubPostgrestRequest };
  return originalLoad.apply(this, arguments);
};
const express = require('express');
const cookieParser = require('cookie-parser');
const { router } = require('../routes/hub-motoristas.js');
Module._load = originalLoad;

const app = express();
app.use(cookieParser());
app.use('/api/v1/motoristas', router);
let server;
before(() => new Promise((r) => { server = app.listen(0, '127.0.0.1', r); }));
after(() => server.close());

function get(path) {
  const token = jwt.sign({ sub: 1, entidade_ativa: 6 }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '15m' });
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path, headers: { Cookie: `hub_accessToken=${token}` } }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(d) }));
    }).on('error', reject);
  });
}

test(`GET /motoristas com ${N} entregadores: áreas em lotes, nenhuma URL > ${LIMITE_URL} chars`, async () => {
  const r = await get('/api/v1/motoristas?page=1&pageSize=20');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, N);

  const chamadasAreas = urls.filter((u) => u.startsWith('hub_areas_por_entregador?'));
  assert.ok(chamadasAreas.length > 1, 'as áreas deveriam vir em mais de um lote');
  for (const u of urls) assert.ok(u.length <= LIMITE_URL, `URL com ${u.length} chars`);

  const idsPedidos = chamadasAreas.flatMap((u) => u.match(/in\.\(([^)]*)\)/)[1].split(','));
  assert.equal(new Set(idsPedidos).size, N, 'todo entregador precisa entrar em algum lote');
  assert.ok(r.body.items.every((it) => JSON.stringify(it).includes('Centro')), 'área perdida no agrupamento');
});
