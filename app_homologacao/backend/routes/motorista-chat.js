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
const { clienteCmv, CmvErro, montarNomeContato } = require('../lib/cmv-client');
const { leitorSetores } = require('../lib/cmv-setores');

const TENTATIVAS_OCUPADA = 8; // 8 x 1 s: cobre uma abertura concorrente (3 chamadas ao CMV)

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

const TOKENS = { CHAT_INDISPONIVEL: 403, SETOR_NAO_PERMITIDO: 400, RESERVA_PERDIDA: 409 };
/** Token de negócio levantado pela RPC (`message` do PostgREST) ou null (infra). */
function tokenDoErro(e) {
  try {
    const m = String(JSON.parse(String((e && e.body) || '')).message || '');
    return Object.prototype.hasOwnProperty.call(TOKENS, m) ? m : null;
  } catch {
    return null;
  }
}

function criarRouterMotoristaChat({
  rpc = rpcPadrao, cliente = clienteCmv(), setores = leitorSetores(cliente), dormir = dormirPadrao,
  limiteLeitura = limitePor(120), limiteEscrita = limitePor(30),
} = {}) {
  const router = express.Router();

  function responderErro(res, rotulo, e) {
    if (e instanceof CmvErro && e.status === 429) { // limitador do CMV (5 entradas/janela/IP): nada gravado, reserva já liberada
      res.set('Retry-After', String(e.retryAfter || 30));
      return res.status(429).json({ erro: 'CMV_OCUPADO' });
    }
    // conta sem celular e a conexão não aceita entrar sem telefone: é cadastro, não queda (o app explica)
    if (e instanceof CmvErro && e.codigo === 'CMV_TELEFONE_OBRIGATORIO') return res.status(422).json({ erro: e.codigo });
    if (e instanceof CmvErro) return res.status(502).json({ erro: e.codigo }); // código fixo; a mensagem do CMV nunca é guardada
    const t = tokenDoErro(e);
    if (t) return res.status(TOKENS[t]).json({ erro: t });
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
    const abrir = () => rpc('hub_chat_conversa_abrir', { p_setor_id: setorId }, req);
    const devolver = (r) => res.json({ url: cliente.urlCanal(r.c, r.h) });
    try {
      if (!cliente.ativo()) return res.status(503).json({ erro: 'CMV_DESLIGADO' });

      let r = await abrir();
      for (let i = 0; r.estado === 'ocupada' && i < TENTATIVAS_OCUPADA; i += 1) {
        await dormir(1000);
        r = await abrir();
      }
      if (r.estado === 'ocupada') return res.status(409).json({ erro: 'CONVERSA_EM_ABERTURA' });
      // Fixar o setor no ticket (ler ticket + fixar + gravar) é idempotente e retentável: a conversa só é marcada
      // fixada depois; enquanto 'fixar' vier true, o próximo abrir repete. O canal já registrado nunca é descartado.
      const concluir = async (conv) => {
        if (conv.fixar !== false) {
          const ticketId = (await cliente.lerConfigCanal(conv.c, conv.h))?.ticketId;
          if (!ticketId) throw new CmvErro('negocio', 'CANAL_SEM_TICKET', 0);
          await cliente.fixarSetorTicket(ticketId, setorId);
          await rpc('hub_chat_conversa_fixado', { p_setor_id: setorId, p_ticket_id: ticketId }, req);
        }
        return devolver(conv);
      };
      if (r.estado === 'pronta') return await concluir(r);

      // 'reservada': só esta requisição abre a conversa no CMV (reserva + advisory lock no banco)
      let canal;
      try {
        canal = await cliente.abrirConversaCanal({ telefone: r.telefone, nome: montarNomeContato(r.nome, r.cpf).nome });
      } catch (e) {
        await rpc('hub_chat_conversa_liberar', { p_setor_id: setorId }, req).catch(() => {}); // a próxima tentativa não espera a reserva
        throw e;
      }
      try { // canal válido gravado JÁ (sem ticket): falha adiante não cria outro ticket na próxima tentativa
        await rpc('hub_chat_conversa_registrar', { p_setor_id: setorId, p_c: canal.c, p_h: canal.h, p_ticket_id: null }, req);
      } catch (e) {
        if (tokenDoErro(e) !== 'RESERVA_PERDIDA') throw e;
        const venceu = await abrir(); // reserva expirou e outra requisição registrou: entrega a conversa dela
        if (venceu.estado !== 'pronta') throw e;
        return await concluir(venceu);
      }
      return await concluir({ ...canal, fixar: true });
    } catch (e) {
      return responderErro(res, 'POST /chat/conversa', e);
    }
  });

  return router;
}

module.exports = { criarRouterMotoristaChat, router: criarRouterMotoristaChat() };
