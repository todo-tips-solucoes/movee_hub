/**
 * cmv-webhook — routes/cmv-webhook.js (chat-motorista, FASE 5.1)
 *
 * Recebe o Webhook da Conexão do CMV e dispara o push "Nova resposta no chat".
 * Contrato: docs/specs/chat-motorista/contracts/cmv-webhook.md.
 *
 * Montado em server.js ANTES de `express.json()`: o HMAC é do corpo bruto. O corpo traz o token da
 * conexão, então NADA dele é logado nem guardado — só `[cmv-webhook] resultado=<r>`.
 */

'use strict';

const express = require('express');
const rateLimit = require('express-rate-limit');
const { hubPostgrestRequest } = require('../lib/hub-postgrest');
const { assinaturaConfere, variantesTelefoneBR } = require('../lib/cmv-client');

const claimsWebhook = { cmvWebhook: true };
const rpcPadrao = (nome, args) => hubPostgrestRequest(`rpc/${nome}`, 'POST', args, claimsWebhook);

function criarRouterWebhook({ rpc = rpcPadrao, env = process.env, log = console } = {}) {
  const router = express.Router();

  // O HMAC é a defesa; o limite só protege CPU.
  const limite = rateLimit({
    windowMs: 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => { res.status(429).json({ erro: 'LIMITE_EXCEDIDO' }); },
  });

  router.post('/', limite, express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
    const chave = env.CMV_EMPRESA_TOKEN;
    if (!chave) {
      log.warn('[cmv-webhook] desligado: sem_chave');
      return res.status(503).json({ erro: 'CMV_DESLIGADO' });
    }
    const bruto = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!assinaturaConfere(bruto, req.get('x-assinatura-conexao'), chave)) { // guarda:G-WEBHOOK-AUTH
      return res.status(401).json({ erro: 'ASSINATURA_INVALIDA' });
    }

    let eventoId;
    let push = false;
    let telefones = [];
    try {
      const j = JSON.parse(bruto.toString('utf8'));
      const m = j && j.mensagem;
      eventoId = typeof j?.eventoId === 'string' && j.eventoId.length >= 1 && j.eventoId.length <= 100 ? j.eventoId : null;
      telefones = variantesTelefoneBR(j?.sender);
      push = j?.fromMe === true && !!m && typeof m === 'object' && !Array.isArray(m) && m.userId != null && telefones.length > 0;
    } catch {
      return res.status(400).json({ erro: 'JSON_INVALIDO' });
    }

    let resultado = 'ignorado';
    if (eventoId) {
      try {
        resultado = await rpc('hub_cmv_webhook_registrar', { p_evento_id: eventoId, p_telefones: telefones, p_push: push });
      } catch {
        log.warn('[cmv-webhook] resultado=erro');
        return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
      }
    }
    log.info(`[cmv-webhook] resultado=${resultado}`);
    return res.status(200).json({ resultado });
  });

  return router;
}

module.exports = { criarRouterWebhook, router: criarRouterWebhook() };
