const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const {
  criarClienteCmv, CmvErro, extrairLista, extrairId, montarNomeContato, variantesTelefoneBR, assinaturaConfere, montarUrlCanal,
} = require('../lib/cmv-client');

const ENV = { CMV_API_BASE_URL: 'https://cmv.exemplo', CMV_CHAT_TOKEN: 'TOKEN-FALSO' };
const resp = (status, corpo) => ({ status, json: async () => corpo, body: { cancel() {} } });

function espiaoLog() {
  const linhas = [];
  return { linhas, warn: (m) => linhas.push(String(m)), info: (m) => linhas.push(String(m)), error: (m) => linhas.push(String(m)) };
}

function cliente({ fetchImpl, httpsRequest, env = ENV, log = espiaoLog() } = {}) {
  return { log, c: criarClienteCmv({ env, fetchImpl: fetchImpl || (async () => resp(200, {})), httpsRequest, log }) };
}

// https.request falso: responde com status/corpo e guarda o que foi enviado.
function httpsFalso(status, corpo, { erro = false } = {}) {
  const chamadas = [];
  const fn = (url, opts, cb) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.destroy = () => {};
    req.end = (payload) => {
      chamadas.push({ url: String(url), opts, payload });
      if (erro) return setImmediate(() => req.emit('error', new Error('rede')));
      const res = new EventEmitter();
      res.statusCode = status;
      cb(res);
      res.emit('data', Buffer.from(JSON.stringify(corpo)));
      res.emit('end');
    };
    return req;
  };
  fn.chamadas = chamadas;
  return fn;
}

test('classificação de erros HTTP', async () => {
  for (const [status, codigo, tipo] of [
    [401, 'CREDENCIAL_RECUSADA', 'indisponivel'], [403, 'CREDENCIAL_RECUSADA', 'indisponivel'],
    [429, 'CMV_INDISPONIVEL', 'indisponivel'], [500, 'CMV_INDISPONIVEL', 'indisponivel'],
    [422, 'CMV_RECUSOU', 'negocio'],
  ]) {
    const { c } = cliente({ fetchImpl: async () => resp(status, {}) });
    await assert.rejects(c.listarSetores(), (e) => e instanceof CmvErro && e.codigo === codigo && e.tipo === tipo && e.status === status);
  }
});

test('timeout/rede viram CMV_INDISPONIVEL sem propagar a exceção original', async () => {
  const { c } = cliente({ fetchImpl: async () => { throw new Error('ECONNRESET segredo'); } });
  await assert.rejects(c.listarSetores(), (e) => e instanceof CmvErro && e.codigo === 'CMV_INDISPONIVEL' && !/segredo/.test(e.message));
});

test('http:// ou sem token → ativo()=false e zero chamadas', async () => {
  let n = 0;
  const f = async () => { n++; return resp(200, {}); };
  assert.equal(cliente({ fetchImpl: f, env: { CMV_API_BASE_URL: 'http://x', CMV_CHAT_TOKEN: 't' } }).c.ativo(), false);
  assert.equal(cliente({ fetchImpl: f, env: { CMV_API_BASE_URL: 'https://x' } }).c.ativo(), false);
  assert.equal(cliente({ fetchImpl: f }).c.ativo(), true);
  assert.equal(n, 0);
});

test('criarContato: contato que o CMV já conhece (alreadyExists) devolve o id existente e jaExistia, sem log', async () => {
  const log = espiaoLog();
  const corpo = { alreadyExists: true, existingContact: { id: 321, name: 'Fulano', number: '5541988887777', lid: 'x' } };
  const { c } = cliente({ log, fetchImpl: async () => resp(200, corpo) });
  assert.deepEqual(await c.criarContato({ nome: 'Fulano', numero: '5541988887777', cpf: null }), { id: 321, jaExistia: true });
  assert.deepEqual(log.linhas, []);
  // já existe mas sem id utilizável: id null (o worker vira CONTATO_SEM_ID, sem repetir o POST)
  const sem = cliente({ fetchImpl: async () => resp(200, { alreadyExists: true, existingContact: { id: '../x' } }) }).c;
  assert.deepEqual(await sem.criarContato({ nome: 'F', numero: '5541988887777', cpf: null }), { id: null, jaExistia: true });
});

