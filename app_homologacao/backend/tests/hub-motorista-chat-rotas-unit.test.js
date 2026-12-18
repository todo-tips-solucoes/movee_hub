'use strict';
/** routes/motorista-chat.js — node --test tests/hub-motorista-chat-rotas-unit.test.js */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const { criarRouterMotoristaChat } = require('../routes/motorista-chat');
const { CmvErro } = require('../lib/cmv-client');

const H = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const CNPJ = '91000000000001';
const erroRpc = (token) => Object.assign(new Error('rpc'), { body: JSON.stringify({ message: token }) });

// Banco falso: a MESMA máquina de estados das RPCs da 0144 (UMA conversa por conta; reserva por conta também na troca),
// sem lock real (JS é single-thread).
let db; let chamadas; let cmv; let logs; let configurados; let elegivel;
const rpc = async (nome, corpo, req) => {
  const cnpj = req.motorista.cnpjPrestador; // o que o emissor da claim veria
  chamadas.push({ nome, corpo, cnpj });
  if (!elegivel) throw erroRpc('CHAT_INDISPONIVEL');
  if (nome === 'hub_chat_motorista_setores') return { setorIds: configurados, naoLidas: { 6: 2 } };
  const r = db.get(cnpj);
  if (nome === 'hub_chat_conversa_abrir') {
    const p = corpo.p_setor_id;
    if ((!r || r.setor !== p) && !configurados.includes(p)) throw erroRpc('SETOR_NAO_PERMITIDO'); // criar/trocar exige config
    if (r && (r.reservaViva || !r.h)) return { estado: 'ocupada' };
    if (r) {
      if (!r.fixado || r.setor !== p) r.reservaViva = true;
      return { estado: 'pronta', c: r.c, h: r.h, ticketId: r.t ?? null, setorAtualId: r.setor, fixar: !r.fixado, encerrar: !!r.encerrar, validadoEm: r.validadoEm };
    }
    db.set(cnpj, { reservaViva: true, setor: p });
    return { estado: 'reservada', nome: 'Ana Teste', cpf: '12345678909' }; // R1: o banco não devolve mais o telefone
  }
  if (nome === 'hub_chat_conversa_registrar') {
    if (!r || r.h) throw erroRpc('RESERVA_PERDIDA');
    db.set(cnpj, { c: corpo.p_c, h: corpo.p_h, t: corpo.p_ticket_id, setor: r.setor, encerrar: true, validadoEm: new Date().toISOString() });
    return null;
  }
  if (nome === 'hub_chat_conversa_fixado') {
    if (!r?.h) throw erroRpc('RESERVA_PERDIDA');
    Object.assign(r, { t: corpo.p_ticket_id, setor: corpo.p_setor_id, fixado: true, reservaViva: false });
    return null;
  }
  if (nome === 'hub_chat_conversa_liberar') { if (r && !r.h) db.delete(cnpj); else if (r) r.reservaViva = false; return null; }
  if (nome === 'hub_chat_conversa_marcar') { // R2/Achado (0143)
    if (r?.h) Object.assign(r, corpo.p_acao === 'encerrado' ? { encerrar: false } : { validadoEm: new Date().toISOString() });
    return null;
  }
  throw new Error(`rpc inesperada ${nome}`);
};
const cliente = {
  ativo: () => cmv.ativo,
  urlCanal: (c, h) => `https://app.chatmasterveloz.com/chat/index.html?c=${c}&h=${h}&api=x`,
  abrirConversaCanal: async (a) => { cmv.abertas.push(a); if (cmv.erroAbrir) throw cmv.erroAbrir; return { c: '8', h: H }; },
  lerConfigCanal: async () => ({ ticketId: cmv.ticketId }),
  lerTicket: async (t) => { cmv.lidos.push(t); return cmv.estado; },
  fixarSetorTicket: async (t, q, nota) => { cmv.fixacoes.push(nota === undefined ? [t, q] : [t, q, nota]); if (cmv.erroFixar) throw cmv.erroFixar; },
  encerrarTicket: async (t) => { cmv.encerrados.push(t); if (cmv.erroEncerrar) throw cmv.erroEncerrar; }, // R2
};
const setores = { listar: async () => { if (cmv.erroListar) throw cmv.erroListar; return cmv.setores; } };

