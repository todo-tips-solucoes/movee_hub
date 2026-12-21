'use strict';
/** lib/chat-conversa-abrir.js — node --test tests/hub-chat-conversa-abrir-unit.test.js */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { abrirConversa, decidirTroca, criarTetoEntradas, ErroAbertura, REVALIDAR_APOS_MS } = require('../lib/chat-conversa-abrir');
const { CmvErro } = require('../lib/cmv-client');

const H = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const H2 = 'ffffffffffffffffffffffffffffffff';
const AGORA = Date.parse('2026-12-16T20:00:00Z');
const erroRpc = (token) => Object.assign(new Error('rpc'), { body: JSON.stringify({ message: token }) });

// Porta falsa: a MESMA máquina de estados das RPCs da 0144 (UMA conversa por conta; reserva por conta também na troca).
let linha; let ops; let cmv; let logs; let canais;
function porta(setorPedido = 6) {
  return {
    abrir: async () => {
      ops.push('abrir');
      if (linha?.reservaViva || (linha && !linha.h && linha.reservada)) return { estado: 'ocupada' };
      if (linha?.h) {
        if (!linha.fixado || linha.setor !== setorPedido) linha.reservaViva = true;
        return { estado: 'pronta', c: linha.c, h: linha.h, ticketId: linha.t ?? null, setorAtualId: linha.setor, fixar: !linha.fixado, encerrar: !!linha.encerrar, validadoEm: linha.validadoEm ?? null };
      }
      linha = { reservada: true, setor: setorPedido };
      return { estado: 'reservada', nome: 'Ana Teste', cpf: '12345678909' };
    },
    registrar: async ({ c, h }) => {
      ops.push('registrar');
      if (linha?.h || !linha) throw erroRpc('RESERVA_PERDIDA');
      linha = { c, h, t: null, setor: linha.setor, encerrar: true, validadoEm: new Date(AGORA).toISOString() };
    },
    fixado: async (t, s) => { ops.push(['fixado', t, s]); Object.assign(linha, { t, setor: s, fixado: true, reservaViva: false, validadoEm: new Date(AGORA).toISOString() }); },
    liberar: async () => { ops.push('liberar'); if (linha && !linha.h) linha = null; else if (linha) linha.reservaViva = false; },
    marcar: async (acao) => {
      ops.push(['marcar', acao]);
      Object.assign(linha, acao === 'encerrado' ? { encerrar: false } : { validadoEm: new Date(AGORA).toISOString() });
    },
    descartar: async (h) => { ops.push('descartar'); if (linha?.h === h) linha = null; },
  };
}
const cliente = {
  abrirConversaCanal: async (a) => { cmv.push(['abrir', a]); if (cmv.erroAbrir) throw cmv.erroAbrir; return { c: '8', h: canais.shift() }; },
  lerConfigCanal: async (c, h) => { cmv.push(['ler', h]); if (cmv.erroLer) throw cmv.erroLer; return cmv.mortos.has(h) ? null : { ticketId: cmv.ticket }; },
  lerTicket: async (t) => { cmv.push(['lerTicket', t]); if (cmv.erroTicket) throw cmv.erroTicket; return cmv.estado; },
  fixarSetorTicket: async (t, s, nota, o) => {
    cmv.push([...(nota === undefined ? ['fixar', t, s] : ['fixar', t, s, nota]), ...(o?.aguardando ? ['aguardando'] : [])]);
  },
  encerrarTicket: async (t) => { cmv.push(['encerrar', t]); if (cmv.erroEncerrar) throw cmv.erroEncerrar; },
};
const log = { info: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) };
const abrir = (extra = {}) => abrirConversa({
  porta: porta(extra.setorId ?? 6), cliente, setorId: 6, dormir: async () => {}, agora: () => AGORA, log, ...extra,
});
const soCmv = () => cmv.map((x) => x[0]);

beforeEach(() => {
  linha = null; ops = []; logs = []; canais = [H, H2];
  cmv = []; cmv.mortos = new Set(); cmv.ticket = 175887; cmv.estado = { status: 'closed', userId: null, queueId: 6 };
});

