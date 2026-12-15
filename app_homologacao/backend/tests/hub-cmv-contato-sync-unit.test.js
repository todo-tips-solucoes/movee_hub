const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sincronizarConta, executarCiclo, avaliarAlertas } = require('../lib/cmv-contato-sync');
const { CmvErro } = require('../lib/cmv-client');

const CPF = '12345678909';
const TEL = '5541999990001';
const linha = (o = {}) => ({ conta_motorista_id: 1, nome: 'Ana Lima', telefone: TEL, cpf: CPF, contato_ref: null, ...o });

function clienteFalso({ achado = null, criado = 77, jaExistia = false, erroEm = {}, ativo = true } = {}) {
  const c = { chamadas: [], ativo: () => ativo };
  const reg = (op, v) => (a) => {
    c.chamadas.push([op, a]);
    if (erroEm[op]) throw erroEm[op];
    return v;
  };
  c.buscarContato = async (n) => reg('buscar', achado)(n);
  c.criarContato = async (a) => reg('criar', { id: criado, jaExistia })(a);
  c.atualizarContato = async (a) => reg('atualizar', undefined)(a);
  c.n = (op) => c.chamadas.filter(([o]) => o === op).length;
  return c;
}

// rpc falso: lotes = respostas sucessivas de reivindicar; saude = retorno de hub_cmv_saude
function rpcFalso({ lotes = [[]], saude = null } = {}) {
  const f = { chamadas: [] };
  f.rpc = async (nome, args) => {
    f.chamadas.push([nome, args]);
    if (nome === 'hub_cmv_contato_reivindicar') return lotes.shift() || [];
    if (nome === 'hub_cmv_saude') return saude;
    return null;
  };
  f.n = (nome) => f.chamadas.filter(([x]) => x === nome).length;
  f.args = (nome) => f.chamadas.filter(([x]) => x === nome).map(([, a]) => a);
  return f;
}
const espiaoLog = () => { const l = []; return { l, info: (m) => l.push(String(m)), error: (m) => l.push(String(m)), warn: (m) => l.push(String(m)) }; };
const semPausa = () => { const p = []; return { p, dormir: async (ms) => { p.push(ms); } }; };
const SAUDE0 = { comErro: 0, alertaErroQtd: 0, alertaErroEm: null, webhookUltimoEm: null, alertaWebhookEm: null };

test('contato achado pela busca -> atualiza, sem criar', async () => {
  const cliente = clienteFalso({ achado: 55 });
  const r = await sincronizarConta(linha(), { cliente });
  assert.deepEqual(r, { situacao: 'sincronizado', contatoRef: '55', cpfPendente: false });
  assert.equal(cliente.n('criar'), 0);
  assert.equal(cliente.n('atualizar'), 1);
  assert.equal(cliente.chamadas.find(([o]) => o === 'atualizar')[1].nome, 'Ana Lima — CPF 123.456.789-09');
});

test('contato nao achado -> cria e devolve o id', async () => {
  const cliente = clienteFalso();
  const r = await sincronizarConta(linha(), { cliente });
  assert.equal(r.contatoRef, '77');
  assert.equal(cliente.n('criar'), 1);
  assert.equal(cliente.n('atualizar'), 0);
});

test('criar responde "ja existe" -> atualiza o existente com Nome — CPF (1 criar, 1 atualizar)', async () => {
  const cliente = clienteFalso({ criado: 88, jaExistia: true });
  const r = await sincronizarConta(linha(), { cliente });
  assert.deepEqual(r, { situacao: 'sincronizado', contatoRef: '88', cpfPendente: false });
  assert.equal(cliente.n('criar'), 1);
  const at = cliente.chamadas.filter(([o]) => o === 'atualizar');
  assert.equal(at.length, 1);
  assert.deepEqual([at[0][1].id, at[0][1].nome], [88, 'Ana Lima — CPF 123.456.789-09']);
});

test('contato_ref conhecido -> nem busca, so atualiza', async () => {
  const cliente = clienteFalso();
  await sincronizarConta(linha({ contato_ref: '9' }), { cliente });
  assert.equal(cliente.n('buscar'), 0);
  assert.equal(cliente.n('atualizar'), 1);
});

test('sem CPF -> "CPF pendente" e cpfPendente true', async () => {
  const cliente = clienteFalso();
  const r = await sincronizarConta(linha({ cpf: null }), { cliente });
  assert.equal(r.cpfPendente, true);
  assert.match(cliente.chamadas.find(([o]) => o === 'criar')[1].nome, /CPF pendente$/);
});

