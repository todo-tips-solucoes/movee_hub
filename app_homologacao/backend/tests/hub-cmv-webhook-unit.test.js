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
  return nome === 'hub_chat_conversa_por_ticket' ? conversa : rpcResp;
};
let conversa; let fixacoes; let fixarErro; let listaSetores; let ticket; let lidos;
const cliente = {
  fixarSetorTicket: async (t, q) => { fixacoes.push([t, q]); if (fixarErro) throw new Error('boom'); },
  lerTicket: async (t) => { lidos.push(t); if (ticket instanceof Error) throw ticket; return ticket; },
};
const setores = { listar: async () => { if (listaSetores instanceof Error) throw listaSetores; return listaSetores; } };
const esperar = () => new Promise((r) => { setTimeout(r, 30); }); // o refixar roda DEPOIS da resposta 200

before(async () => {
  const app = express();
  // igual ao server.js: o parser global NÃO pode consumir o corpo desta rota (ela vem antes dele)
  app.use('/api/v1/integracoes/cmv/webhook', criarRouterWebhook({ rpc, env, log, cliente, setores }));
  app.use(express.json());
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/v1/integracoes/cmv/webhook`;
});
after(() => server.close());
beforeEach(() => {
  rpcs = []; rpcResp = 'push'; env.CMV_EMPRESA_TOKEN = CHAVE; logs = []; conversa = null; fixacoes = []; fixarErro = false; lidos = [];
  ticket = { status: 'pending', userId: null, queueId: null }; // reabertura recém-chegada: Aguardando, sem dono, sem setor
  listaSetores = [{ id: 6, nome: 'Financeiro' }, { id: 9, nome: 'Operacional' }];
});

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
    args: {
      p_evento_id: fixture.eventoId, p_telefones: ['554199999999', '5541999999999'], p_push: true,
      p_chamado_id: 15321, p_setores: { 6: 'Financeiro', 9: 'Operacional' },
    },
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
    com({ sender: '14155550100', chamadoId: null }),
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
  assert.ok(logs.every((l) => /^\[cmv-webhook\] (resultado=\w+|desligado: sem_chave|refixar=(falhou|ok|mantido)|setor_equipe=falhou|corrida=movido_com_dono|msg fila=(\d+|-) status=(open|pending|closed|-)|troca fila=(\d+|-) origem=[a-z]+ reab=[01])$/.test(l)));
});

// ---- V2: conversa por setor ----
test('push por chamadoId: vai o chamadoId e os nomes dos setores (título "<Setor> respondeu" é montado no banco)', async () => {
  await enviar(com({ chamadoId: 175887 }));
  assert.equal(rpcs[0].args.p_chamado_id, 175887);
  assert.deepEqual(rpcs[0].args.p_setores, { 6: 'Financeiro', 9: 'Operacional' });
});

test('push com chamadoId mas SEM telefone aproveitável (contato semTelefone) ainda dispara; sem nenhum dos dois, não', async () => {
  let r = await enviar(com({ sender: 'sem-telefone', chamadoId: 175887 }));
  assert.equal(r.status, 200);
  assert.deepEqual([rpcs[0].args.p_push, rpcs[0].args.p_telefones], [true, []]);
  rpcs = [];
  await enviar(com({ sender: 'sem-telefone', chamadoId: 'x' }));
  assert.equal(rpcs[0].args.p_push, false);
  assert.equal(rpcs[0].args.p_chamado_id, null);
});

test('fallback por telefone (ticket antigo): chamadoId inválido vira null e o telefone segue', async () => {
  for (const ruim of [0, -3, 1.5, '15x21', '', '-3', '0', null, 2 ** 60]) {
    rpcs = [];
    await enviar(com({ chamadoId: ruim }));
    assert.equal(rpcs[0].args.p_chamado_id, null, String(ruim));
    assert.equal(rpcs[0].args.p_push, true);
    assert.deepEqual(rpcs[0].args.p_telefones, ['554199999999', '5541999999999']);
  }
});

test('lista de setores do CMV fora do ar não derruba o webhook: p_setores={} e 200', async () => {
  listaSetores = new Error('cmv fora');
  const r = await enviar(com({ chamadoId: 175887 }));
  assert.deepEqual([r.status, r.json], [200, { resultado: 'push' }]);
  assert.deepEqual(rpcs[0].args.p_setores, {});
});

test('chamadoId numérico em string ("175887") vale como o número', async () => {
  await enviar(com({ chamadoId: '175887' }));
  assert.equal(rpcs[0].args.p_chamado_id, 175887);
});

const REABERTURA = { acao: 'action_from_user', fromMe: false, mensagem: undefined, ticketData: { reabertura: true, status: 'open' }, origemDoEvento: 'contato' };

test('reabertura de conversa conhecida: responde 200 e re-fixa o setor no ticket (best-effort)', async () => {
  conversa = { contaId: 7, setorId: 6 };
  rpcResp = 'registrado';
  const r = await enviar(com({ ...REABERTURA, chamadoId: 175887 }));
  assert.deepEqual([r.status, r.json], [200, { resultado: 'registrado' }]);
  await esperar();
  assert.deepEqual(rpcs.map((x) => x.nome), ['hub_cmv_webhook_registrar', 'hub_chat_conversa_por_ticket']);
  assert.deepEqual(rpcs[1].args, { p_ticket_id: 175887 });
  assert.deepEqual(fixacoes, [[175887, 6]]);
});

test('reabertura no topo do payload e chamadoId em string também re-fixam o setor', async () => {
  conversa = { contaId: 7, setorId: 6 };
  rpcResp = 'registrado';
  const { ticketData, ...topo } = REABERTURA;
  await enviar(com({ ...topo, reabertura: true, chamadoId: '175887' }));
  await esperar();
  assert.deepEqual(fixacoes, [[175887, 6]]);
});

test('reabertura NÃO re-fixa: ticket sem conversa, evento repetido, origem "api" (eco da nossa fixação), sem reabertura', async () => {
  const casos = [
    [{ ...REABERTURA }, null, 'registrado'],
    [{ ...REABERTURA }, { contaId: 7, setorId: 6 }, 'repetido'],
    [{ ...REABERTURA, origemDoEvento: 'api' }, { contaId: 7, setorId: 6 }, 'registrado'],
    [{ ...REABERTURA, ticketData: { reabertura: false } }, { contaId: 7, setorId: 6 }, 'registrado'],
  ];
  for (const [extra, conv, resultado] of casos) {
    fixacoes = []; conversa = conv; rpcResp = resultado;
    await enviar(com({ ...extra, chamadoId: 175887 }));
    await esperar();
    assert.deepEqual(fixacoes, [], JSON.stringify([extra, resultado]));
  }
});

test('falha ao re-fixar não muda a resposta (200) e só loga o aviso fixo', async () => {
  conversa = { contaId: 7, setorId: 6 }; rpcResp = 'registrado'; fixarErro = true;
  const r = await enviar(com({ ...REABERTURA, chamadoId: 175887 }));
  await esperar();
  assert.equal(r.status, 200);
  assert.ok(logs.includes('[cmv-webhook] refixar=falhou'));
});

// ---- 09/12: em produção a reabertura caiu no setor de entrada por um action_from_user separado ----
const TROCA = (queueId, origemDoEvento) => ({ acao: 'action_from_user', fromMe: false, mensagem: undefined,
  ticketData: { queueId }, ticketData_completo: { queueId: null }, origemDoEvento });

test('troca automática para o setor de entrada (sistema/contato/chatbot) volta ao setor da conversa', async () => {
  for (const origem of ['sistema', 'contato', 'chatbot']) {
    fixacoes = []; conversa = { contaId: 7, setorId: 9 }; rpcResp = 'registrado'; ticket = { status: 'pending', userId: null, queueId: 6 };
    await enviar(com({ ...TROCA(6, origem), chamadoId: 175924 }));
    await esperar();
    assert.deepEqual(fixacoes, [[175924, 9]], origem);
  }
});

test('trava 17/12: o refix SÓ move ticket Aguardando sem dono (lido no CMV); em atendimento, com dono ou GET falhando → não move', async () => {
  for (const [t, esperado, logEsperado] of [
    [{ status: 'pending', userId: null, queueId: 6 }, [[175924, 9]], 'refixar=ok'],
    [{ status: 'open', userId: 3, queueId: 6 }, [], 'refixar=mantido'],
    [{ status: 'open', userId: null, queueId: 6 }, [], 'refixar=mantido'],
    [{ status: 'pending', userId: 3, queueId: 6 }, [], 'refixar=mantido'],
    [{ status: 'closed', userId: null, queueId: 6 }, [], 'refixar=mantido'],
    [{ status: 'pending', userId: null, queueId: 83 }, [], 'refixar=mantido'], // aviso atrasado: o ticket já está em outro setor
    [null, [], 'refixar=falhou'], // 404: ticket sumiu
    [new Error('cmv fora'), [], 'refixar=falhou'],
  ]) {
    fixacoes = []; lidos = []; logs = []; ticket = t; conversa = { contaId: 7, setorId: 9 }; rpcResp = 'registrado';
    await enviar(com({ ...TROCA(6, 'sistema'), chamadoId: 175924 }));
    await esperar();
    assert.deepEqual(fixacoes, esperado, JSON.stringify(t));
    assert.deepEqual(lidos, [175924], 'lerTicket ANTES de qualquer updateAPI');
    assert.ok(logs.includes(`[cmv-webhook] ${logEsperado}`), JSON.stringify([t, logs]));
  }
});

test('troca feita pela equipe no CMV (painel/flowbuilder/ia) grava o setor atual da conversa (RPC) e não move nada', async () => {
  for (const origem of ['painel', 'flowbuilder', 'ia']) {
    rpcs = []; fixacoes = []; lidos = []; rpcResp = 'registrado';
    await enviar(com({ ...TROCA(83, origem), chamadoId: '175924' }));
    await esperar();
    assert.deepEqual(rpcs.slice(1), [{ nome: 'hub_chat_conversa_setor_por_ticket', args: { p_ticket_id: 175924, p_setor_id: 83 } }], origem);
    assert.deepEqual([fixacoes, lidos], [[], []]);
  }
  // eco da NOSSA troca (api), troca automática, evento repetido e troca sem setor NÃO gravam
  for (const [ev, res] of [[TROCA(83, 'api'), 'registrado'], [TROCA(83, 'contato'), 'registrado'], [TROCA(83, 'painel'), 'repetido'], [TROCA(null, 'painel'), 'registrado']]) {
    rpcs = []; rpcResp = res;
    await enviar(com({ ...ev, chamadoId: 175924 }));
    await esperar();
    assert.equal(rpcs.some((x) => x.nome === 'hub_chat_conversa_setor_por_ticket'), false, JSON.stringify([ev.origemDoEvento, res]));
  }
});

test('corrida GET→updateAPI: só o eco "api" com dono (e não encerrado) loga corrida=movido_com_dono; nada é revertido', async () => {
  rpcResp = 'registrado';
  const eco = (td) => com({ acao: 'action_from_user', fromMe: false, mensagem: undefined, origemDoEvento: 'api', chamadoId: 175924, ticketData: { queueId: 9, ...td } });
  await enviar(eco({ userId: 3, status: 'pending' }));
  await esperar();
  assert.equal(logs.filter((l) => l === '[cmv-webhook] corrida=movido_com_dono').length, 1);
  logs = [];
  for (const td of [{ userId: null, status: 'pending' }, { userId: 3, status: 'closed' }, {}]) await enviar(eco(td));
  await esperar();
  assert.equal(logs.includes('[cmv-webhook] corrida=movido_com_dono'), false);
  assert.deepEqual(fixacoes, []);
});

test('troca NÃO re-fixa: feita por gente/fluxo, eco "api", já no setor certo, origem desconhecida, ticket sem conversa', async () => {
  const casos = [
    [TROCA(6, 'painel'), { contaId: 7, setorId: 9 }],
    [TROCA(6, 'flowbuilder'), { contaId: 7, setorId: 9 }],
    [TROCA(6, 'ia'), { contaId: 7, setorId: 9 }],
    [TROCA(6, 'api'), { contaId: 7, setorId: 9 }],
    [TROCA(9, 'sistema'), { contaId: 7, setorId: 9 }],
    [TROCA(6, 'qualquer'), { contaId: 7, setorId: 9 }],
    [TROCA(6, 'sistema'), null],
  ];
  for (const [ev, conv] of casos) {
    fixacoes = []; conversa = conv; rpcResp = 'registrado';
    await enviar(com({ ...ev, chamadoId: 175924 }));
    await esperar();
    assert.deepEqual(fixacoes, [], JSON.stringify([ev.origemDoEvento, ev.ticketData, conv]));
  }
});

test('troca: log só com palavras conhecidas (origem de fora vira "outra")', async () => {
  rpcResp = 'registrado';
  await enviar(com({ ...TROCA(6, 'sistema'), chamadoId: 175924 }));
  await enviar(com({ ...TROCA(6, '<script>'), chamadoId: 175924 }));
  assert.ok(logs.includes('[cmv-webhook] troca fila=6 origem=sistema reab=0'));
  assert.ok(logs.includes('[cmv-webhook] troca fila=6 origem=outra reab=0'));
});

// ---- 17/12: o motorista escreve no ticket encerrado e o CMV o reabre SEM setor, sem action_from_user ----
const MSG = (extra) => ({ acao: 'from_internal', fromMe: false, mensagem: { body: 'oi', fromMe: false }, origemDoEvento: 'contato', ticketData: { status: 'pending' }, ...extra });

test('mensagem do motorista num ticket sem setor (queueId nulo/ausente) re-fixa o setor da conversa', async () => {
  for (const extra of [{ queueId: null }, { queueId: undefined }, { queueId: 0 }]) {
    fixacoes = []; conversa = { contaId: 7, setorId: 9 }; rpcResp = 'registrado';
    await enviar(com({ ...MSG(extra), chamadoId: 177080 }));
    await esperar();
    assert.deepEqual(fixacoes, [[177080, 9]], JSON.stringify(extra));
    assert.ok(logs.includes('[cmv-webhook] msg fila=- status=pending') && logs.includes('[cmv-webhook] refixar=ok'));
    logs = [];
  }
});

test('mensagem NÃO re-fixa: ticket com setor (respeita transferência), em atendimento ou sem status, mensagem da equipe, ticket sem conversa, repetida', async () => {
  const casos = [
    [MSG({ queueId: 6 }), { contaId: 7, setorId: 9 }, 'registrado'],
    [MSG({ queueId: '9' }), { contaId: 7, setorId: 9 }, 'registrado'],
    [MSG({ fromMe: true, queueId: null }), { contaId: 7, setorId: 9 }, 'registrado'],
    [MSG({ queueId: null }), null, 'registrado'],
    [MSG({ queueId: null, ticketData: { status: 'open' } }), { contaId: 7, setorId: 9 }, 'registrado'],
    [MSG({ queueId: null, ticketData: undefined }), { contaId: 7, setorId: 9 }, 'registrado'],
    [MSG({ queueId: null }), { contaId: 7, setorId: 9 }, 'repetido'],
  ];
  for (const [ev, conv, resultado] of casos) {
    fixacoes = []; conversa = conv; rpcResp = resultado;
    await enviar(com({ ...ev, chamadoId: 177080 }));
    await esperar();
    assert.deepEqual(fixacoes, [], JSON.stringify([ev, conv, resultado]));
  }
});