let server; let base;
before(async () => {
  const app = express();
  app.use(express.json());
  // simula authenticateMotorista: a identidade vem SÓ deste cabeçalho (= cookie assinado no real)
  app.use('/motorista', (req, res, next) => {
    const c = req.headers['x-test-cnpj'];
    if (!c) return res.status(401).json({ erro: 'NAO_AUTENTICADO' });
    req.motorista = { cnpjPrestador: c };
    return next();
  }, criarRouterMotoristaChat({
    rpc, cliente, setores, dormir: async () => { await new Promise((r) => { setImmediate(r); }); },
    limiteLeitura: (_q, _r, n) => n(), limiteEscrita: (_q, _r, n) => n(),
  }));
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/motorista`;
});
after(() => server.close());
const origErr = console.error;
beforeEach(() => {
  db = new Map(); chamadas = []; logs = []; configurados = [6, 9]; elegivel = true;
  cmv = { ativo: true, abertas: [], fixacoes: [], encerrados: [], lidos: [], estado: { status: 'closed', userId: null, queueId: 6 }, ticketId: 175887, setores: [{ id: 6, nome: 'Financeiro' }, { id: 9, nome: 'Operacional' }, { id: 12, nome: 'RH' }] };
  console.error = (m) => logs.push(String(m));
});
after(() => { console.error = origErr; });

let ultimaResposta;
async function req(metodo, caminho, { cnpj = CNPJ, corpo } = {}) {
  const r = ultimaResposta = await fetch(base + caminho, {
    method: metodo,
    headers: { 'content-type': 'application/json', ...(cnpj ? { 'x-test-cnpj': cnpj } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { status: r.status, json: await r.json().catch(() => null) };
}

// ---------------- GET /chat/setores ----------------
test('setores: configurados ∩ atuais no CMV, nome ATUAL do CMV e não lidas da conta', async () => {
  configurados = [9, 6, 99];
  const r = await req('GET', '/chat/setores');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { setores: [{ id: 9, nome: 'Operacional', naoLidas: 0 }, { id: 6, nome: 'Financeiro', naoLidas: 2 }] });
});

test('setores: identidade só da sessão (query/corpo ignorados) e sem sessão → 401 sem tocar no banco', async () => {
  await req('GET', '/chat/setores?cnpj=11111111111111&contaId=9');
  assert.deepEqual(chamadas.map((c) => [c.nome, c.cnpj]), [['hub_chat_motorista_setores', CNPJ]]);
  chamadas = [];
  assert.equal((await req('GET', '/chat/setores', { cnpj: null })).status, 401);
  assert.equal(chamadas.length, 0);
});

test('setores: motorista fora do grupo Movee / módulo desligado (RPC recusa) → 403 CHAT_INDISPONIVEL', async () => {
  elegivel = false;
  const r = await req('GET', '/chat/setores');
  assert.deepEqual([r.status, r.json], [403, { erro: 'CHAT_INDISPONIVEL' }]);
});

test('setores: CMV desligado → 503; CMV fora do ar → 502 com código fixo', async () => {
  cmv.ativo = false;
  assert.equal((await req('GET', '/chat/setores')).status, 503);
  cmv.ativo = true; cmv.erroListar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 500);
  const r = await req('GET', '/chat/setores');
  assert.deepEqual([r.status, r.json], [502, { erro: 'CMV_INDISPONIVEL' }]);
});

// ---------------- POST /chat/conversa ----------------
test('conversa nova: reserva → abre no CMV SEM telefone e nome "Nome — CPF" → fixa o setor → grava → encerra (R2) → {url}', async () => {
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { url: `https://app.chatmasterveloz.com/chat/index.html?c=8&h=${H}&api=x`, situacao: 'aqui', setorAtualId: 6 });
  assert.deepEqual(cmv.abertas, [{ nome: 'Ana Teste — CPF 123.456.789-09' }]);
  assert.deepEqual(cmv.fixacoes, [[175887, 6]]);
  assert.deepEqual(cmv.encerrados, [175887]);
  assert.deepEqual(chamadas.map((c) => c.nome), ['hub_chat_conversa_abrir', 'hub_chat_conversa_registrar', 'hub_chat_conversa_fixado', 'hub_chat_conversa_marcar']);
  assert.deepEqual(chamadas[1].corpo, { p_setor_id: 6, p_c: '8', p_h: H, p_ticket_id: null }); // canal gravado ANTES do ticket
  assert.deepEqual(chamadas[2].corpo, { p_setor_id: 6, p_ticket_id: 175887 });
});