test('criarContato sem id na resposta: loga só a ESTRUTURA (campos e ERR_), nunca valores', async () => {
  const log = espiaoLog();
  const corpo = { message: 'Fulano 5541988887777', contato: { nome: 'Fulano', numero: '5541988887777' }, error: 'ERR_DUPLICATED' };
  const { c } = cliente({ log, fetchImpl: async () => resp(200, corpo) });
  assert.deepEqual(await c.criarContato({ nome: 'Fulano', numero: '5541988887777', cpf: null }), { id: null, jaExistia: false });
  assert.deepEqual(log.linhas, ['[cmv] criarContato sem id: campos=message,contato,error contato.campos=nome,numero cmv=ERR_DUPLICATED']);
  for (const [r, esperado] of [[null, 'tipo=null'], [[1, 2], 'tipo=array tam=2'], ['ok', 'tipo=string'], [{}, 'campos=-']]) {
    const l = espiaoLog();
    await cliente({ log: l, fetchImpl: async () => resp(200, r) }).c.criarContato({ nome: 'A', numero: '5541988887777', cpf: null });
    assert.equal(l.linhas[0], `[cmv] criarContato sem id: ${esperado}`);
  }
});

test('criarContato sem CPF omite cpfcnpj; com CPF formata', async () => {
  const corpos = [];
  const { c } = cliente({ fetchImpl: async (u, o) => { corpos.push(JSON.parse(o.body)); return resp(200, { id: 9 }); } });
  assert.deepEqual(await c.criarContato({ nome: 'A', numero: '5541999999999', cpf: null }), { id: 9, jaExistia: false });
  await c.criarContato({ nome: 'A', numero: '5541999999999', cpf: '12345678900' });
  assert.equal('cpfcnpj' in corpos[0], false);
  assert.equal(corpos[1].cpfcnpj, '123.456.789-00');
});

test('atualizarContato envia id, name, number', async () => {
  let corpo;
  const { c } = cliente({ fetchImpl: async (u, o) => { corpo = JSON.parse(o.body); return resp(200, {}); } });
  await c.atualizarContato({ id: 7, nome: 'A', numero: '55', cpf: null });
  assert.deepEqual(corpo, { id: 7, name: 'A', number: '55' });
});

test('buscarContato: GET com corpo {number}; 404 → null; 200 → id', async () => {
  const ok = httpsFalso(200, { id: 33 });
  const r = cliente({ httpsRequest: ok });
  assert.equal(await r.c.buscarContato('+55 (41) 99999-9999'), 33);
  assert.equal(ok.chamadas[0].opts.method, 'GET');
  assert.deepEqual(JSON.parse(ok.chamadas[0].payload), { number: '5541999999999' });
  assert.equal(await cliente({ httpsRequest: httpsFalso(404, {}) }).c.buscarContato('5541999999999'), null);
  await assert.rejects(cliente({ httpsRequest: httpsFalso(500, {}) }).c.buscarContato('1'), (e) => e.codigo === 'CMV_INDISPONIVEL');
  await assert.rejects(cliente({ httpsRequest: httpsFalso(0, {}, { erro: true }) }).c.buscarContato('1'), (e) => e.codigo === 'CMV_INDISPONIVEL');
});

test('extrairLista tolera formatos e descarta itens inválidos', () => {
  const itens = [{ id: 1, name: 'A' }, { id: 0, name: 'B' }, { id: 2 }, null, { id: 3, nome: 'C' }];
  const esperado = [{ id: 1, nome: 'A' }, { id: 3, nome: 'C' }];
  assert.deepEqual(extrairLista(itens), esperado);
  for (const k of ['queues', 'data', 'rows']) assert.deepEqual(extrairLista({ [k]: itens }), esperado);
  assert.deepEqual(extrairLista('x'), []);
  assert.deepEqual(extrairLista(null), []);
});

