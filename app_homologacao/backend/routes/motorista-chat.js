/**
 * chat do motorista V2 — routes/motorista-chat.js (Ondas 3-4 de docs/plans/chat-motorista/PLANO-V2-*.md)
 *
 * Rotas do APP (`/motorista/chat/*`; o proxy do app expõe como `/api/motorista/chat/*`). Montado dentro do router
 * `/motorista` COM `authenticateMotorista` (mesmo padrão de motorista-campanhas): `req.motorista.cnpjPrestador`
 * já existe aqui e é a ÚNICA fonte de identidade (claim `motoristaCnpj`). Corpo/query nunca dizem quem é o motorista.
 *
 * Elegibilidade (conta ativa + grupo Movee + módulo chat_app ligado na empresa) é decidida NO BANCO
 * (`hub_chat_motorista_conta_elegivel`, mesmo critério `hub_cnpj_do_grupo_movee` do resto do app) → 403 CHAT_INDISPONIVEL.
 * O hash do canal (`h`) é credencial: só sai na URL devolvida ao dono; nunca vai a log.
 */

'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { hubPostgrestRequest } = require('../lib/hub-postgrest');
const { clienteCmv, CmvErro } = require('../lib/cmv-client');
const { leitorSetores } = require('../lib/cmv-setores');
const { abrirConversa, tokenDoErro, ErroAbertura } = require('../lib/chat-conversa-abrir');

const rpcPadrao = (nome, corpo, req) =>
  hubPostgrestRequest(`rpc/${nome}`, 'POST', corpo, { motoristaCnpj: req.motorista.cnpjPrestador });
const dormirPadrao = (ms) => new Promise((r) => { setTimeout(r, ms); });

const limitePor = (max) => rateLimit({
  windowMs: 15 * 60 * 1000,
  max,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => (req.motorista && req.motorista.cnpjPrestador) || req.ip,
  handler: (_req, res) => { res.status(429).json({ erro: 'LIMITE_EXCEDIDO' }); },
});

// nota de transferência no CMV: texto fixo, sem dado pessoal (o nome do setor não está à mão nesta rota)
const NOTA_APP = 'Motorista escolheu este assunto no app.';
const TOKENS = { CHAT_INDISPONIVEL: 403, SETOR_NAO_PERMITIDO: 400, RESERVA_PERDIDA: 409 };

function criarRouterMotoristaChat({
  rpc = rpcPadrao, cliente = clienteCmv(), setores = leitorSetores(cliente), dormir = dormirPadrao,
  limiteLeitura = limitePor(120), limiteEscrita = limitePor(30),
} = {}) {
  const router = express.Router();

  function responderErro(res, rotulo, e) {
    if (e instanceof ErroAbertura) return res.status(409).json({ erro: e.codigo }); // CONVERSA_EM_ABERTURA (o app não tem teto)
    if (e instanceof CmvErro && e.status === 429) { // limitador do CMV (5 entradas/janela/IP): nada gravado, reserva já liberada
      res.set('Retry-After', String(e.retryAfter || 30));
      return res.status(429).json({ erro: 'CMV_OCUPADO' });
    }
    if (e instanceof CmvErro) return res.status(502).json({ erro: e.codigo }); // código fixo; a mensagem do CMV nunca é guardada
    const t = tokenDoErro(e);
    if (t && TOKENS[t]) return res.status(TOKENS[t]).json({ erro: t });
    console.error(`[motorista-chat] erro em ${rotulo}: ${e && e.name}`);
    return res.status(502).json({ erro: 'INDISPONIVEL' });
  }

  router.get('/chat/setores', limiteLeitura, async (req, res) => {
    try {
      if (!cliente.ativo()) return res.status(503).json({ erro: 'CMV_DESLIGADO' });
      const cfg = await rpc('hub_chat_motorista_setores', {}, req);
      const configurados = Array.isArray(cfg?.setorIds) ? cfg.setorIds : [];
      const naoLidas = cfg?.naoLidas && typeof cfg.naoLidas === 'object' ? cfg.naoLidas : {};
      const nomes = new Map((await setores.listar()).map((s) => [s.id, s.nome]));
      // configurados ∩ atuais no CMV (setor apagado lá some daqui); nome sempre o atual
      return res.json({
        setores: configurados.filter((id) => nomes.has(id)).map((id) => ({ id, nome: nomes.get(id), naoLidas: Number(naoLidas[id]) || 0 })),
      });
    } catch (e) {
      return responderErro(res, 'GET /chat/setores', e);
    }
  });

  router.post('/chat/conversa', limiteEscrita, async (req, res) => {
    const setorId = req.body && req.body.setorId;
    if (!Number.isSafeInteger(setorId) || setorId <= 0) return res.status(400).json({ erro: 'VALIDACAO' });
    const chamar = (nome, args = {}) => rpc(nome, { p_setor_id: setorId, ...args }, req);
    const porta = {
      abrir: () => chamar('hub_chat_conversa_abrir'),
      registrar: ({ c, h }) => chamar('hub_chat_conversa_registrar', { p_c: c, p_h: h, p_ticket_id: null }),
      fixado: (ticketId, setor) => chamar('hub_chat_conversa_fixado', { p_setor_id: setor, p_ticket_id: ticketId }),
      liberar: () => chamar('hub_chat_conversa_liberar'),
      marcar: (acao) => chamar('hub_chat_conversa_marcar', { p_acao: acao }),
      descartar: (h) => chamar('hub_chat_conversa_descartar', { p_h: h }),
    };
    try {
      if (!cliente.ativo()) return res.status(503).json({ erro: 'CMV_DESLIGADO' });
      const conv = await abrirConversa({ porta, cliente, setorId, dormir, nota: NOTA_APP });
      // recusado (em_atendimento/aguardando) também devolve a URL: o motorista conversa no setor atual
      return res.json({ url: cliente.urlCanal(conv.c, conv.h), situacao: conv.situacao, setorAtualId: conv.setorAtualId }); // o h só sai aqui, ao dono
    } catch (e) {
      return responderErro(res, 'POST /chat/conversa', e);
    }
  });

  return router;
}

module.exports = { criarRouterMotoristaChat, router: criarRouterMotoristaChat() };