test('conversa existente: devolve a URL sem tocar no CMV (idempotente)', async () => {
  await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  cmv.abertas = []; cmv.fixacoes = [];
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.equal(r.status, 200);
  assert.equal(cmv.abertas.length + cmv.fixacoes.length, 0);
});

test('duas abas ao mesmo tempo no mesmo setor: UMA conversa no CMV e a mesma URL para as duas', async () => {
  const [a, b] = await Promise.all([
    req('POST', '/chat/conversa', { corpo: { setorId: 9 } }),
    req('POST', '/chat/conversa', { corpo: { setorId: 9 } }),
  ]);
  assert.deepEqual([a.status, b.status], [200, 200]);
  assert.equal(a.json.url, b.json.url);
  assert.equal(cmv.abertas.length, 1);
  assert.equal(cmv.fixacoes.length, 1);
});

test('falha ao ler ticket/fixar DEPOIS de abrir no CMV: canal fica registrado e a próxima tentativa só re-fixa (sem 2º ticket)', async () => {
  cmv.erroFixar = new CmvErro('indisponivel', 'CREDENCIAL_RECUSADA', 401);
  let r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.deepEqual([r.status, r.json], [502, { erro: 'CREDENCIAL_RECUSADA' }]);
  assert.equal(db.get(CNPJ).h, H, 'canal válido não foi descartado');
  assert.equal(chamadas.some((c) => c.nome === 'hub_chat_conversa_liberar'), false);
  cmv.erroFixar = null;
  r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.equal(r.status, 200);
  assert.equal(cmv.abertas.length, 1, 'não abriu outra conversa no CMV');
  assert.equal(db.get(CNPJ).fixado, true);
  cmv.fixacoes = []; // fixada: abrir de novo não toca mais o CMV
  await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.equal(cmv.fixacoes.length, 0);
});

test('setor retirado da config com conversa viva: abrir devolve a conversa existente; sem conversa, segue 400', async () => {
  await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  configurados = [9];
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.equal(r.status, 200);
  assert.ok(r.json.url.includes(`h=${H}`));
  assert.equal((await req('POST', '/chat/conversa', { corpo: { setorId: 12 } })).status, 400);
});

test('0144: outro setor com o ticket ENCERRADO → mesma URL, ticket movido com a nota fixa, {situacao:"aqui", setorAtualId:9}', async () => {
  const a = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  cmv.fixacoes = [];
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 9 } });
  assert.deepEqual(r.json, { url: a.json.url, situacao: 'aqui', setorAtualId: 9 });
  assert.deepEqual(cmv.lidos, [175887]);
  assert.deepEqual(cmv.fixacoes, [[175887, 9, 'Motorista escolheu este assunto no app.']]);
  assert.equal(cmv.abertas.length, 1, 'nenhuma entrada nova: um contato só');
  assert.deepEqual(chamadas.at(-1).corpo, { p_setor_id: 9, p_ticket_id: 175887 }); // setor efetivo gravado
});

test('0144: outro setor com o ticket em atendimento → 200 com a URL da MESMA conversa, sem mover, situacao em_atendimento', async () => {
  const a = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  cmv.fixacoes = []; cmv.estado = { status: 'open', userId: 4, queueId: 6 };
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 9 } });
  assert.deepEqual([r.status, r.json], [200, { url: a.json.url, situacao: 'em_atendimento', setorAtualId: 6 }]);
  assert.deepEqual(cmv.fixacoes, []);
  assert.equal(db.get(CNPJ).reservaViva, false, 'reserva da conta solta');
});

test('abertura travada por outra requisição além da espera → 409 CONVERSA_EM_ABERTURA', async () => {
  db.set(CNPJ, { reservaViva: true, setor: 6 }); // reserva viva de alguém
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.deepEqual([r.status, r.json], [409, { erro: 'CONVERSA_EM_ABERTURA' }]);
  assert.equal(cmv.abertas.length, 0);
});