test('entrada nova: reserva → entrada SEM telefone com "Nome — CPF" → registrar → ler → fixar → gravar → ENCERRAR → marcar', async () => {
  const r = await abrir();
  assert.deepEqual(r, { c: '8', h: H, ticketId: 175887, reutilizada: false, situacao: 'aqui', setorAtualId: 6, emAtendimento: false });
  // R1: o corpo da entrada é SÓ o nome (o cliente do CMV manda semTelefone:true); telefone nunca chega ao CMV
  assert.deepEqual(cmv[0], ['abrir', { nome: 'Ana Teste — CPF 123.456.789-09' }]);
  assert.deepEqual(soCmv(), ['abrir', 'ler', 'fixar', 'encerrar']);
  assert.deepEqual(ops, ['abrir', 'registrar', ['fixado', 175887, 6], ['marcar', 'encerrado']]);
  assert.equal(linha.encerrar, false);
});

test('reaproveitada e recém-validada: zero chamadas ao CMV, ticketId da linha, reutilizada=true', async () => {
  await abrir();
  cmv.length = 0; ops = [];
  const r = await abrir();
  assert.deepEqual(r, { c: '8', h: H, ticketId: 175887, reutilizada: true, situacao: 'aqui', setorAtualId: 6, emAtendimento: false });
  assert.deepEqual([...cmv], []);
  assert.deepEqual(ops, ['abrir']);
});

test('R2: falha ao encerrar não derruba (devolve a conversa), loga só o código e NÃO re-tenta em outra abertura', async () => {
  cmv.erroEncerrar = new CmvErro('negocio', 'CMV_RECUSOU', 400);
  const r = await abrir();
  assert.equal(r.ticketId, 175887);
  assert.deepEqual(logs, ['[chat-conversa] encerrar=falhou codigo=CMV_RECUSOU']);
  assert.equal(ops.some((o) => Array.isArray(o) && o[1] === 'encerrado'), false, 'sem sucesso, não marca encerrado');
  // revisão adversarial: re-tentar depois pode encerrar atendimento em que o motorista/atendente já escreveu
  cmv.erroEncerrar = null; cmv.length = 0;
  await abrir();
  assert.deepEqual([...cmv], [], 'reaproveitar nunca encerra');
});

test('Achado 16/12: canal reaproveitado com validação velha que o CMV não conhece (404) → descarta e entra de novo', async () => {
  await abrir();
  linha.validadoEm = new Date(AGORA - REVALIDAR_APOS_MS - 1).toISOString();
  cmv.mortos.add(H); cmv.length = 0; ops = [];
  const r = await abrir();
  assert.deepEqual(r, { c: '8', h: H2, ticketId: 175887, reutilizada: false, situacao: 'aqui', setorAtualId: 6, emAtendimento: false });
  assert.deepEqual(soCmv(), ['ler', 'abrir', 'ler', 'fixar', 'encerrar']);
  assert.deepEqual(ops.slice(0, 3), ['abrir', 'descartar', 'abrir']);
  assert.deepEqual(logs, ['[chat-conversa] canal=descartado motivo=cmv_nao_conhece']);
  assert.ok(!logs.join('\n').includes(H), 'h nunca em log');
});

test('Achado: linha antiga (validadoEm null, de antes da 0143) é validada; viva → só marca validado', async () => {
  linha = { c: '8', h: H, t: 175887, setor: 6, fixado: true, validadoEm: null };
  const r = await abrir();
  assert.equal(r.reutilizada, true);
  assert.deepEqual(soCmv(), ['ler', 'lerTicket'], 'revalidar confere também o ticket (achado 18/12)');
  assert.deepEqual(ops, ['abrir', ['marcar', 'validado']]);
});