test('extrairId', () => {
  assert.equal(extrairId({ id: 5 }), 5);
  assert.equal(extrairId({ id: 'abc-1' }), 'abc-1');
  assert.equal(extrairId({ contact: { id: 6 } }), 6);
  assert.equal(extrairId({ data: { id: 7 } }), 7);
  assert.equal(extrairId({}), null);
  assert.equal(extrairId({ id: 'a b' }), null);
  assert.equal(extrairId(null), null);
});

test('montarNomeContato', () => {
  assert.deepEqual(
    montarNomeContato('  Fulano   da  Silva ', '12345678900'),
    { nome: 'Fulano da Silva — CPF 123.456.789-00', cpfPendente: false, cpfFormatado: '123.456.789-00' },
  );
  assert.equal(montarNomeContato('Fulano', null).nome, 'Fulano — CPF pendente');
  assert.equal(montarNomeContato('Fulano', '123').cpfPendente, true);
});

test('variantesTelefoneBR', () => {
  assert.deepEqual(variantesTelefoneBR('5541999999999'), ['5541999999999', '554199999999']);
  assert.deepEqual(variantesTelefoneBR('554199999999'), ['554199999999', '5541999999999']);
  assert.deepEqual(variantesTelefoneBR('+55 (41) 99999-9999'), ['5541999999999', '554199999999']);
  assert.deepEqual(variantesTelefoneBR('41999999999'), []);
  assert.deepEqual(variantesTelefoneBR(null), []);
});

test('assinaturaConfere', () => {
  const corpo = Buffer.from('{"a":1}');
  const bom = 'sha256=' + crypto.createHmac('sha256', 'K').update(corpo).digest('hex');
  assert.equal(assinaturaConfere(corpo, bom, 'K'), true);
  assert.equal(assinaturaConfere(corpo, bom.slice(0, -1) + (bom.endsWith('0') ? '1' : '0'), 'K'), false);
  assert.equal(assinaturaConfere(corpo, undefined, 'K'), false);
  assert.equal(assinaturaConfere(corpo, bom + 'x', 'K'), false);
  assert.equal(assinaturaConfere(corpo, bom.slice(7), 'K'), false);
  assert.equal(assinaturaConfere(corpo, bom, ''), false);
  assert.equal(assinaturaConfere(Buffer.from('{"a":2}'), bom, 'K'), false);
});

test('log nunca leva token, CPF, telefone ou nome', async () => {
  const log = espiaoLog();
  const { c } = cliente({ log, fetchImpl: async () => resp(422, { message: 'Fulano 12345678900' }) });
  await assert.rejects(c.criarContato({ nome: 'Fulano Secreto', numero: '5541988887777', cpf: '12345678900' }));
  const tudo = log.linhas.join('\n');
  assert.match(tudo, /\[cmv\] operacao=criarContato codigo=CMV_RECUSOU status=422/);
  for (const proibido of ['TOKEN-FALSO', '12345678900', '5541988887777', 'Fulano', '123.456']) assert.equal(tudo.includes(proibido), false);
});

// ---- V2: conversa por setor (abrirConversaCanal / lerConfigCanal / fixarSetorTicket) ----
const ENTRADA = '29c4c825-82e1-4eb1-a427-03040e094922';
const H32 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const ENV2 = { ...ENV, CMV_CHAT_ENTRADA: ENTRADA };

test('limitador da entrada: loga restante e reset crus (200 e 429), só números; sem cabeçalho, nada', async () => {
  const comH = (status, corpo, h) => async () => ({ ...resp(status, corpo), headers: new Headers(h) });
  const log = espiaoLog();
  await cliente({ env: ENV2, log, fetchImpl: comH(200, { success: true, c: 8, h: H32 }, { 'ratelimit-limit': '5', 'ratelimit-remaining': '4', 'ratelimit-reset': '900' }) })
    .c.abrirConversaCanal({ nome: 'Ana' });
  await assert.rejects(cliente({ env: ENV2, log, fetchImpl: comH(429, {}, { 'ratelimit-limit': '5', 'ratelimit-remaining': '0', 'ratelimit-reset': '<x>' }) })
    .c.abrirConversaCanal({ nome: 'Ana' }), (e) => e.status === 429 && e.retryAfter === 30);
  const lim = log.linhas.filter((l) => l.includes('[cmv] limite'));
  assert.deepEqual(lim, [
    '[cmv] limite operacao=abrirConversaCanal status=200 restante=4 reset=900',
    '[cmv] limite operacao=abrirConversaCanal status=429 restante=0 reset=-',
  ]);
  for (const proibido of ['Ana', '41999990001', H32, ENTRADA, '<x>']) assert.equal(log.linhas.join('\n').includes(proibido), false);

  const semH = espiaoLog();
  await cliente({ env: ENV2, log: semH, fetchImpl: async () => resp(200, { success: true, c: 8, h: H32 }) }).c.abrirConversaCanal({ nome: 'Ana' });
  assert.equal(semH.linhas.some((l) => l.includes('[cmv] limite')), false);
});