test('setor fora da lista configurada → 400 SETOR_NAO_PERMITIDO e NADA vai ao CMV', async () => {
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 12 } }); // 12 existe no CMV mas não está configurado
  assert.deepEqual([r.status, r.json], [400, { erro: 'SETOR_NAO_PERMITIDO' }]);
  assert.equal(cmv.abertas.length + cmv.fixacoes.length, 0);
  assert.equal(chamadas.some((c) => c.nome === 'hub_chat_conversa_registrar'), false);
});

test('corpo inválido (setorId ausente, string, negativo, fracionário, array) → 400 VALIDACAO sem RPC', async () => {
  for (const corpo of [{}, { setorId: '6' }, { setorId: -1 }, { setorId: 0 }, { setorId: 1.5 }, { setorId: [6] }, { setorId: null }]) {
    const r = await req('POST', '/chat/conversa', { corpo });
    assert.deepEqual([r.status, r.json], [400, { erro: 'VALIDACAO' }], JSON.stringify(corpo));
  }
  assert.equal(chamadas.length, 0);
});

test('identidade do cookie: cnpj/contaId/empresa no corpo e na query são ignorados', async () => {
  await req('POST', '/chat/conversa?cnpj=22222222222222', {
    corpo: { setorId: 6, cnpj: '33333333333333', cnpjPrestador: '33333333333333', contaId: 99, empresaId: 1 },
  });
  assert.ok(chamadas.length >= 2);
  assert.ok(chamadas.every((c) => c.cnpj === CNPJ), 'toda RPC usa a claim da sessão');
  assert.ok(chamadas.every((c) => Object.keys(c.corpo).every((k) => k.startsWith('p_') && !/cnpj|conta|empresa/i.test(k))));
  assert.equal((await req('POST', '/chat/conversa', { cnpj: null, corpo: { setorId: 6 } })).status, 401);
});

test('motorista fora do grupo Movee / módulo desligado → 403 CHAT_INDISPONIVEL, sem CMV', async () => {
  elegivel = false;
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.deepEqual([r.status, r.json], [403, { erro: 'CHAT_INDISPONIVEL' }]);
  assert.equal(cmv.abertas.length, 0);
});

test('CMV recusa/cai: 502 com o código, a reserva é liberada e nenhum hash/nome/telefone vai a log', async () => {
  for (const [erro, codigo] of [
    [new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 503), 'CMV_INDISPONIVEL'],
    [new CmvErro('negocio', 'CANAL_SEM_CONVERSA', 0), 'CANAL_SEM_CONVERSA'],
    [new CmvErro('indisponivel', 'CMV_ENTRADA_AUSENTE', 0), 'CMV_ENTRADA_AUSENTE'],
  ]) {
    db.clear(); chamadas = []; cmv.erroAbrir = erro;
    const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
    assert.deepEqual([r.status, r.json], [502, { erro: codigo }]);
    assert.equal(chamadas.at(-1).nome, 'hub_chat_conversa_liberar');
    assert.equal(db.size, 0, 'sem linha pendente sobrando');
  }
  db.clear(); cmv.erroAbrir = null; cmv.ticketId = null; // canal sem ticketId: 502, canal segue registrado p/ re-tentar
  assert.deepEqual((await req('POST', '/chat/conversa', { corpo: { setorId: 6 } })).json, { erro: 'CANAL_SEM_TICKET' });
  assert.ok(!logs.join('\n').match(new RegExp(`${H}|Ana Teste|41999990001|12345678909`)));
});

test('limite do CMV (429): 429 CMV_OCUPADO com Retry-After, reserva liberada, nada gravado', async () => {
  cmv.erroAbrir = Object.assign(new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 429), { retryAfter: 17 });
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  assert.deepEqual([r.status, r.json], [429, { erro: 'CMV_OCUPADO' }]);
  assert.equal(ultimaResposta.headers.get('retry-after'), '17');
  assert.equal(chamadas.at(-1).nome, 'hub_chat_conversa_liberar');
  assert.equal(db.size, 0);
  assert.equal(chamadas.some((c) => c.nome === 'hub_chat_conversa_registrar'), false);
});