test('Achado: só o 404 descarta; indisponibilidade ou recusa de negócio na leitura NÃO apagam canal bom', async () => {
  linha = { c: '8', h: H, t: 175887, setor: 6, fixado: true, validadoEm: null };
  cmv.erroLer = new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 503);
  await assert.rejects(abrir(), (e) => e.codigo === 'CMV_INDISPONIVEL');
  assert.equal(linha.h, H, 'queda do CMV não apaga canal bom');
  cmv.erroLer = new CmvErro('negocio', 'CMV_RECUSOU', 400);
  ops = [];
  await assert.rejects(abrir(), (e) => e.codigo === 'CMV_RECUSOU');
  assert.equal(ops.includes('descartar'), false, 'recusa ambígua não descarta');
  assert.equal(linha.h, H);
});

test('teto do hub (podeEntrar) negado: HUB_SEM_VAGA com retryAfter, reserva liberada e NADA vai ao CMV', async () => {
  await assert.rejects(abrir({ podeEntrar: () => ({ ok: false, retryAfter: 42 }) }),
    (e) => e instanceof ErroAbertura && e.codigo === 'HUB_SEM_VAGA' && e.retryAfter === 42);
  assert.deepEqual([...cmv], []);
  assert.deepEqual(ops, ['abrir', 'liberar']);
  assert.equal(linha, null);
});

test('podeEntrar só é consultado para ENTRADA nova (reaproveitar não gasta vaga)', async () => {
  let n = 0;
  const pode = () => { n += 1; return { ok: true, retryAfter: 0 }; };
  await abrir({ podeEntrar: pode });
  await abrir({ podeEntrar: pode });
  assert.equal(n, 1);
});

test('reserva viva de outra requisição além da espera → CONVERSA_EM_ABERTURA (sem CMV)', async () => {
  linha = { reservada: true };
  await assert.rejects(abrir(), (e) => e instanceof ErroAbertura && e.codigo === 'CONVERSA_EM_ABERTURA' && e.retryAfter > 0);
  assert.deepEqual([...cmv], []);
  assert.equal(ops.length, 9);
});

test('CMV recusa a entrada: reserva liberada e o erro sobe; nome/CPF/h nunca em log', async () => {
  cmv.erroAbrir = Object.assign(new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 429), { retryAfter: 9 });
  await assert.rejects(abrir(), (e) => e.status === 429);
  assert.deepEqual(ops, ['abrir', 'liberar']);
  assert.ok(!logs.join('\n').match(/Ana|12345678909|123\.456|a1b2c3/));
});

test('criarTetoEntradas: 2 por minuto; a 3ª espera o 1º sair da janela', () => {
  let t = 0;
  const pode = criarTetoEntradas(2, 60_000, () => t);
  assert.equal(pode().ok, true);
  t = 10_000;
  assert.equal(pode().ok, true);
  t = 20_000;
  assert.deepEqual(pode(), { ok: false, retryAfter: 40 });
  t = 60_000;
  assert.equal(pode().ok, true, 'a 1ª saiu da janela');
  assert.equal(pode().ok, false);
});

// ---- 0144 / trava 17/12: UMA conversa por conta; trocar de setor = updateAPI só no ticket encerrado ----
test('decidirTroca: tabela inteira da regra do operador (sem exceção)', () => {
  const T = (status, userId, queueId) => ({ status, userId, queueId });
  const casos = [
    [T('open', 5, 9), 9, { acao: 'nada', situacao: 'aqui' }], // já no setor pedido, qualquer status
    [T('pending', null, 9), 9, { acao: 'nada', situacao: 'aqui' }],
    [T('closed', null, 6), 9, { acao: 'mover', situacao: 'aqui' }],
    [T('closed', 5, 6), 9, { acao: 'mover', situacao: 'aqui' }], // "Retornar ao mesmo atendente" desligado
    [T('open', 5, 6), 9, { acao: 'recusar', situacao: 'em_atendimento' }],
    [T('open', null, 6), 9, { acao: 'recusar', situacao: 'em_atendimento' }],
    [T('pending', 5, 6), 9, { acao: 'recusar', situacao: 'em_atendimento' }],
    [T('pending', null, 6), 9, { acao: 'recusar', situacao: 'aguardando' }], // D5: não move
    [T('pending', null, null), 9, { acao: 'mover', situacao: 'aqui' }], // sem setor e sem dono: só o admin vê
    [T('pending', 5, null), 9, { acao: 'recusar', situacao: 'em_atendimento' }],
    [T('outro', null, 6), 9, { acao: 'recusar', situacao: 'em_atendimento' }], // desconhecido: fail-closed
  ];
  for (const [t, s, esperado] of casos) assert.deepEqual(decidirTroca(t, s), esperado, JSON.stringify([t, s]));
  assert.throws(() => decidirTroca(null, 9), (e) => e instanceof CmvErro && e.codigo === 'TICKET_NAO_ENCONTRADO');
});

