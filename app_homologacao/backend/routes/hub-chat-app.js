/**
 * hub-chat-app — routes/hub-chat-app.js (chat-motorista, FASE 5.2)
 *
 * Tela "Chat do app" do hub: setores do CMV que aparecem no app + saudação + saúde da fila de contatos.
 * Contrato: docs/specs/chat-motorista/contracts/hub-chat-app.md. Montado em `/api/v1/hub/chat-app`.
 *
 * Ordem do PUT: CMV primeiro; só com 2xx grava no banco e audita. A resposta de erro nunca leva a
 * mensagem do CMV (CmvErro já não a guarda).
 *
 * "Chamar motorista" (docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md, F2/R3): GET /setores-chamar e POST /chamar,
 * permissão chat_app.chamar_motorista. Abre (ou reaproveita e troca o setor de) a conversa ÚNICA da conta pela MESMA
 * rotina do app (lib/chat-conversa-abrir), deixa o ticket em Aguardando no setor (20/12; o app segue encerrando a entrada)
 * e devolve só o ticketId e se ele já está com alguém do setor; ticket com outra equipe → 409. Resposta, log e auditoria NUNCA levam
 * h, URL do canal, nome, telefone ou CPF.
 */

'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { decodificarAccessToken, lerAccessTokenDoRequest } = require('../lib/hub-access-token');
const { hubPostgrestRequest } = require('../lib/hub-postgrest');
const { registrarAuditoria } = require('../lib/hub-auditoria');
const { criarRota } = require('../lib/hub-rota');
const { clienteCmv, CmvErro } = require('../lib/cmv-client');
const { leitorSetores } = require('../lib/cmv-setores');
const { abrirConversa, criarTetoEntradas, tokenDoErro, ErroAbertura } = require('../lib/chat-conversa-abrir');

const PERMISSAO = 'chat_app.configurar';
const PERMISSAO_CHAMAR = 'chat_app.chamar_motorista';
const CAMPOS_SAUDE = [
  'pendentes', 'comErro', 'semTelefone', 'cpfPendente', 'sincronizados',
  'pedidoMaisAntigoEm', 'webhookUltimoEm', 'pushSemVinculo', 'pushAmbiguo',
];

const rpcPadrao = (nome, args, claims) => hubPostgrestRequest(`rpc/${nome}`, 'POST', args, claims);

// Escrita: por USUÁRIO (vários operadores atrás do mesmo NAT).
const limitePorUsuario = (max) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const payload = decodificarAccessToken(lerAccessTokenDoRequest(req));
    return payload && payload.sub ? String(payload.sub) : req.ip;
  },
  handler: (_req, res) => { res.status(429).json({ erro: 'LIMITE_EXCEDIDO' }); },
});
const limitePadrao = limitePorUsuario(30);
const limiteChamarPadrao = limitePorUsuario(20);
// Teto do HUB: 2 entradas novas/min no CMV, sobrando ≥3 das 5/min/IP para os motoristas (o backend sai de um IP só).
// ponytail: memória do processo, 1 réplica (ver criarTetoEntradas).
const tetoHubPadrao = criarTetoEntradas(2, 60 * 1000);
const dormirPadrao = (ms) => new Promise((r) => { setTimeout(r, ms); });

const ERROS_RPC_CHAMAR = { PERMISSAO_NEGADA: 403, CHAT_INDISPONIVEL: 422, SETOR_NAO_PERMITIDO: 422 };
/** Erro do "Chamar motorista" → [status, código, retryAfter?]. O 429 do CMV é testado ANTES do tipo (vem 'indisponivel'). */
function classificarErroChamar(e) {
  if (e instanceof ErroAbertura) return e.codigo === 'HUB_SEM_VAGA' ? [429, e.codigo, e.retryAfter] : [409, e.codigo, e.retryAfter];
  if (e instanceof CmvErro && e.status === 429) return [429, 'CMV_OCUPADO', e.retryAfter || 30];
  if (e instanceof CmvErro) return e.tipo === 'negocio' ? [502, 'CMV_RECUSOU'] : [503, 'CMV_INDISPONIVEL'];
  const t = tokenDoErro(e);
  if (t === 'RESERVA_PERDIDA') return [409, 'CONVERSA_EM_ABERTURA', 5];
  if (t && ERROS_RPC_CHAMAR[t]) return [ERROS_RPC_CHAMAR[t], t];
  return null; // infra: o handler da rota responde 500 sem detalhe
}