test('R2: falha ao encerrar não derruba a conversa (200) e o próximo abrir NÃO re-tenta', async () => {
  cmv.erroEncerrar = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 503);
  const warn = console.warn; const avisos = []; console.warn = (m) => avisos.push(String(m));
  let r;
  try { r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } }); } finally { console.warn = warn; }
  assert.equal(r.status, 200);
  assert.deepEqual(avisos, ['[chat-conversa] encerrar=falhou codigo=CMV_INDISPONIVEL']);
  cmv.erroEncerrar = null;
  assert.equal((await req('POST', '/chat/conversa', { corpo: { setorId: 6 } })).status, 200);
  assert.deepEqual(cmv.encerrados, [175887], 'só a tentativa da própria entrada (que falhou)');
  assert.equal(cmv.abertas.length, 1, 'não abriu outra conversa no CMV');
});

test('reserva perdida no registrar: entrega a conversa de quem registrou primeiro (sem duplicar)', async () => {
  const orig = db.set.bind(db);
  // outra requisição registra DEPOIS da nossa reserva e ANTES do nosso registrar
  const abrir = cliente.abrirConversaCanal;
  cliente.abrirConversaCanal = async (a) => { const x = await abrir(a); orig(CNPJ, { c: '8', h: 'ffffffffffffffffffffffffffffffff', t: 1, setor: 6 }); return x; };
  const r = await req('POST', '/chat/conversa', { corpo: { setorId: 6 } });
  cliente.abrirConversaCanal = abrir;
  assert.equal(r.status, 200);
  assert.ok(r.json.url.includes('h=ffffffffffffffffffffffffffffffff'));
});

test('erro de infra do banco → 502 INDISPONIVEL sem vazar a mensagem', async () => {
  cmv.erroListar = null;
  const app = express(); app.use(express.json());
  app.use('/m', (q, _s, n) => { q.motorista = { cnpjPrestador: CNPJ }; n(); }, criarRouterMotoristaChat({
    rpc: async () => { throw Object.assign(new Error('pg://segredo'), { body: 'conexao recusada segredo' }); },
    cliente, setores, limiteLeitura: (_q, _r, n) => n(), limiteEscrita: (_q, _r, n) => n(),
  }));
  const s = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const rr = await fetch(`http://127.0.0.1:${s.address().port}/m/chat/setores`);
  s.close();
  assert.deepEqual([rr.status, await rr.json()], [502, { erro: 'INDISPONIVEL' }]);
  assert.ok(!logs.join('\n').includes('segredo'));
});

// ---- identidade no emissor REAL da claim (rpcPadrao → hubPostgrestRequest), não no stub ----
test('rpcPadrao: a claim motoristaCnpj vem da sessão, mesmo com cnpj no corpo/query/cabeçalho', async () => {
  const Module = require('module');
  const orig = Module._load;
  const emitidas = [];
  Module._load = function (request) {
    if (request === '../lib/hub-postgrest') {
      return { hubPostgrestRequest: async (endpoint, metodo, corpo, claims) => { emitidas.push({ endpoint, corpo, claims }); return { setorIds: [6], naoLidas: {} }; } };
    }
    return orig.apply(this, arguments);
  };
  delete require.cache[require.resolve('../routes/motorista-chat')];
  let mod;
  try { mod = require('../routes/motorista-chat'); } finally { Module._load = orig; }
  const app = express(); app.use(express.json());
  app.use('/m', (q, _s, n) => { q.motorista = { cnpjPrestador: CNPJ }; n(); }, mod.criarRouterMotoristaChat({
    cliente, setores, limiteLeitura: (_q, _r, n) => n(), limiteEscrita: (_q, _r, n) => n(),
  }));
  const s = await new Promise((r) => { const x = app.listen(0, '127.0.0.1', () => r(x)); });
  const u = `http://127.0.0.1:${s.address().port}/m/chat`;
  await fetch(`${u}/setores?cnpj=22222222222222`, { headers: { 'x-cnpj': '22222222222222' } });
  await fetch(`${u}/conversa?cnpj=22222222222222`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ setorId: 6, cnpj: '33333333333333', motoristaCnpj: '33333333333333' }),
  });
  s.close();
  assert.ok(emitidas.length >= 2);
  for (const e of emitidas) assert.deepEqual(e.claims, { motoristaCnpj: CNPJ }, e.endpoint);
});