test('criar sem id na resposta -> CONTATO_SEM_ID, 1 so criar', async () => {
  const cliente = clienteFalso({ criado: null });
  const r = await sincronizarConta(linha(), { cliente });
  assert.deepEqual(r, { situacao: 'falha', erroCodigo: 'CONTATO_SEM_ID' });
  assert.equal(cliente.n('criar'), 1);
});

test('CmvErro vira falha com o codigo; erro qualquer vira CMV_INDISPONIVEL', async () => {
  const a = await sincronizarConta(linha(), { cliente: clienteFalso({ erroEm: { buscar: new CmvErro('negocio', 'CMV_RECUSOU', 422) } }) });
  assert.deepEqual(a, { situacao: 'falha', erroCodigo: 'CMV_RECUSOU' });
  const b = await sincronizarConta(linha(), { cliente: clienteFalso({ erroEm: { buscar: new Error('boom') } }) });
  assert.equal(b.erroCodigo, 'CMV_INDISPONIVEL');
});

test('2 ciclos da mesma conta -> 1 so criar (contato_ref volta pelo reivindicar)', async () => {
  const cliente = clienteFalso();
  const p = semPausa();
  const f1 = rpcFalso({ lotes: [[linha()]], saude: SAUDE0 });
  await executarCiclo({ rpc: f1.rpc, cliente, dormir: p.dormir, log: espiaoLog() });
  const ref = f1.args('hub_cmv_contato_registrar')[0].p_contato_ref;
  assert.equal(ref, '77');
  const f2 = rpcFalso({ lotes: [[linha({ contato_ref: ref })]], saude: SAUDE0 });
  await executarCiclo({ rpc: f2.rpc, cliente, dormir: p.dormir, log: espiaoLog() });
  assert.equal(cliente.n('criar'), 1);
});

test('50 linhas -> 2o lote no mesmo ciclo; pausa de 1000 ms entre contas', async () => {
  const lote = Array.from({ length: 50 }, (_, i) => linha({ conta_motorista_id: i + 1, contato_ref: 'x' }));
  const f = rpcFalso({ lotes: [lote, [linha({ conta_motorista_id: 99, contato_ref: 'x' })]], saude: SAUDE0 });
  const p = semPausa();
  const r = await executarCiclo({ rpc: f.rpc, cliente: clienteFalso(), dormir: p.dormir, log: espiaoLog() });
  assert.equal(f.n('hub_cmv_contato_reivindicar'), 3); // o 3o devolve vazio e encerra (A2: lote parcial não encerra o ciclo)
  assert.equal(r.processadas, 51);
  assert.equal(p.p.length, 50);
  assert.ok(p.p.every((ms) => ms === 1000));
});

test('erro numa conta nao para as outras', async () => {
  const f = rpcFalso({ lotes: [[linha({ conta_motorista_id: 1 }), linha({ conta_motorista_id: 2 })]], saude: SAUDE0 });
  const cliente = clienteFalso();
  let n = 0;
  cliente.buscarContato = async () => { n += 1; if (n === 1) throw new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 500); return null; };
  const r = await executarCiclo({ rpc: f.rpc, cliente, dormir: semPausa().dormir, log: espiaoLog() });
  assert.deepEqual([r.processadas, r.falhas], [1, 1]);
  const reg = f.args('hub_cmv_contato_registrar');
  assert.deepEqual(reg.map((a) => a.p_situacao), ['falha', 'sincronizado']);
  assert.equal(reg[0].p_erro_codigo, 'CMV_INDISPONIVEL');
});

test('excecao no registrar de uma conta nao derruba o lote', async () => {
  const f = rpcFalso({ lotes: [[linha({ conta_motorista_id: 1 }), linha({ conta_motorista_id: 2 })]], saude: SAUDE0 });
  const base = f.rpc;
  let k = 0;
  f.rpc = async (nome, a) => { if (nome === 'hub_cmv_contato_registrar' && (k += 1) === 1) throw new Error('rede'); return base(nome, a); };
  const r = await executarCiclo({ rpc: f.rpc, cliente: clienteFalso(), dormir: semPausa().dormir, log: espiaoLog() });
  assert.deepEqual([r.processadas, r.falhas], [1, 1]);
});

test('cliente desligado -> 0 chamadas ao banco e log unico', async () => {
  const f = rpcFalso();
  const log = espiaoLog();
  const estado = {};
  const cliente = clienteFalso({ ativo: false });
  await executarCiclo({ rpc: f.rpc, cliente, log, estado });
  await executarCiclo({ rpc: f.rpc, cliente, log, estado });
  assert.equal(f.chamadas.length, 0);
  assert.deepEqual(log.l, ['[cmv-sync] cliente desligado; fila aguardando']);
});