test('abrirConversaCanal: POST público na rota da página, SEMPRE sem telefone (R1), SEM Authorization', async () => {
  const vistas = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { vistas.push({ u, o }); return resp(200, { success: true, c: 8, h: H32 }); } });
  const r = await c.abrirConversaCanal({ nome: 'Ana — CPF 123.456.789-09' });
  assert.deepEqual(r, { c: '8', h: H32 });
  assert.equal(vistas[0].u, `https://cmv.exemplo/external-chat-entrada/${ENTRADA}/conversa`);
  assert.equal(vistas[0].o.method, 'POST');
  assert.equal(vistas[0].o.headers.Authorization, undefined);
  assert.deepEqual(JSON.parse(vistas[0].o.body), {
    ddi: '55', telefone: '', semTelefone: true, nome: 'Ana — CPF 123.456.789-09', aceite: true, website: '',
  });
  // telefone passado por engano é ignorado: o nome do contato no CMV tem de ser o nosso
  await c.abrirConversaCanal({ nome: 'X' });
  assert.deepEqual([JSON.parse(vistas[1].o.body).telefone, JSON.parse(vistas[1].o.body).semTelefone], ['', true]);
});

test('recusa do CMV: lê só o código ERR_ do corpo (loga cmv=), nunca texto livre; 429/5xx não leem corpo', async () => {
  const log = espiaoLog();
  await assert.rejects(cliente({ log, fetchImpl: async () => resp(400, { error: 'ERR_EXTERNAL_CHAT_ENTRY_INVALID' }) }).c.listarSetores(),
    (e) => e.codigo === 'CMV_RECUSOU' && e.cmv === 'ERR_EXTERNAL_CHAT_ENTRY_INVALID');
  await assert.rejects(cliente({ log, fetchImpl: async () => resp(400, { error: 'Telefone 41999990001 de Ana' }) }).c.listarSetores(),
    (e) => e.codigo === 'CMV_RECUSOU' && e.cmv === undefined);
  await assert.rejects(cliente({ log, fetchImpl: async () => resp(400, { error: 'ERR_41999990001' }) }).c.listarSetores(),
    (e) => e.cmv === undefined);
  let lidos = 0;
  const conta = (status) => async () => ({ status, json: async () => { lidos += 1; return { error: 'ERR_X' }; }, body: { cancel() {} } });
  await assert.rejects(cliente({ log, fetchImpl: conta(429) }).c.listarSetores());
  await assert.rejects(cliente({ log, fetchImpl: conta(503) }).c.listarSetores());
  assert.equal(lidos, 0);
  assert.ok(log.linhas.includes('[cmv] operacao=listarSetores codigo=CMV_RECUSOU status=400 cmv=ERR_EXTERNAL_CHAT_ENTRY_INVALID'));
  assert.equal(log.linhas.join('\n').includes('Ana'), false);
});

test('abrirConversaCanal: conexão que não aceita sem telefone → CMV_RECUSOU com o código do CMV no log, 1 chamada só', async () => {
  let n = 0;
  const { c, log } = cliente({ env: ENV2, fetchImpl: async () => { n += 1; return resp(400, { error: 'ERR_EXTERNAL_CHAT_ENTRY_PHONE_REQUIRED' }); } });
  await assert.rejects(c.abrirConversaCanal({ nome: 'Ana' }), (e) => e instanceof CmvErro && e.codigo === 'CMV_RECUSOU' && e.tipo === 'negocio');
  assert.equal(n, 1);
  assert.ok(log.linhas.some((x) => x.includes('cmv=ERR_EXTERNAL_CHAT_ENTRY_PHONE_REQUIRED')));
});

