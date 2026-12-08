'use strict';
/** lib/cmv-setores.js — node --test tests/hub-cmv-setores-unit.test.js */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { criarLeitorSetores, leitorSetores } = require('../lib/cmv-setores');

const mk = () => {
  const c = { n: 0, falha: false, lista: [{ id: 6, nome: 'Financeiro' }] };
  c.listarSetores = async () => { c.n += 1; await new Promise((r) => { setImmediate(r); }); if (c.falha) throw new Error('cmv'); return c.lista; };
  return c;
};

test('cache de 60 s: 2ª leitura não vai ao CMV; depois do TTL, vai', async () => {
  let t = 1000; const c = mk();
  const l = criarLeitorSetores(c, { agora: () => t });
  await l.listar(); await l.listar();
  assert.equal(c.n, 1);
  t += 59_999; await l.listar();
  assert.equal(c.n, 1);
  t += 2; await l.listar();
  assert.equal(c.n, 2);
});

test('single-flight: 20 leituras simultâneas = 1 chamada', async () => {
  const c = mk(); const l = criarLeitorSetores(c);
  const r = await Promise.all(Array.from({ length: 20 }, () => l.listar()));
  assert.equal(c.n, 1);
  assert.ok(r.every((x) => x === r[0]));
});

test('falha não é cacheada (próxima leitura tenta de novo) e propaga a todos do voo', async () => {
  const c = mk(); const l = criarLeitorSetores(c); c.falha = true;
  const r = await Promise.allSettled([l.listar(), l.listar()]);
  assert.deepEqual(r.map((x) => x.status), ['rejected', 'rejected']);
  assert.equal(c.n, 1);
  c.falha = false;
  assert.deepEqual(await l.listar(), c.lista);
  assert.equal(c.n, 2);
});

test('forcar ignora o cache e o renova', async () => {
  const c = mk(); const l = criarLeitorSetores(c);
  await l.listar();
  c.lista = [{ id: 9, nome: 'Operacional' }];
  assert.deepEqual(await l.listar({ forcar: true }), c.lista);
  assert.deepEqual(await l.listar(), c.lista);
  assert.equal(c.n, 2);
});

test('leitorSetores(cliente): o mesmo leitor para o mesmo cliente (um cache, dois usos)', () => {
  const c = mk();
  assert.equal(leitorSetores(c), leitorSetores(c));
  assert.notEqual(leitorSetores(c), leitorSetores(mk()));
});