test('avaliarAlertas: erro dispara so acima do carimbado e respeita a janela de 6 h', () => {
  const agora = Date.parse('2026-12-07T18:00:00Z');
  const h = (n) => new Date(agora - n * 3600e3).toISOString();
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, comErro: 3 }, { agora }), ['erro']);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, comErro: 3, alertaErroQtd: 3, alertaErroEm: h(1) }, { agora }), []);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, comErro: 4, alertaErroQtd: 3, alertaErroEm: h(1) }, { agora }), []); // cresceu, mas dentro de 6 h
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, comErro: 4, alertaErroQtd: 3, alertaErroEm: h(7) }, { agora }), ['erro']);
  // sem aumento, mesmo > 6 h depois: nao repete
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, comErro: 3, alertaErroQtd: 3, alertaErroEm: h(7) }, { agora }), []);
});

test('avaliarAlertas: webhook nulo nunca dispara; velho dispara; janela de 6 h', () => {
  const agora = Date.parse('2026-12-07T18:00:00Z');
  const h = (n) => new Date(agora - n * 3600e3).toISOString();
  assert.deepEqual(avaliarAlertas(SAUDE0, { agora }), []);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, webhookUltimoEm: h(23) }, { agora }), []);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, webhookUltimoEm: h(25) }, { agora }), ['webhook']);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, webhookUltimoEm: h(25), alertaWebhookEm: h(2) }, { agora }), []);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, webhookUltimoEm: h(25), alertaWebhookEm: h(7) }, { agora }), ['webhook']);
  assert.deepEqual(avaliarAlertas({ ...SAUDE0, webhookUltimoEm: h(5) }, { agora, horasWebhook: 4 }), ['webhook']);
});

test('alerta com destinatario: e-mail sem PII e carimbo no banco; falha de e-mail nao derruba', async () => {
  const f = rpcFalso({ saude: { ...SAUDE0, comErro: 2 } });
  const enviados = [];
  const enviar = async (m) => { enviados.push(m); throw new Error('provedor fora'); };
  await executarCiclo({ rpc: f.rpc, cliente: clienteFalso(), enviar, env: { CMV_ALERTA_EMAIL: 'ops@exemplo.invalid' }, log: espiaoLog() }).catch(() => assert.fail('derrubou'));
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].assunto, '[Chat do app] Contas com erro no contato do CMV');
  assert.equal(enviados[0].texto, '2 contas estão com erro ao criar o contato no CMV. Veja em Chat do app no hub.');
  assert.deepEqual(f.args('hub_cmv_alerta_registrar').map((a) => [a.p_motivo, a.p_com_erro]), [['erro', 2]]);
});

test('alerta sem destinatario: registra o carimbo e nao chama enviarEmail', async () => {
  const f = rpcFalso({ saude: { ...SAUDE0, comErro: 2 } });
  let chamou = 0;
  await executarCiclo({ rpc: f.rpc, cliente: clienteFalso(), enviar: async () => { chamou += 1; }, env: {}, log: espiaoLog() });
  assert.equal(chamou, 0);
  assert.equal(f.n('hub_cmv_alerta_registrar'), 1);
});

test('alerta de webhook leva a data dd/mm hh:mm no texto', async () => {
  const f = rpcFalso({ saude: { ...SAUDE0, webhookUltimoEm: '2020-01-02T15:30:00Z' } });
  const enviados = [];
  await executarCiclo({ rpc: f.rpc, cliente: clienteFalso(), enviar: async (m) => { enviados.push(m); }, env: { CMV_ALERTA_EMAIL: 'a@b.invalid' }, log: espiaoLog() });
  assert.match(enviados[0].texto, /^Nenhum aviso do webhook do CMV desde 02\/01 12:30\. Confira o webhook da conexão App Motorista\.$/);
});

test('log nunca contem CPF, telefone ou nome semeados', async () => {
  const log = espiaoLog();
  const f = rpcFalso({ lotes: [[linha()]], saude: SAUDE0 });
  const cliente = clienteFalso({ erroEm: { buscar: new CmvErro('indisponivel', 'CMV_INDISPONIVEL', 500) } });
  await executarCiclo({ rpc: f.rpc, cliente, dormir: semPausa().dormir, log });
  const tudo = log.l.join('\n');
  for (const sensivel of [CPF, TEL, 'Ana Lima', '123.456.789-09']) assert.ok(!tudo.includes(sensivel), sensivel);
  assert.deepEqual(log.l, ['[cmv-sync] ciclo processadas=0 falhas=1']);
});