test('abrirConversaCanal: sem CMV_CHAT_ENTRADA (ou não-UUID) → erro claro e zero chamadas', async () => {
  for (const env of [ENV, { ...ENV, CMV_CHAT_ENTRADA: '../x' }]) {
    let n = 0;
    const { c, log } = cliente({ env, fetchImpl: async () => { n += 1; return resp(200, {}); } });
    await assert.rejects(c.abrirConversaCanal({ nome: 'X' }), (e) => e instanceof CmvErro && e.codigo === 'CMV_ENTRADA_AUSENTE');
    assert.equal(n, 0);
    assert.ok(log.linhas.some((l) => l.includes('CMV_ENTRADA_AUSENTE')));
  }
});

test('abrirConversaCanal: 429 (limitador da página) → CMV_INDISPONIVEL; resposta sem c/h → CANAL_SEM_CONVERSA', async () => {
  const a = cliente({ env: ENV2, fetchImpl: async () => resp(429, {}) });
  await assert.rejects(a.c.abrirConversaCanal({ nome: 'X' }), (e) => e.codigo === 'CMV_INDISPONIVEL' && e.tipo === 'indisponivel');
  for (const corpo of [{ success: false }, { success: true, c: 8 }, { success: true, c: 8, h: '../../x' }, null]) {
    const b = cliente({ env: ENV2, fetchImpl: async () => resp(200, corpo) });
    await assert.rejects(b.c.abrirConversaCanal({ nome: 'X' }), (e) => e.codigo === 'CANAL_SEM_CONVERSA');
  }
});

test('429: retryAfter vem de retry-after (ou ratelimit-reset), teto 60 s, padrão 30 s', async () => {
  const com = (h) => cliente({ env: ENV2, fetchImpl: async () => ({ ...resp(429, {}), headers: new Headers(h) }) }).c;
  for (const [h, esperado] of [[{ 'retry-after': '12' }, 12], [{ 'ratelimit-reset': '7' }, 7], [{ 'retry-after': '9999' }, 60], [{}, 30], [{ 'retry-after': 'x' }, 30]]) {
    await assert.rejects(com(h).abrirConversaCanal({ nome: 'X' }), (e) => e.status === 429 && e.retryAfter === esperado, JSON.stringify(h));
  }
});

test('lerConfigCanal: GET público em /external-chat-canal/<c>/<h>/config; devolve ticketId/status/closed', async () => {
  const vistas = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { vistas.push({ u, o }); return resp(200, { ticketId: 175887, status: 'open', closed: false, contactName: 'x' }); } });
  assert.deepEqual(await c.lerConfigCanal('8', H32), { ticketId: 175887, status: 'open', closed: false });
  assert.equal(vistas[0].u, `https://cmv.exemplo/external-chat-canal/8/${H32}/config`);
  assert.equal(vistas[0].o.method, 'GET');
  assert.equal(vistas[0].o.headers.Authorization, undefined);
});

test('lerConfigCanal: 404 → null; ticketId inválido → null; c/h fora do formato recusados SEM chamar (path injection)', async () => {
  let n = 0;
  const { c } = cliente({ env: ENV2, fetchImpl: async () => { n += 1; return resp(404, {}); } });
  assert.equal(await c.lerConfigCanal('8', H32), null);
  const b = cliente({ env: ENV2, fetchImpl: async () => resp(200, { ticketId: 'abc' }) });
  assert.equal((await b.c.lerConfigCanal('8', H32)).ticketId, null);
  n = 0;
  for (const [cc, hh] of [['8/../x', H32], ['8', 'curto'], ['8', `${H32}/..`]]) {
    await assert.rejects(c.lerConfigCanal(cc, hh), (e) => e instanceof CmvErro && e.codigo === 'CANAL_INVALIDO');
  }
  assert.equal(n, 0);
  const e500 = cliente({ env: ENV2, fetchImpl: async () => resp(500, {}) });
  await assert.rejects(e500.c.lerConfigCanal('8', H32), (e) => e.codigo === 'CMV_INDISPONIVEL');
});

