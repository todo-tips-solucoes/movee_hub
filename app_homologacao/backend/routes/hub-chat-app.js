/**
 * hub-chat-app — routes/hub-chat-app.js (chat-motorista, FASE 5.2)
 *
 * Tela "Chat do app" do hub: setores do CMV que aparecem no app + saudação + saúde da fila de contatos.
 * Contrato: docs/specs/chat-motorista/contracts/hub-chat-app.md. Montado em `/api/v1/hub/chat-app`.
 *
 * Ordem do PUT: CMV primeiro; só com 2xx grava no banco e audita. A resposta de erro nunca leva a
 * mensagem do CMV (CmvErro já não a guarda).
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

const PERMISSAO = 'chat_app.configurar';
const CAMPOS_SAUDE = [
  'pendentes', 'comErro', 'semTelefone', 'cpfPendente', 'sincronizados',
  'pedidoMaisAntigoEm', 'webhookUltimoEm', 'pushSemVinculo', 'pushAmbiguo',
];

const rpcPadrao = (nome, args, claims) => hubPostgrestRequest(`rpc/${nome}`, 'POST', args, claims);

// Escrita: por USUÁRIO (vários operadores atrás do mesmo NAT).
const limitePadrao = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const payload = decodificarAccessToken(lerAccessTokenDoRequest(req));
    return payload && payload.sub ? String(payload.sub) : req.ip;
  },
  handler: (_req, res) => { res.status(429).json({ erro: 'LIMITE_EXCEDIDO' }); },
});

function validarCorpo(corpo) {
  const { setorIds, saudacao } = corpo || {};
  if (!Array.isArray(setorIds) || setorIds.length > 50) return null;
  if (!setorIds.every((n) => Number.isInteger(n) && n > 0) || new Set(setorIds).size !== setorIds.length) return null;
  if (typeof saudacao !== 'string') return null;
  const s = saudacao.trim();
  if (s.length < 1 || s.length > 1000) return null;
  return { setorIds, saudacao: s };
}

function criarRouterChatApp({
  cliente = clienteCmv(), setores: leitor = leitorSetores(cliente), rpc = rpcPadrao, auditar = registrarAuditoria, limiteEscrita = limitePadrao, mesmoGrupoQue = null,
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
      saudacao: cfg?.saudacao ?? '',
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

    try {
      // Setor de entrada = o PRIMEIRO da lista. O CMV só monta menu de saudação com 2+ setores na conexão (também na
      // reabertura do ticket): com um só, a conversa vai direto para ele e o app/webhook fixam o setor escolhido.
      // O hub guarda a lista completa (é ela que o app lista).
      await cliente.atualizarConexao({ setorIds: corpo.setorIds.slice(0, 1), saudacao: corpo.saudacao });
    } catch (e) {
      if (!(e instanceof CmvErro)) throw e;
      return e.tipo === 'negocio'
        ? res.status(502).json({ erro: 'CMV_RECUSOU' })
        : res.status(503).json({ erro: 'CMV_INDISPONIVEL' });
    }

    const r = await rpc('hub_chat_app_config_salvar', { p_setor_ids: corpo.setorIds, p_saudacao: corpo.saudacao }, ctx.claims);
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

  return router;
}

module.exports = { criarRouterChatApp, validarCorpo, router: criarRouterChatApp() };
