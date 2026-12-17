'use strict';
/** lib/chat-conversa-abrir.js — node --test tests/hub-chat-conversa-abrir-unit.test.js */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { abrirConversa, criarTetoEntradas, ErroAbertura, REVALIDAR_APOS_MS } = require('../lib/chat-conversa-abrir');
const { CmvErro } = require('../lib/cmv-client');

const H = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const H2 = 'ffffffffffffffffffffffffffffffff';
const AGORA = Date.parse('2026-12-16T20:00:00Z');
const erroRpc = (token) => Object.assign(new Error('rpc'), { body: JSON.stringify({ message: token }) });

// Porta falsa: a MESMA máquina de estados das RPCs da 0143 (uma conversa conta×setor).
let linha; let ops; let cmv; let logs; let canais;
function porta() {
  return {
    abrir: async () => {
      ops.push('abrir');
      if (linha?.h) {
        return { estado: 'pronta', c: linha.c, h: linha.h, ticketId: linha.t ?? null, fixar: !linha.fixado, encerrar: !!linha.encerrar, validadoEm: linha.validadoEm ?? null };
      }
      if (linha?.reservada) return { estado: 'ocupada' };
      linha = { reservada: true };
      return { estado: 'reservada', nome: 'Ana Teste', cpf: '12345678909' };
    },
    registrar: async ({ c, h }) => {
      ops.push('registrar');
      if (linha?.h || !linha) throw erroRpc('RESERVA_PERDIDA');
      linha = { c, h, t: null, encerrar: true, validadoEm: new Date(AGORA).toISOString() };
    },
    fixado: async (t) => { ops.push(['fixado', t]); Object.assign(linha, { t, fixado: true, validadoEm: new Date(AGORA).toISOString() }); },
    liberar: async () => { ops.push('liberar'); if (linha && !linha.h) linha = null; },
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
  fixarSetorTicket: async (t, s) => { cmv.push(['fixar', t, s]); },
  encerrarTicket: async (t) => { cmv.push(['encerrar', t]); if (cmv.erroEncerrar) throw cmv.erroEncerrar; },
};
const log = { info: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)) };
const abrir = (extra = {}) => abrirConversa({
  porta: porta(), cliente, setorId: 6, dormir: async () => {}, agora: () => AGORA, log, ...extra,
});
const soCmv = () => cmv.map((x) => x[0]);

beforeEach(() => {
  linha = null; ops = []; logs = []; canais = [H, H2];
  cmv = []; cmv.mortos = new Set(); cmv.ticket = 175887;
});

test('entrada nova: reserva → entrada SEM telefone com "Nome — CPF" → registrar → ler → fixar → gravar → ENCERRAR → marcar', async () => {
  const r = await abrir();
  assert.deepEqual(r, { c: '8', h: H, ticketId: 175887, reutilizada: false });
  // R1: o corpo da entrada é SÓ o nome (o cliente do CMV manda semTelefone:true); telefone nunca chega ao CMV
  assert.deepEqual(cmv[0], ['abrir', { nome: 'Ana Teste — CPF 123.456.789-09' }]);
  assert.deepEqual(soCmv(), ['abrir', 'ler', 'fixar', 'encerrar']);
  assert.deepEqual(ops, ['abrir', 'registrar', ['fixado', 175887], ['marcar', 'encerrado']]);
  assert.equal(linha.encerrar, false);
});

test('reaproveitada e recém-validada: zero chamadas ao CMV, ticketId da linha, reutilizada=true', async () => {
  await abrir();
  cmv.length = 0; ops = [];
  const r = await abrir();
  assert.deepEqual(r, { c: '8', h: H, ticketId: 175887, reutilizada: true });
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
  assert.deepEqual(r, { c: '8', h: H2, ticketId: 175887, reutilizada: false });
  assert.deepEqual(soCmv(), ['ler', 'abrir', 'ler', 'fixar', 'encerrar']);
  assert.deepEqual(ops.slice(0, 3), ['abrir', 'descartar', 'abrir']);
  assert.deepEqual(logs, ['[chat-conversa] canal=descartado motivo=cmv_nao_conhece']);
  assert.ok(!logs.join('\n').includes(H), 'h nunca em log');
});

test('Achado: linha antiga (validadoEm null, de antes da 0143) é validada; viva → só marca validado', async () => {
  linha = { c: '8', h: H, t: 175887, fixado: true, validadoEm: null };
  const r = await abrir();
  assert.equal(r.reutilizada, true);
  assert.deepEqual(soCmv(), ['ler']);
  assert.deepEqual(ops, ['abrir', ['marcar', 'validado']]);
});

test('Achado: só o 404 descarta; indisponibilidade ou recusa de negócio na leitura NÃO apagam canal bom', async () => {
  linha = { c: '8', h: H, t: 175887, fixado: true, validadoEm: null };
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