test('lerConfigCanal: 2xx com corpo ilegível ou não-objeto NÃO vira "canal não existe" (null): sobe CMV_INDISPONIVEL', async () => {
  const html = cliente({ env: ENV2, fetchImpl: async () => ({ ...resp(200, {}), json: async () => { throw new SyntaxError('html'); } }) });
  await assert.rejects(html.c.lerConfigCanal('8', H32), (e) => e instanceof CmvErro && e.codigo === 'CMV_INDISPONIVEL');
  const lista = cliente({ env: ENV2, fetchImpl: async () => resp(200, [1]) });
  await assert.rejects(lista.c.lerConfigCanal('8', H32), (e) => e instanceof CmvErro && e.codigo === 'CMV_INDISPONIVEL');
});

test('fixarSetorTicket: POST /api/tickets/updateAPI com Bearer e só ticketId+queueId', async () => {
  const vistas = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { vistas.push({ u, o }); return resp(200, {}); } });
  await c.fixarSetorTicket(175887, 6);
  assert.equal(vistas[0].u, 'https://cmv.exemplo/api/tickets/updateAPI');
  assert.equal(vistas[0].o.headers.Authorization, 'Bearer TOKEN-FALSO');
  assert.deepEqual(JSON.parse(vistas[0].o.body), { ticketId: '175887', queueId: '6' });
  const r = cliente({ env: ENV2, fetchImpl: async () => resp(401, {}) });
  await assert.rejects(r.c.fixarSetorTicket(1, 2), (e) => e.codigo === 'CREDENCIAL_RECUSADA');
});

test('encerrarTicket (R2): POST /api/messages/finish com Bearer e só ticketId (string); recusa vira CmvErro', async () => {
  const vistas = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { vistas.push({ u, o }); return resp(200, {}); } });
  await c.encerrarTicket(175887);
  assert.equal(vistas[0].u, 'https://cmv.exemplo/api/messages/finish');
  assert.equal(vistas[0].o.method, 'POST');
  assert.equal(vistas[0].o.headers.Authorization, 'Bearer TOKEN-FALSO');
  assert.deepEqual(JSON.parse(vistas[0].o.body), { ticketId: '175887' });
  await assert.rejects(cliente({ env: ENV2, fetchImpl: async () => resp(400, {}) }).c.encerrarTicket(1), (e) => e.codigo === 'CMV_RECUSOU');
});

test('urlCanal: página do Chat Externo com c, h e api (https) — o que o app valida', () => {
  const { c } = cliente({ env: ENV2 });
  const u = new URL(c.urlCanal('8', H32));
  assert.equal(`${u.origin}${u.pathname}`, 'https://app.chatmasterveloz.com/chat/index.html');
  assert.deepEqual([u.searchParams.get('c'), u.searchParams.get('h'), u.searchParams.get('api')], ['8', H32, 'https://cmv.exemplo']);
  assert.equal(montarUrlCanal('1', H32, 'https://x.invalid/'), `https://app.chatmasterveloz.com/chat/index.html?c=1&h=${H32}&api=https%3A%2F%2Fx.invalid`);
});

test('V2: nenhuma operação nova loga hash, token, nome ou telefone', async () => {
  const { c, log } = cliente({ env: ENV2, fetchImpl: async () => resp(500, {}) });
  await c.abrirConversaCanal({ telefone: '5541999990001', nome: 'Ana Sigilo' }).catch(() => {});
  await c.lerConfigCanal('8', H32).catch(() => {});
  await c.fixarSetorTicket(1, 2).catch(() => {});
  const todo = log.linhas.join('\n');
  assert.ok(log.linhas.length === 3);
  for (const p of [H32, 'TOKEN-FALSO', 'Ana Sigilo', '41999990001', ENTRADA]) assert.ok(!todo.includes(p), p);
});

