/**
 * hub-rota — contexto de rota do hub (chat-motorista, tarefa 1.3).
 *
 * Cópia fiel de `resolverContexto`/`rota` de routes/hub-campanhas.js, parametrizada por
 * `criarRota({ modulo, limiteEscrita, exigirGrupoMovee, responderErro, mesmoGrupoQue })`.
 * A entidade vem SEMPRE do token (`entidade_ativa`), nunca do corpo/query (Constitution II).
 * Não migra as rotas existentes (fora do escopo).
 */
'use strict';

const { decodificarAccessToken, lerAccessTokenDoRequest } = require('./hub-access-token');
const { requireModuloAtivo } = require('../middleware/hub-require-modulo');
const { requirePermission } = require('../middleware/hub-require-permission');
const { obterPermissoesEfetivasPorEntidade } = require('./hub-rbac-cache');

const ID_GRUPO_MOVEE = 6;

/**
 * @param {object} o
 * @param {string} o.modulo módulo do hub exigido
 * @param {Function} [o.limiteEscrita] middleware de rate limit aplicado quando `escrita: true`
 * @param {boolean} [o.exigirGrupoMovee] entidade ativa fora do grupo Movee → 403 FORA_DO_GRUPO_MOVEE
 * @param {Function} [o.responderErro] (res, rotulo, e) para exceções do handler
 * @param {Function} [o.mesmoGrupoQue] injeção p/ teste; padrão = routes/grupo (carregado sob demanda)
 */
function criarRota({ modulo, limiteEscrita = null, exigirGrupoMovee = false, responderErro = null, mesmoGrupoQue = null }) {
  const erroPadrao = (res, rotulo, e) => {
    console.error(`[hub-rota] erro em ${rotulo}:`, e && e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  };
  const tratarErro = responderErro || erroPadrao;

  /** payload + entidade ativa + reconferência da permissão NA entidade. Responde o erro e devolve `null` se falhar. */
  async function resolverContexto(req, res, permissao) {
    const payload = decodificarAccessToken(lerAccessTokenDoRequest(req));
    if (!payload || !payload.sub) {
      res.status(401).json({ erro: 'NAO_AUTENTICADO' });
      return null;
    }
    const entidadeAtiva = payload.entidade_ativa ? Number(payload.entidade_ativa) : null;
    if (!entidadeAtiva) {
      res.status(400).json({ erro: 'ENTIDADE_NAO_SELECIONADA' });
      return null;
    }
    const perms = await obterPermissoesEfetivasPorEntidade(payload.sub, entidadeAtiva);
    if (!perms.has(permissao)) {
      res.status(403).json({ erro: 'PERMISSAO_NEGADA' });
      return null;
    }
    if (exigirGrupoMovee) {
      const fn = mesmoGrupoQue || require('../routes/grupo').mesmoGrupoQue;
      if (!(await fn(entidadeAtiva, ID_GRUPO_MOVEE, {}))) {
        res.status(403).json({ erro: 'FORA_DO_GRUPO_MOVEE' });
        return null;
      }
    }
    const claims = { usuarioId: payload.sub, empresaAtiva: entidadeAtiva, escopo: [entidadeAtiva] };
    return { payload, entidadeAtiva, claims };
  }

  /** Cadeia padrão de uma rota; `fn(ctx, req, res)` faz o trabalho, exceções viram HTTP. */
  function rota(rotulo, permissao, fn, { escrita = false, extras = [] } = {}) {
    return [
      requireModuloAtivo(modulo),
      requirePermission(permissao),
      ...(escrita && limiteEscrita ? [limiteEscrita] : []),
      ...extras,
      async (req, res) => {
        try {
          const ctx = await resolverContexto(req, res, permissao);
          if (!ctx) return undefined;
          return await fn(ctx, req, res);
        } catch (e) {
          return tratarErro(res, rotulo, e);
        }
      },
    ];
  }

  return { resolverContexto, rota };
}

module.exports = { criarRota };