const pronta = (extra = {}) => { linha = { c: '8', h: H, t: 175887, setor: 6, fixado: true, validadoEm: new Date(AGORA).toISOString(), ...extra }; };

test('troca de setor, ticket ENCERRADO: lerTicket ANTES do updateAPI (com nota), grava o setor novo e solta a reserva', async () => {
  pronta();
  const r = await abrir({ setorId: 9, nota: 'Motorista escolheu este assunto no app.' });
  assert.deepEqual(r, { c: '8', h: H, ticketId: 175887, reutilizada: true, situacao: 'aqui', setorAtualId: 9, emAtendimento: false });
  assert.deepEqual([...cmv], [['lerTicket', 175887], ['fixar', 175887, 9, 'Motorista escolheu este assunto no app.']]);
  assert.deepEqual(ops, ['abrir', ['fixado', 175887, 9]]);
  assert.equal(linha.reservaViva, false);
});

test('troca recusada (em atendimento / aguardando): ZERO updateAPI, grava o setor REAL do CMV e devolve a situação', async () => {
  for (const [estado, situacao] of [
    [{ status: 'open', userId: 5, queueId: 83 }, 'em_atendimento'],
    [{ status: 'pending', userId: 5, queueId: 83 }, 'em_atendimento'],
    [{ status: 'pending', userId: null, queueId: 83 }, 'aguardando'],
  ]) {
    pronta(); cmv.length = 0; ops = []; logs = []; cmv.estado = estado;
    const r = await abrir({ setorId: 9 });
    assert.deepEqual([r.situacao, r.setorAtualId, r.h], [situacao, 83, H], situacao);
    assert.deepEqual(soCmv(), ['lerTicket'], 'nenhum updateAPI');
    assert.deepEqual(ops, ['abrir', ['fixado', 175887, 83]]);
    assert.deepEqual(logs, [`[chat-conversa] troca=recusada situacao=${situacao}`]);
  }
});

test('ticket SEM setor e sem dono no CMV (fixar falhou / reabertura antes do refix): MOVE para o setor pedido', async () => {
  pronta(); cmv.length = 0; ops = []; cmv.estado = { status: 'pending', userId: null, queueId: null };
  const r = await abrir({ setorId: 9 });
  assert.deepEqual([r.situacao, r.setorAtualId], ['aqui', 9]);
  assert.deepEqual(soCmv(), ['lerTicket', 'fixar']);
});

test('ticket sem setor MAS com dono: não move (em_atendimento)', async () => {
  pronta(); cmv.length = 0; cmv.estado = { status: 'pending', userId: 5, queueId: null };
  const r = await abrir({ setorId: 9 });
  assert.equal(r.situacao, 'em_atendimento');
  assert.deepEqual(soCmv(), ['lerTicket']);
});

test('equipe (hub): mesmo setor no espelho ainda lê o CMV; ticket aberto em outro setor → recusa, sem updateAPI', async () => {
  pronta({ setor: 9 }); cmv.length = 0; ops = [];
  cmv.estado = { status: 'open', userId: 3, queueId: 83 };
  const r = await abrir({ setorId: 9, equipe: true });
  assert.deepEqual([r.situacao, r.setorAtualId], ['em_atendimento', 83]);
  assert.deepEqual(soCmv(), ['lerTicket']);
  pronta({ setor: 9 }); cmv.length = 0;
  const semLer = await abrir({ setorId: 9 });
  assert.equal(semLer.situacao, 'aqui');
  assert.deepEqual(soCmv(), [], 'app no mesmo setor: zero chamadas');
});