function validarCorpo(corpo) {
  const { setorIds } = corpo || {};
  if (!Array.isArray(setorIds) || setorIds.length > 50) return null;
  if (!setorIds.every((n) => Number.isInteger(n) && n > 0) || new Set(setorIds).size !== setorIds.length) return null;
  return { setorIds };
}

function criarRouterChatApp({
  cliente = clienteCmv(), setores: leitor = leitorSetores(cliente), rpc = rpcPadrao, auditar = registrarAuditoria, limiteEscrita = limitePadrao, mesmoGrupoQue = null,
  limiteChamar = limiteChamarPadrao, podeEntrar = tetoHubPadrao, dormir = dormirPadrao, log = console,
} = {}) {
  const router = express.Router();
  const { rota } = criarRota({ modulo: 'chat_app', limiteEscrita, exigirGrupoMovee: true, mesmoGrupoQue });

  async function montarResposta(ctx) {
    const [cfg, saude] = await Promise.all([
      rpc('hub_chat_app_config', {}, ctx.claims),
      rpc('hub_cmv_saude', {}, ctx.claims),
    ]);
    const gravados = Array.isArray(cfg?.setorIds) ? cfg.setorIds : [];
    let cmvDisponivel = true;
    let lista = [];
    try {
      lista = await leitor.listar();
    } catch (e) {
      if (!(e instanceof CmvErro)) throw e;
      cmvDisponivel = false;
    }
    const noApp = new Set(gravados);
    const setores = lista.map((s) => ({ id: s.id, nome: s.nome, noApp: noApp.has(s.id) }));
    const conhecidos = new Set(lista.map((s) => s.id));
    for (const id of gravados) if (!conhecidos.has(id)) setores.push({ id, nome: null, noApp: true });
    return {
      cmvDisponivel,
      setores,
      gravadoEm: cfg?.gravadoEm ?? null,
      saude: Object.fromEntries(CAMPOS_SAUDE.map((k) => [k, saude?.[k] ?? null])),
    };
  }

  const desligado = (res) => res.status(503).json({ erro: 'CMV_DESLIGADO' });

  router.get('/', ...rota('chat-app.get', PERMISSAO, async (ctx, _req, res) => {
    if (!cliente.ativo()) return desligado(res);
    return res.json(await montarResposta(ctx));
  }));

  router.put('/', ...rota('chat-app.put', PERMISSAO, async (ctx, req, res) => {
    if (!cliente.ativo()) return desligado(res);
    const corpo = validarCorpo(req.body);
    if (!corpo) return res.status(400).json({ erro: 'VALIDACAO' });

    let atuais;
    try {
      atuais = await leitor.listar({ forcar: true }); // G-SETOR confere contra o CMV vivo
    } catch (e) {
      if (e instanceof CmvErro) return res.status(503).json({ erro: 'CMV_INDISPONIVEL' });
      throw e;
    }
    const existentes = new Set(atuais.map((s) => s.id));
    if (!corpo.setorIds.every((id) => existentes.has(id))) { // guarda:G-SETOR
      return res.status(400).json({ erro: 'SETOR_DESCONHECIDO' });
    }

    // A conexão do CMV (setor de entrada, saudação) é configurada SÓ no painel do CMV (operador 17/12): sem setor de
    // entrada a reabertura chega sem setor, sem chatbot, e o refix reaplica o setor da conversa. O hub guarda a lista
    // de setores que o app mostra.
    const r = await rpc('hub_chat_app_config_salvar', { p_setor_ids: corpo.setorIds, p_saudacao: null }, ctx.claims);
    await auditar({
      idEmpresa: ctx.entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'chat_app.setores',
      recurso: 'ChatAppConfig',
      recursoId: 1,
      detalhes: { antes: r?.antes ?? null, depois: r?.depois ?? null },
      claims: ctx.claims,
    });
    return res.json(await montarResposta(ctx));
  }, { escrita: true }));

  // ---------------- Chamar motorista ----------------

  /** Setores configurados no app ∩ atuais no CMV (nome sempre o atual). */
  async function setoresChamar(ctx) {
    const cfg = await rpc('hub_chat_equipe_setores', {}, ctx.claims);
    const nomes = new Map((await leitor.listar()).map((s) => [s.id, s.nome]));
    const ids = Array.isArray(cfg?.setorIds) ? cfg.setorIds : [];
    return ids.filter((id) => nomes.has(id)).map((id) => ({ id, nome: nomes.get(id) }));
  }

  function responderChamar(res, e) {
    const c = classificarErroChamar(e);
    if (!c) throw e;
    if (c[2]) res.set('Retry-After', String(c[2]));
    return res.status(c[0]).json({ erro: c[1] });
  }

  router.get('/setores-chamar', ...rota('chat-app.setores-chamar', PERMISSAO_CHAMAR, async (ctx, _req, res) => {
    if (!cliente.ativo()) return desligado(res);
    try {
      return res.json({ setores: await setoresChamar(ctx) });
    } catch (e) {
      return responderChamar(res, e);
    }
  }));

  router.post('/chamar', ...rota('chat-app.chamar', PERMISSAO_CHAMAR, async (ctx, req, res) => {
    const { contaMotoristaId: conta, setorId } = req.body || {};
    if (!Number.isSafeInteger(conta) || conta <= 0 || !Number.isSafeInteger(setorId) || setorId <= 0) {
      return res.status(400).json({ erro: 'VALIDACAO' });
    }
    if (!cliente.ativo()) return desligado(res);

    const auditarResultado = (resultado, extra = {}) => auditar({
      idEmpresa: ctx.entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'chat_app.chamar_motorista',
      recurso: 'ContaMotorista',
      recursoId: conta,
      detalhes: { setorId, resultado, ...extra }, // só ids e código: nunca h/URL/nome/telefone/CPF
      claims: ctx.claims,
    });
    // a identidade da conversa é p_conta + a permissão do usuário (claims do hub); nunca a claim motoristaCnpj
    const chamar = (nome, args = {}) => rpc(nome, { p_conta: conta, p_setor_id: setorId, ...args }, ctx.claims);
    const porta = {
      abrir: () => chamar('hub_chat_equipe_conversa_abrir'),
      registrar: ({ c, h }) => chamar('hub_chat_equipe_conversa_registrar', { p_c: c, p_h: h, p_ticket_id: null }),
      fixado: (ticketId, setor) => chamar('hub_chat_equipe_conversa_fixado', { p_setor_id: setor, p_ticket_id: ticketId }),
      liberar: () => chamar('hub_chat_equipe_conversa_liberar'),
      marcar: (acao) => chamar('hub_chat_equipe_conversa_marcar', { p_acao: acao }),
      descartar: (h) => chamar('hub_chat_equipe_conversa_descartar', { p_h: h }),
    };
    try {
      // setor apagado no CMV (ainda na config) recusa antes de gastar uma entrada
      const setor = (await setoresChamar(ctx)).find((s) => s.id === setorId);
      if (!setor) {
        await auditarResultado('SETOR_NAO_PERMITIDO');
        return res.status(422).json({ erro: 'SETOR_NAO_PERMITIDO' });
      }
      const nota = `Equipe chamou o motorista pelo hub para o setor ${setor.nome}.`; // fixo, sem dado pessoal
      const conv = await abrirConversa({ porta, cliente, setorId, nota, dormir, equipe: true, podeEntrar, log });
      const { situacao, setorAtualId, emAtendimento } = conv;
      if (situacao !== 'aqui') { // ticket com outra equipe: não move (trava 17/12)
        await auditarResultado('ATENDIMENTO_EM_OUTRA_EQUIPE', { situacao, setorAtualId });
        return res.status(409).json({ erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao, setorAtualId });
      }
      await auditarResultado(conv.reutilizada ? 'reutilizada' : 'aberta', { setorAtualId });
      return res.json({ ticketId: conv.ticketId, reutilizada: conv.reutilizada, situacao, setorAtualId, emAtendimento });
    } catch (e) {
      const c = classificarErroChamar(e);
      if (c) await auditarResultado(c[1]);
      return responderChamar(res, e); // sem classificação: rota → 500 ERRO_SERVIDOR
    }
  }, { extras: [limiteChamar] }));

  return router;
}

module.exports = { criarRouterChatApp, validarCorpo, classificarErroChamar, router: criarRouterChatApp() };
