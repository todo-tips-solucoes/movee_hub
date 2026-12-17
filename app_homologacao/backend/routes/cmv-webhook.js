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
const { assinaturaConfere, variantesTelefoneBR, clienteCmv } = require('../lib/cmv-client');
const { leitorSetores } = require('../lib/cmv-setores');

const claimsWebhook = { cmvWebhook: true };
const rpcPadrao = (nome, args) => hubPostgrestRequest(`rpc/${nome}`, 'POST', args, claimsWebhook);

// Id de ticket/setor do CMV: inteiro positivo seguro (nunca confia no tipo do corpo).
// Aceita também a string só de dígitos ("175887"): o CMV varia o tipo entre versões do webhook.
const idPositivo = (v) => {
  const n = typeof v === 'string' && /^[0-9]{1,15}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

// troca de setor que o próprio CMV faz (regras, entrada do contato, chatbot) — essas a gente desfaz
const ORIGENS_AUTOMATICAS = new Set(['sistema', 'contato', 'chatbot']);
// só palavras conhecidas vão ao log (o campo vem de fora)
const ORIGENS_LOG = new Set([...ORIGENS_AUTOMATICAS, 'api', 'painel', 'flowbuilder', 'ia', 'agendamento']);

function criarRouterWebhook({
  rpc = rpcPadrao, env = process.env, log = console, cliente = clienteCmv(), setores = leitorSetores(cliente),
} = {}) {
  const router = express.Router();

  // O HMAC é a defesa; o limite só protege CPU.
  const limite = rateLimit({
    windowMs: 60 * 1000,
    max: 600,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, res) => { res.status(429).json({ erro: 'LIMITE_EXCEDIDO' }); },
  });

  async function nomesDosSetores() {
    let t;
    const lista = await Promise.race([setores.listar(), new Promise((r) => { t = setTimeout(r, 3000, []); })]).catch(() => []);
    clearTimeout(t);
    return Object.fromEntries(lista.map((s) => [s.id, s.nome]));
  }

  // Best-effort, DEPOIS da resposta 200: o encerrado fica sem setor [M] e o menu pode voltar na retomada.
  async function refixarSetor(ticketId, filaAtual) {
    try {
      const conv = await rpc('hub_chat_conversa_por_ticket', { p_ticket_id: ticketId });
      if (conv && idPositivo(conv.setorId) && conv.setorId !== filaAtual) {
        await cliente.fixarSetorTicket(ticketId, conv.setorId);
        log.info('[cmv-webhook] refixar=ok');
      }
    } catch {
      log.warn('[cmv-webhook] refixar=falhou');
    }
  }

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
    let chamadoId = null;
    let reabriu = false;
    let filaNova = null;
    try {
      const j = JSON.parse(bruto.toString('utf8'));
      const m = j && j.mensagem;
      eventoId = typeof j?.eventoId === 'string' && j.eventoId.length >= 1 && j.eventoId.length <= 100 ? j.eventoId : null;
      telefones = variantesTelefoneBR(j?.sender);
      chamadoId = idPositivo(j?.chamadoId);
      // Re-fixa o setor da conversa quando o CMV o troca sozinho: na reabertura (volta do contato) o ticket cai
      // no setor de entrada da conexão, às vezes num aviso action_from_user SEPARADO e posterior ao da reabertura
      // (medido em produção 09/12: só a flag não bastou). Troca feita por gente ou fluxo (painel, flowbuilder, ia)
      // é respeitada; o eco da nossa própria fixação vem com origem "api" e fica fora.
      const origem = typeof j?.origemDoEvento === 'string' ? j.origemDoEvento : '';
      filaNova = idPositivo(j?.ticketData?.queueId);
      const flag = j?.ticketData?.reabertura === true || j?.reabertura === true;
      const trocaAutomatica = j?.acao === 'action_from_user' && filaNova !== null && ORIGENS_AUTOMATICAS.has(origem);
      // 17/12 (produção): o encerrado volta SEM setor quando o motorista escreve — a conexão do app não tem setor
      // de entrada — e a volta não gerou action_from_user. A mensagem do cliente traz o setor do ticket no topo
      // (`queueId`, Webhooks da Conexão): sem setor e em Aguardando, re-fixa. Ticket com setor é respeitado (transferência da equipe).
      const msgSemSetor = j?.fromMe === false && !!m && typeof m === 'object' && j?.acao !== 'action_from_user'
        && idPositivo(j?.queueId) === null && j?.ticketData?.status === 'pending'; // em atendimento: nunca mexe
      reabriu = chamadoId !== null && origem !== 'api' && (flag || trocaAutomatica || msgSemSetor);
      if (j?.fromMe === false && !!m && j?.acao !== 'action_from_user') { // prova do 17/12, sem dado pessoal
        const st = ['open', 'pending', 'closed'].includes(j?.ticketData?.status) ? j.ticketData.status : '-';
        log.info(`[cmv-webhook] msg fila=${idPositivo(j?.queueId) ?? '-'} status=${st}`);
      }
      if (j?.acao === 'action_from_user') {
        log.info(`[cmv-webhook] troca fila=${filaNova ?? '-'} origem=${ORIGENS_LOG.has(origem) ? origem : 'outra'} reab=${flag ? 1 : 0}`);
      }
      push = j?.fromMe === true && !!m && typeof m === 'object' && !Array.isArray(m) && m.userId != null
        && (telefones.length > 0 || chamadoId !== null);
    } catch {
      return res.status(400).json({ erro: 'JSON_INVALIDO' });
    }

    let resultado = 'ignorado';
    if (eventoId) {
      try {
        // nomes dos setores só para o título do push; o cache de 60 s não pode atrasar nem derrubar o webhook
        const nomes = push && chamadoId !== null ? await nomesDosSetores() : null;
        resultado = await rpc('hub_cmv_webhook_registrar', {
          p_evento_id: eventoId, p_telefones: telefones, p_push: push, p_chamado_id: chamadoId, p_setores: nomes,
        });
      } catch {
        log.warn('[cmv-webhook] resultado=erro');
        return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
      }
    }
    log.info(`[cmv-webhook] resultado=${resultado}`);
    res.status(200).json({ resultado });
    if (reabriu && resultado !== 'repetido') refixarSetor(chamadoId, filaNova);
    return undefined;
  });

  return router;
}

module.exports = { criarRouterWebhook, router: criarRouterWebhook() };