test('fail-closed: GET do ticket falha → nenhum updateAPI, nada gravado, reserva solta e o erro sobe', async () => {
  for (const [erro, estado, codigo] of [
    [new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 503), undefined, 'CMV_INDISPONIVEL'],
  ]) {
    pronta(); cmv.length = 0; ops = []; cmv.erroTicket = erro; cmv.estado = estado;
    await assert.rejects(abrir({ setorId: 9 }), (e) => e.codigo === codigo);
    assert.deepEqual(soCmv(), ['lerTicket'], codigo);
    assert.deepEqual(ops, ['abrir', 'liberar'], codigo);
    assert.deepEqual([linha.setor, linha.reservaViva], [6, false]);
  }
});

test('mesmo setor e canal validado: 0 chamadas ao CMV (nem lerTicket)', async () => {
  pronta();
  const r = await abrir({ setorId: 6 });
  assert.deepEqual([r.situacao, r.setorAtualId], ['aqui', 6]);
  assert.deepEqual([...cmv], []);
});

test('troca já resolvida no CMV (ticket no setor pedido): só o GET, sem updateAPI', async () => {
  pronta(); cmv.estado = { status: 'open', userId: 5, queueId: 9 };
  const r = await abrir({ setorId: 9 });
  assert.deepEqual([r.situacao, r.setorAtualId], ['aqui', 9]);
  assert.deepEqual(soCmv(), ['lerTicket']);
});

test('troca concorrente na mesma conta (reserva viva) → a 2ª espera e desiste com CONVERSA_EM_ABERTURA, sem CMV', async () => {
  pronta({ reservaViva: true });
  await assert.rejects(abrir({ setorId: 9 }), (e) => e instanceof ErroAbertura && e.codigo === 'CONVERSA_EM_ABERTURA');
  assert.deepEqual([...cmv], []);
});

test('troca com canal velho: revalida o canal (1 GET), lê o ticket (1 GET) e move (1 updateAPI) — nada de entrada nova', async () => {
  pronta({ validadoEm: null });
  const r = await abrir({ setorId: 9 });
  assert.equal(r.setorAtualId, 9);
  assert.deepEqual(soCmv(), ['ler', 'lerTicket', 'fixar']);
  assert.equal(cmv.some((x) => x[0] === 'abrir'), false);
});

test('Achado 18/12: contato apagado no CMV (canal 200, ticket 404) na TROCA → descarta e entra de novo, sem updateAPI no morto', async () => {
  pronta(); canais = [H2]; cmv.length = 0; ops = []; logs = []; cmv.estado = null;
  const r = await abrir({ setorId: 9 });
  assert.deepEqual([r.reutilizada, r.h, r.situacao], [false, H2, 'aqui']);
  assert.deepEqual(soCmv(), ['lerTicket', 'abrir', 'ler', 'fixar', 'encerrar']);
  assert.equal(cmv.some((x) => x[0] === 'fixar' && x[1] === 175887 && x[2] === 9 && x[3]), false, 'nada movido no ticket morto');
  assert.ok(ops.includes('descartar'));
  assert.deepEqual(logs, ['[chat-conversa] canal=descartado motivo=cmv_nao_conhece']);
});

