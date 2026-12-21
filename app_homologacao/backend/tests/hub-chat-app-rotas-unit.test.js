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
const { criarTetoEntradas } = require('../lib/chat-conversa-abrir');
Module._load = originalLoad;

const SAUDE = {
  pendentes: 1, comErro: 0, semTelefone: 2, cpfPendente: 3, sincronizados: 4, pedidoMaisAntigoEm: null,
  webhookUltimoEm: null, pushSemVinculo: 0, pushAmbiguo: 0, alertaErroEm: null, alertaErroQtd: 0, alertaWebhookEm: null,
};
let forcados = [];
let ordem; let ativo; let setoresCmv; let erroListar; let cfg; let grupoOk;
// "Chamar motorista": conversas da equipe (mesma máquina de estados da 0143) + CMV falso + claims recebidas
const H = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
let estadoTicket; let conversas; let cmvChamadas; let erroEntrada; let erroRpcEquipe; let claimsVistas; let teto;
const erroRpc = (token) => Object.assign(new Error('rpc'), { body: JSON.stringify({ message: token }) });
const cliente = {
  ativo: () => ativo,
  listarSetores: async () => { ordem.push('listar'); if (erroListar) throw erroListar; return setoresCmv; },
  abrirConversaCanal: async (a) => { cmvChamadas.push(['abrir', a]); if (erroEntrada) throw erroEntrada; return { c: '8', h: H }; },
  lerConfigCanal: async () => { cmvChamadas.push(['ler']); return { ticketId: 175887 }; },
  lerTicket: async (t) => { cmvChamadas.push(['lerTicket', t]); if (estadoTicket instanceof Error) throw estadoTicket; return estadoTicket; },
  fixarSetorTicket: async (t, q, nota, o) => {
    cmvChamadas.push([...(nota === undefined ? ['fixar', t, q] : ['fixar', t, q, nota]), ...(o?.aguardando ? ['aguardando'] : [])]);
    // espelha o CMV: o setor muda; com aguardando, o ticket vai para Aguardando sem dono
    if (estadoTicket && !(estadoTicket instanceof Error)) {
      estadoTicket = { ...estadoTicket, queueId: q, ...(o?.aguardando ? { status: 'pending', userId: null } : {}) };
    }
  },
  encerrarTicket: async (t) => { cmvChamadas.push(['encerrar', t]); },
  urlCanal: (c, h) => `https://app.chatmasterveloz.com/chat/index.html?c=${c}&h=${h}`,
};
// Mesma máquina de estados da 0144: UMA conversa por conta; reserva por conta também na troca de setor.
function rpcEquipe(nome, a) {
  if (erroRpcEquipe) throw erroRpcEquipe;
  if (nome === 'hub_chat_equipe_setores') return { setorIds: cfg.setorIds };
  const k = String(a.p_conta);
  const r = conversas.get(k);
  if (nome === 'hub_chat_equipe_conversa_abrir') {
    if (r && (r.reservaViva || !r.h)) return { estado: 'ocupada' };
    if (r) {
      if (!r.t || r.setor !== a.p_setor_id) r.reservaViva = true;
      return { estado: 'pronta', c: r.c, h: r.h, ticketId: r.t, setorAtualId: r.setor, fixar: !r.t, encerrar: !!r.enc, validadoEm: new Date().toISOString() };
    }
    conversas.set(k, { reservaViva: true, setor: a.p_setor_id });
    return { estado: 'reservada', nome: 'Ana Teste', cpf: '12345678909' };
  }
  if (nome === 'hub_chat_equipe_conversa_registrar') { conversas.set(k, { c: a.p_c, h: a.p_h, enc: true, setor: r.setor }); return null; }
  if (nome === 'hub_chat_equipe_conversa_fixado') { Object.assign(r, { t: a.p_ticket_id, setor: a.p_setor_id, reservaViva: false }); return null; }
  if (nome === 'hub_chat_equipe_conversa_marcar') { if (a.p_acao === 'encerrado') r.enc = false; return null; }
  if (nome === 'hub_chat_equipe_conversa_liberar') { if (r && !r.h) conversas.delete(k); else if (r) r.reservaViva = false; return null; }
  throw new Error(`rpc inesperada ${nome}`);
}
const rpc = async (nome, args, claims) => {
  ordem.push(nome);
  if (nome.startsWith('hub_chat_equipe')) { claimsVistas.push({ nome, args, claims }); return rpcEquipe(nome, args); }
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
    limiteChamar: (_q, _r, n) => n(), podeEntrar: () => teto(), dormir: async () => {}, log: { warn() {}, info() {} },
  }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1/hub/chat-app`;
});
after(() => server.close());
beforeEach(() => {
  ordem = []; forcados = []; ativo = true; erroListar = null; grupoOk = true;
  permissoes = new Set(['chat_app.configurar']); modulos = new Set(['chat_app']);
  setoresCmv = [{ id: 3, nome: 'Cadastro' }, { id: 16, nome: 'Financeiro' }];
  cfg = { setorIds: [3], saudacao: 'Olá', gravadoEm: '2026-12-07T18:00:00Z' };
  estadoTicket = { status: 'closed', userId: null, queueId: 3 }; conversas = new Map(); cmvChamadas = []; erroEntrada = null; erroRpcEquipe = null; claimsVistas = [];
  teto = criarTetoEntradas(2, 60_000); // o MESMO teto de produção (2 entradas novas/min), novo a cada teste
});

function chamar(method, json, caminho = '') {
  const token = jwt.sign({ sub: sub++, entidade_ativa: 6 }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '15m' });
  return new Promise((resolve, reject) => {
    const corpo = json === undefined ? null : Buffer.from(JSON.stringify(json));
    const headers = { Cookie: `hub_accessToken=${token}` };
    if (corpo) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = corpo.length; }
    const u = new URL(baseUrl + caminho);
    const r = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method, headers }, (res) => {
      const p = [];
      res.on('data', (c) => p.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bruto: Buffer.concat(p).toString(), body: JSON.parse(Buffer.concat(p).toString() || 'null') }));
    });
    r.on('error', reject);
    if (corpo) r.write(corpo);
    r.end();
  });
}

test('GET feliz: setores com noApp e os 9 números de saúde (sem saudação: a conexão é do painel do CMV)', async () => {
  const r = await chamar('GET');
  assert.equal(r.status, 200);
  assert.equal(r.body.cmvDisponivel, true);
  assert.deepEqual(r.body.setores, [{ id: 3, nome: 'Cadastro', noApp: true }, { id: 16, nome: 'Financeiro', noApp: false }]);
  assert.equal('saudacao' in r.body, false);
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

test('PUT feliz: lista no CMV → salvar → auditar, e NUNCA grava na conexão do CMV (setor de entrada/saudação)', async () => {
  const r = await chamar('PUT', { setorIds: [16, 3], saudacao: 'ignorada' });
  assert.equal(r.status, 200);
  const marcos = ordem.map((o) => (Array.isArray(o) ? o[0] : o));
  assert.deepEqual(marcos.slice(0, 3), ['listar', 'hub_chat_app_config_salvar', 'auditar']);
  assert.ok(!marcos.includes('atualizar'), 'a conexão do CMV é configurada só no painel do CMV (operador 17/12)');
  const aud = ordem[2][1];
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
    { setorIds: [3, 3] }, { setorIds: [0] }, { setorIds: ['3'] }, { setorIds: 'x' },
    { setorIds: Array.from({ length: 51 }, (_, i) => i + 1) }, {},
  ];
  for (const c of ruins) {
    ordem = [];
    const r = await chamar('PUT', c);
    assert.deepEqual([r.status, r.body.erro], [400, 'VALIDACAO']);
    assert.equal(ordem.length, 0);
  }
});

test('PUT: CMV fora → 503 CMV_INDISPONIVEL (na listagem), nada gravado', async () => {
  erroListar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0);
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

// ---------------- Chamar motorista (GET /setores-chamar, POST /chamar) ----------------
const CHAMAR = 'chat_app.chamar_motorista';
const POST = (corpo) => chamar('POST', corpo, '/chamar');
const auditorias = () => ordem.filter((o) => Array.isArray(o) && o[0] === 'auditar').map((o) => o[1]);

test('chamar: sem a permissão chat_app.chamar_motorista (mesmo com configurar) → 403 PERMISSAO_NEGADA, sem RPC nem CMV', async () => {
  permissoes = new Set(['chat_app.configurar']);
  for (const r of [await POST({ contaMotoristaId: 7, setorId: 3 }), await chamar('GET', undefined, '/setores-chamar')]) {
    assert.deepEqual([r.status, r.body], [403, { erro: 'PERMISSAO_NEGADA' }]);
  }
  assert.equal(ordem.length + cmvChamadas.length, 0);
});

test('setores-chamar: configurados ∩ atuais no CMV, com o nome atual (sem a permissão de configurar)', async () => {
  permissoes = new Set([CHAMAR]);
  cfg.setorIds = [16, 99, 3];
  const r = await chamar('GET', undefined, '/setores-chamar');
  assert.deepEqual([r.status, r.body], [200, { setores: [{ id: 16, nome: 'Financeiro' }, { id: 3, nome: 'Cadastro' }] }]);
});

test('chamar: conversa nova → 200 {ticketId, reutilizada:false}; entrada SEM telefone, setor fixado com a nota e ticket em AGUARDANDO (20/12)', async () => {
  permissoes = new Set([CHAMAR]);
  const r = await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ticketId: 175887, reutilizada: false, situacao: 'aqui', setorAtualId: 3, emAtendimento: false });
  assert.deepEqual(cmvChamadas, [
    ['abrir', { nome: 'Ana Teste — CPF 123.456.789-09' }], ['ler'],
    ['fixar', 175887, 3, 'Equipe chamou o motorista pelo hub para o setor Cadastro.', 'aguardando'],
  ], 'a equipe chamou para atender: nunca encerra a entrada');
  // nunca h, URL do canal, nome, telefone ou CPF na resposta nem na auditoria
  const aud = auditorias();
  assert.equal(aud.length, 1);
  assert.deepEqual([aud[0].acao, aud[0].recurso, aud[0].recursoId, aud[0].detalhes], ['chat_app.chamar_motorista', 'ContaMotorista', 7, { setorId: 3, resultado: 'aberta', setorAtualId: 3 }]);
  for (const txt of [r.bruto, JSON.stringify(aud)]) assert.ok(!/a1b2c3|chatmasterveloz|Ana|12345678909|123\.456|5541/.test(txt), txt);
  // identidade: p_conta + claims do USUÁRIO do hub; nunca a claim motoristaCnpj
  assert.ok(claimsVistas.length >= 4);
  for (const v of claimsVistas) {
    assert.equal(JSON.stringify(v.claims).includes('motorista'), false, v.nome);
    assert.equal(v.claims.empresaAtiva, 6);
    if (v.nome !== 'hub_chat_equipe_setores') assert.equal(v.args.p_conta, 7);
  }
});

test('chamar: conversa existente → 200 reutilizada:true, só LÊ o ticket no CMV (nunca confia no espelho) e não gasta vaga do teto', async () => {
  permissoes = new Set([CHAMAR]);
  await POST({ contaMotoristaId: 7, setorId: 3 });
  cmvChamadas = [];
  for (let i = 0; i < 3; i += 1) {
    const r = await POST({ contaMotoristaId: 7, setorId: 3 });
    assert.deepEqual([r.status, r.body], [200, { ticketId: 175887, reutilizada: true, situacao: 'aqui', setorAtualId: 3, emAtendimento: false }]);
  }
  assert.deepEqual(cmvChamadas, [['lerTicket', 175887], ['lerTicket', 175887], ['lerTicket', 175887]], 'só leitura, zero updateAPI');
  assert.equal((await POST({ contaMotoristaId: 8, setorId: 3 })).status, 200, 'a 2ª vaga do minuto segue livre');
});

test('chamar: 3ª entrada NOVA no minuto → 429 HUB_SEM_VAGA com Retry-After, sem chamar o CMV e sem reserva presa', async () => {
  permissoes = new Set([CHAMAR]);
  assert.equal((await POST({ contaMotoristaId: 1, setorId: 3 })).status, 200);
  assert.equal((await POST({ contaMotoristaId: 2, setorId: 3 })).status, 200);
  cmvChamadas = [];
  const r = await POST({ contaMotoristaId: 3, setorId: 3 });
  assert.deepEqual([r.status, r.body], [429, { erro: 'HUB_SEM_VAGA' }]);
  assert.ok(Number(r.headers['retry-after']) > 0);
  assert.deepEqual(cmvChamadas, []);
  assert.equal(conversas.has('3'), false, 'reserva liberada');
  assert.equal(auditorias().at(-1).detalhes.resultado, 'HUB_SEM_VAGA');
});

test('chamar: 429 do CMV vem como tipo indisponivel e ainda assim responde 429 CMV_OCUPADO com Retry-After', async () => {
  permissoes = new Set([CHAMAR]);
  erroEntrada = Object.assign(new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 429), { retryAfter: 17 });
  const r = await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.deepEqual([r.status, r.body, r.headers['retry-after']], [429, { erro: 'CMV_OCUPADO' }, '17']);
});

test('chamar: CMV recusa → 502 CMV_RECUSOU; CMV fora → 503 CMV_INDISPONIVEL; desligado → 503 CMV_DESLIGADO', async () => {
  permissoes = new Set([CHAMAR]);
  erroEntrada = new CmvErro('negocio', 'CMV_RECUSOU', 400);
  assert.deepEqual((await POST({ contaMotoristaId: 7, setorId: 3 })).body, { erro: 'CMV_RECUSOU' });
  erroEntrada = new CmvErro('indisponivel', 'CREDENCIAL_RECUSADA', 401);
  const r = await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.deepEqual([r.status, r.body], [503, { erro: 'CMV_INDISPONIVEL' }]);
  ativo = false;
  assert.deepEqual((await POST({ contaMotoristaId: 7, setorId: 3 })).body, { erro: 'CMV_DESLIGADO' });
});

test('chamar: recusas do banco → 403 PERMISSAO_NEGADA, 422 CHAT_INDISPONIVEL; setor fora da config/CMV → 422 sem RPC de conversa', async () => {
  permissoes = new Set([CHAMAR]);
  const r1 = await POST({ contaMotoristaId: 7, setorId: 16 }); // 16 existe no CMV mas não está no app
  assert.deepEqual([r1.status, r1.body], [422, { erro: 'SETOR_NAO_PERMITIDO' }]);
  assert.equal(ordem.includes('hub_chat_equipe_conversa_abrir'), false);
  for (const [tok, st] of [['PERMISSAO_NEGADA', 403], ['CHAT_INDISPONIVEL', 422]]) {
    erroRpcEquipe = erroRpc(tok);
    const r = await POST({ contaMotoristaId: 7, setorId: 3 });
    assert.deepEqual([r.status, r.body], [st, { erro: tok }]);
  }
  assert.deepEqual(cmvChamadas, []);
});

test('chamar: abertura concorrente que não termina → 409 CONVERSA_EM_ABERTURA com Retry-After', async () => {
  permissoes = new Set([CHAMAR]);
  conversas.set('7', { reservaViva: true, setor: 3 }); // reserva viva de outra requisição
  const r = await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.deepEqual([r.status, r.body], [409, { erro: 'CONVERSA_EM_ABERTURA' }]);
  assert.ok(Number(r.headers['retry-after']) > 0);
});

test('chamar 0144: setor diferente com o ticket ENCERRADO → move com a nota fixa, reabre em Aguardando e 200 {situacao:"aqui", setorAtualId}', async () => {
  permissoes = new Set([CHAMAR]);
  cfg.setorIds = [3, 16];
  await POST({ contaMotoristaId: 7, setorId: 3 });
  cmvChamadas = []; estadoTicket = { status: 'closed', userId: 5, queueId: 3 }; // a equipe do Cadastro encerrou
  const r = await POST({ contaMotoristaId: 7, setorId: 16 });
  assert.deepEqual([r.status, r.body], [200, { ticketId: 175887, reutilizada: true, situacao: 'aqui', setorAtualId: 16, emAtendimento: false }]);
  assert.deepEqual(cmvChamadas, [['lerTicket', 175887], ['fixar', 175887, 16, 'Equipe chamou o motorista pelo hub para o setor Financeiro.', 'aguardando']]);
  assert.deepEqual(estadoTicket, { status: 'pending', userId: null, queueId: 16 });
});

test('chamar 0144: ticket com outra equipe (em atendimento / aguardando) → 409 ATENDIMENTO_EM_OUTRA_EQUIPE, sem mover, auditado', async () => {
  permissoes = new Set([CHAMAR]);
  cfg.setorIds = [3, 16];
  for (const [estado, situacao] of [[{ status: 'open', userId: 2, queueId: 3 }, 'em_atendimento'], [{ status: 'pending', userId: null, queueId: 3 }, 'aguardando']]) {
    conversas = new Map();
    await POST({ contaMotoristaId: 7, setorId: 3 });
    cmvChamadas = []; estadoTicket = estado;
    const r = await POST({ contaMotoristaId: 7, setorId: 16 });
    assert.deepEqual([r.status, r.body], [409, { erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao, setorAtualId: 3 }]);
    assert.deepEqual(cmvChamadas, [['lerTicket', 175887]], 'zero updateAPI');
    assert.deepEqual(auditorias().at(-1).detalhes, { setorId: 16, resultado: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao, setorAtualId: 3 });
    assert.equal(conversas.get('7').reservaViva, false);
    estadoTicket = { status: 'closed', userId: null, queueId: 3 };
  }
});

test('chamar 0144: leitura do ticket falha → 503 CMV_INDISPONIVEL e nada é movido (fail-closed)', async () => {
  permissoes = new Set([CHAMAR]);
  cfg.setorIds = [3, 16];
  await POST({ contaMotoristaId: 7, setorId: 3 });
  cmvChamadas = []; estadoTicket = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 0);
  const r = await POST({ contaMotoristaId: 7, setorId: 16 });
  assert.deepEqual([r.status, r.body], [503, { erro: 'CMV_INDISPONIVEL' }]);
  assert.deepEqual(cmvChamadas, [['lerTicket', 175887]]);
});

test('chamar: corpo inválido → 400 VALIDACAO sem RPC', async () => {
  permissoes = new Set([CHAMAR]);
  for (const c of [{}, { contaMotoristaId: 7 }, { setorId: 3 }, { contaMotoristaId: '7', setorId: 3 }, { contaMotoristaId: 0, setorId: 3 },
    { contaMotoristaId: 7, setorId: -1 }, { contaMotoristaId: 7.5, setorId: 3 }, { contaMotoristaId: [7], setorId: 3 }]) {
    const r = await POST(c);
    assert.deepEqual([r.status, r.body], [400, { erro: 'VALIDACAO' }], JSON.stringify(c));
  }
  assert.equal(ordem.length, 0);
});

test('chamar 20/12: chamada sem aceite deixa Aguardando sem dono → outro setor recebe 409 aguardando (trava D5), sem updateAPI', async () => {
  permissoes = new Set([CHAMAR]);
  cfg.setorIds = [3, 16];
  await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.deepEqual(estadoTicket, { status: 'pending', userId: null, queueId: 3 });
  cmvChamadas = [];
  const r = await POST({ contaMotoristaId: 7, setorId: 16 });
  assert.deepEqual([r.status, r.body], [409, { erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao: 'aguardando', setorAtualId: 3 }]);
  assert.deepEqual(cmvChamadas, [['lerTicket', 175887]]);
});

test('chamar 20/12: ticket já com atendente no MESMO setor → 200 emAtendimento:true, sem updateAPI', async () => {
  permissoes = new Set([CHAMAR]);
  await POST({ contaMotoristaId: 7, setorId: 3 });
  cmvChamadas = []; estadoTicket = { status: 'open', userId: 5, queueId: 3 };
  const r = await POST({ contaMotoristaId: 7, setorId: 3 });
  assert.deepEqual([r.status, r.body], [200, { ticketId: 175887, reutilizada: true, situacao: 'aqui', setorAtualId: 3, emAtendimento: true }]);
  assert.deepEqual(cmvChamadas, [['lerTicket', 175887]]);
});