// ---- 0144: lerTicket (trava 17/12) e nota de transferência ----
test('fixarSetorTicket com nota: vai em notaDeTransferencia (aparada, até 1000); nota vazia não vai', async () => {
  const corpos = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { corpos.push(JSON.parse(o.body)); return resp(200, {}); } });
  await c.fixarSetorTicket(175887, 9, '  Motorista escolheu este assunto no app.  ');
  await c.fixarSetorTicket(175887, 9, 'x'.repeat(1500));
  await c.fixarSetorTicket(175887, 9, '   ');
  assert.deepEqual(corpos[0], { ticketId: '175887', queueId: '9', notaDeTransferencia: 'Motorista escolheu este assunto no app.' });
  assert.equal(corpos[1].notaDeTransferencia.length, 1000);
  assert.deepEqual(corpos[2], { ticketId: '175887', queueId: '9' });
});

test('fixarSetorTicket aguardando (hub, 20/12): mesma chamada leva status pending e userId null; sem a opção, não vão', async () => {
  const corpos = [];
  const { c } = cliente({ env: ENV2, fetchImpl: async (u, o) => { corpos.push(JSON.parse(o.body)); return resp(200, {}); } });
  await c.fixarSetorTicket(175887, 9, 'Nota fixa.', { aguardando: true });
  await c.fixarSetorTicket(175887, 9, undefined, { aguardando: false });
  assert.equal(corpos.length, 2, 'uma chamada só por fixação');
  assert.deepEqual(corpos[0], { ticketId: '175887', queueId: '9', notaDeTransferencia: 'Nota fixa.', status: 'pending', userId: null });
  assert.deepEqual(corpos[1], { ticketId: '175887', queueId: '9' });
});

test('lerTicket: GET /api/tickets/{id} AUTENTICADO → só {status,userId,queueId}; 404 → null; nada do corpo vai a log', async () => {
  const vistas = [];
  const log = espiaoLog();
  const corpo = { id: 175887, status: 'pending', userId: null, queueId: '9', protocol: '1674495', contact: { name: 'Ana Teste', number: '5541999990001', cpfcnpj: '123.456.789-09' } };
  const { c } = cliente({ env: ENV2, log, fetchImpl: async (u, o) => { vistas.push({ u, o }); return resp(200, corpo); } });
  assert.deepEqual(await c.lerTicket(175887), { status: 'pending', userId: null, queueId: 9 });
  assert.equal(vistas[0].u, 'https://cmv.exemplo/api/tickets/175887');
  assert.deepEqual([vistas[0].o.method, vistas[0].o.headers.Authorization, vistas[0].o.body], ['GET', 'Bearer TOKEN-FALSO', undefined]);
  assert.deepEqual(await cliente({ env: ENV2, fetchImpl: async () => resp(200, { status: 'open', userId: 4, queueId: 6 }) }).c.lerTicket('175887'), { status: 'open', userId: 4, queueId: 6 });
  assert.equal(await cliente({ env: ENV2, fetchImpl: async () => resp(404, {}) }).c.lerTicket(1), null);
  assert.equal(log.linhas.length, 0);
});

test('lerTicket fail-closed: status desconhecido/corpo ilegível → CMV_INDISPONIVEL (log só com a ESTRUTURA); id inválido nem chama', async () => {
  const log = espiaoLog();
  await assert.rejects(cliente({ env: ENV2, log, fetchImpl: async () => resp(200, { estado: 'x', contact: { name: 'Ana Teste' } }) }).c.lerTicket(1),
    (e) => e.codigo === 'CMV_INDISPONIVEL');
  assert.ok(!log.linhas.join('\n').includes('Ana'), log.linhas.join('\n'));
  assert.ok(log.linhas.some((l) => l.startsWith('[cmv] lerTicket formato inesperado: campos=estado,contact')));
  await assert.rejects(cliente({ env: ENV2, fetchImpl: async () => resp(503, {}) }).c.lerTicket(1), (e) => e.codigo === 'CMV_INDISPONIVEL');
  let n = 0;
  for (const ruim of [0, -1, 'x', '1/../2', 1.5]) {
    await assert.rejects(cliente({ env: ENV2, fetchImpl: async () => { n += 1; return resp(200, {}); } }).c.lerTicket(ruim), (e) => e.codigo === 'TICKET_INVALIDO');
  }
  assert.equal(n, 0);
});