test('Achado 18/12: revalidação no mesmo setor com ticket 404 → descarta e entra de novo; ticket vivo → só marca validado', async () => {
  pronta({ validadoEm: null }); canais = [H2]; cmv.length = 0; ops = []; cmv.estado = null;
  const r = await abrir({ setorId: 6 });
  assert.deepEqual([r.reutilizada, r.h], [false, H2]);
  assert.deepEqual(soCmv().slice(0, 3), ['ler', 'lerTicket', 'abrir']);
  pronta({ validadoEm: null }); cmv.length = 0; ops = []; cmv.estado = { status: 'closed', userId: null, queueId: 6 };
  const vivo = await abrir({ setorId: 6 });
  assert.equal(vivo.reutilizada, true);
  assert.deepEqual(soCmv(), ['ler', 'lerTicket']);
  assert.deepEqual(ops, ['abrir', ['marcar', 'validado']]);
});

// ---- 20/12: a equipe chama pelo hub → o ticket fica em AGUARDANDO no setor (o app segue encerrando a entrada) ----
const NOTA = 'Equipe chamou o motorista pelo hub para o setor Financeiro.';

test('equipe, entrada nova: fixa com a nota e em Aguardando na MESMA chamada; NÃO encerra nem marca encerrado', async () => {
  const r = await abrir({ equipe: true, nota: NOTA });
  assert.deepEqual([r.situacao, r.setorAtualId, r.reutilizada], ['aqui', 6, false]);
  assert.deepEqual(cmv.filter((x) => x[0] === 'fixar'), [['fixar', 175887, 6, NOTA, 'aguardando']]);
  assert.deepEqual(soCmv(), ['abrir', 'ler', 'fixar'], 'nenhum encerrar');
  assert.ok(!ops.some((o) => Array.isArray(o) && o[0] === 'marcar'), 'nada de marcar encerrado');
});

test('equipe, ticket ENCERRADO no próprio setor: reabre em Aguardando (1 updateAPI, sem dono)', async () => {
  pronta(); cmv.length = 0; cmv.estado = { status: 'closed', userId: 4, queueId: 6 };
  const r = await abrir({ setorId: 6, equipe: true, nota: NOTA });
  assert.deepEqual([r.situacao, r.setorAtualId], ['aqui', 6]);
  assert.deepEqual([...cmv], [['lerTicket', 175887], ['fixar', 175887, 6, NOTA, 'aguardando']]);
});

test('equipe, ticket ENCERRADO em outro setor: move e reabre em Aguardando na mesma chamada', async () => {
  pronta(); cmv.length = 0; cmv.estado = { status: 'closed', userId: null, queueId: 6 };
  const r = await abrir({ setorId: 9, equipe: true, nota: NOTA });
  assert.deepEqual([r.situacao, r.setorAtualId], ['aqui', 9]);
  assert.deepEqual([...cmv], [['lerTicket', 175887], ['fixar', 175887, 9, NOTA, 'aguardando']]);
});

test('equipe, ticket já em Aguardando ou em atendimento no setor: nada muda (só o GET); emAtendimento diz se já tem alguém', async () => {
  for (const [estado, comAlguem] of [
    [{ status: 'pending', userId: null, queueId: 6 }, false],
    [{ status: 'open', userId: 3, queueId: 6 }, true],
    [{ status: 'pending', userId: 3, queueId: 6 }, true],
  ]) {
    pronta(); cmv.length = 0; cmv.estado = estado;
    const r = await abrir({ setorId: 6, equipe: true, nota: NOTA });
    assert.deepEqual([r.situacao, r.setorAtualId, r.emAtendimento], ['aqui', 6, comAlguem], estado.status);
    assert.deepEqual(soCmv(), ['lerTicket'], estado.status);
  }
});

test('app (sem equipe): entrada nova segue ENCERRADA e troca de encerrado segue encerrada (sem aguardando)', async () => {
  await abrir();
  assert.deepEqual(soCmv(), ['abrir', 'ler', 'fixar', 'encerrar']);
  assert.ok(!cmv.some((x) => x.includes('aguardando')));
  pronta(); cmv.length = 0; cmv.estado = { status: 'closed', userId: null, queueId: 6 };
  await abrir({ setorId: 9, nota: 'nota do app' });
  assert.deepEqual([...cmv], [['lerTicket', 175887], ['fixar', 175887, 9, 'nota do app']]);
});
