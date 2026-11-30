// hub-motoristas (S5 do hub de frota) — routes/hub-motoristas.js
//
// GET /api/v1/motoristas (lista paginada) e GET /api/v1/motoristas/:id
// (detalhe) — FASE 3 (tasks.md 3.1/3.2). Ref:
// docs/specs/hub-motoristas/contracts/motoristas-api.md, data-model.md,
// research.md.
//
// Arquivo 100% NOVO — nenhuma linha de server.js legado é editada (mesmo
// padrão de routes/hub-importacoes.js/hub-me.js). id_empresa SEMPRE
// resolvido da claim `entidade_ativa` do accessToken (Princípio II) — nunca
// da query/corpo.
//
// DECISÃO — filtro de nome (tolerante a acento) e filtro de área resolvidos
// no NODE, não empurrados ao PostgREST: PostgREST não expõe filtro nativo
// tolerante a acento sobre `Entregador.nome` sem uma migration adicional
// (computed field). Para não multiplicar migrations além do necessário
// (data-model.md/tasks.md desta fase já cobre a agregação de áreas via
// migration 0024), o handler de GET /motoristas:
//   1. empurra ao PostgREST os filtros baratos/exatos (id_empresa sempre,
//      ativo=eq. se informado, motorista_id is/is-not null se `comVinculo`
//      informado) — o conjunto resultante já é limitado ao escopo do
//      tenant, nunca "toda a tabela";
//   2. busca o mapa de áreas por entregador via a view `hub_areas_por_entregador`
//      (migration 0024), filtrando `entregador_id=in.(<ids-do-conjunto-candidato>)`
//      para nunca puxar dados de outros tenants;
//   3. aplica em JS o filtro de `nome` (normalizado — remove acento/caixa,
//      `lib/hub-motoristas-dto.js#nomeCasa`) e de `area` (`areaCasa`);
//   4. pagina em JS APÓS todos os filtros — `total` é o tamanho do array já
//      filtrado, o slice de página é o único array que sai pela API. Isso
//      ainda satisfaz "paginação calculada no lado do sistema" (contrato):
//      o filtro/paginação inteiros acontecem no backend, antes da resposta.
'use strict';

const express = require('express');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const { decodificarAccessToken, lerAccessTokenDoRequest } = require('../lib/hub-access-token');
const { hubPostgrestRequest } = require('../lib/hub-postgrest');
const { buscarEmLotes } = require('../lib/hub-postgrest-lotes');
const { obterPermissoesEfetivas, obterPermissoesEfetivasPorEntidade } = require('../lib/hub-rbac-cache');
const { requirePermission } = require('../middleware/hub-require-permission');
const { parseOrdenacao } = require('../lib/hub-ordenacao');

/**
 * Colunas ordenáveis da lista de motoristas (impeccable rodada 16, h7).
 *
 * Aqui a ordenação NÃO vai ao PostgREST: esta rota busca os candidatos do
 * escopo, filtra nome/área em JS (tolerante a acento) e pagina em memória —
 * então a ordem tem de ser aplicada sobre o conjunto JÁ filtrado, senão
 * ordenaria linhas que o filtro descartou. `area` ordena pela primeira área do
 * motorista, que é a que a tela mostra primeiro.
 */
const ORDENAVEIS_MOTORISTAS = ['nome', 'ativo', 'area'];

/** Comparação estável para a lista de motoristas, em pt-BR. */
function compararMotorista(a, b, areasMap, coluna) {
  if (coluna === 'ativo') {
    // Ativo antes de inativo no crescente: a lista de trabalho começa por quem
    // ainda opera.
    return (a.ativo === b.ativo) ? 0 : (a.ativo ? -1 : 1);
  }
  if (coluna === 'area') {
    const areaA = (areasMap.get(a.id) || [])[0] || '';
    const areaB = (areasMap.get(b.id) || [])[0] || '';
    // Sem área vai para o fim, como o nulo da ordenação client-side.
    if (!areaA && !areaB) return 0;
    if (!areaA) return 1;
    if (!areaB) return -1;
    return areaA.localeCompare(areaB, 'pt-BR');
  }
  return (a.nome || '').localeCompare(b.nome || '', 'pt-BR');
}
const { registrarAuditoria } = require('../lib/hub-auditoria');
const { validarTrocaCnpjBody, trocarCnpjMotorista } = require('../lib/motorista-cnpj');
const {
  parsePaginacao,
  nomeCasa,
  areaCasa,
  agruparAreasPorEntregador,
  mapMotoristaListItem,
  mapMotoristaDetalhe,
  validarPatchMotorista,
  validarCriacaoMotorista,
  validarVinculoBody,
  mascararCnpj,
  validarCriacaoCredencialBody,
  validarPatchCredencialBody,
  validarDefinirSenhaCredencialBody,
  parsePaginacaoAtividades,
  montarAtividades,
  cnpjEnvioMassaFilter,
} = require('../lib/hub-motoristas-dto');
const {
  termoBuscaValido,
  buscarCandidatos,
  buscarContasElegiveis,
} = require('../lib/hub-motoristas-similaridade');

const router = express.Router();

// hub-motorista-360 FASE 5 (tasks.md 5.1.2, contracts/entrego-enriquecimento.md
// §1, gate owasp-security achado API4/A06): a sessão EntreGô é COMPARTILHADA
// por todas as empresas — uma rajada de pedidos de UM gestor pode disparar o
// antibot e travar a busca para TODOS os tenants. Mesmo padrão de
// roboEntregoRateLimiter (routes/hub-robo-entrego.js): chave por usuário
// autenticado, não por IP. Número não é fato de negócio (CHK035 exige "existe
// rate limiting", sem valor fixado) — default de engenharia.
const entregoEnriquecimentoRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => {
    const payload = decodificarAccessToken(lerAccessTokenDoRequest(req));
    return payload && payload.sub ? String(payload.sub) : req.ip;
  },
  handler: (_req, res) => {
    res.status(429).json({ erro: 'Muitas requisições. Tente novamente mais tarde.' });
  },
});

// ────────────────────────────────────────────────────────────────────────────
// Helpers de domínio (DUPLICADOS deliberadamente — mesmo padrão de
// routes/hub-importacoes.js e routes/hub-me.js: cada arquivo de rota do hub
// mantém sua própria cópia destes helpers pequenos, sem import cross-domain).
//
// `decodificarAccessToken` NÃO entra nessa regra — a pinagem de algoritmo é um
// controle de segurança e vive em `lib/hub-access-token.js`, fonte única.
// ────────────────────────────────────────────────────────────────────────────

/** Só dígitos, do início ao fim — mesmo padrão de routes/hub-importacoes.js
 * (`parseInt('123abc', 10)` retorna 123, ignora lixo à direita). */
function idValido(raw) {
  return typeof raw === 'string' && /^\d+$/.test(raw);
}

/**
 * Resolve payload+entidadeAtiva+claims do accessToken e confirma que a
 * ENTIDADE ATIVA concede `permissao` (não só a união flat já barrada pelo
 * `requirePermission` de nível de rota — mesmo padrão de
 * routes/hub-importacoes.js#resolverContextoEntidade / GET /auditoria em
 * routes/hub-me.js). Envia a resposta de erro e retorna `null` em caso de
 * falha (401/400/403); retorna o contexto em caso de sucesso.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {string} permissao - ex.: `motoristas.listar`
 * @returns {Promise<{payload:object, entidadeAtiva:number, claims:object}|null>}
 */
async function resolverContextoEntidade(req, res, permissao) {
  const accessToken = lerAccessTokenDoRequest(req);
  const payload = decodificarAccessToken(accessToken);
  if (!payload || !payload.sub) {
    res.status(401).json({ erro: 'NAO_AUTENTICADO' });
    return null;
  }
  const entidadeAtiva = payload.entidade_ativa ? Number(payload.entidade_ativa) : null;
  if (!entidadeAtiva) {
    res.status(400).json({ erro: 'ENTIDADE_NAO_SELECIONADA' });
    return null;
  }
  const permsEntidade = await obterPermissoesEfetivasPorEntidade(payload.sub, entidadeAtiva);
  if (!permsEntidade.has(permissao)) {
    res.status(403).json({ erro: 'PERMISSAO_NEGADA' });
    return null;
  }
  const claims = { usuarioId: payload.sub, empresaAtiva: entidadeAtiva, escopo: [entidadeAtiva] };
  return { payload, entidadeAtiva, claims };
}

/**
 * Busca o mapa de áreas por entregador (view `hub_areas_por_entregador`,
 * migration 0024) só para os ids informados — nunca a view inteira.
 * @param {number[]} entregadorIds
 * @param {object} claims
 * @returns {Promise<Map<number, Array<{subpraca:string, dataMaisRecente:string}>>>}
 */
async function buscarAreasPorEntregador(entregadorIds, claims) {
  if (!entregadorIds || entregadorIds.length === 0) return new Map();
  // Em lotes: o PostgREST ecoa a query no header `Content-Location` da resposta
  // e o fetch do Node recusa header > 16 KB (UND_ERR_HEADERS_OVERFLOW). Com
  // todos os ids da empresa numa URL só, a lista quebrou em 2026-11-30 aos 2.209.
  const linhas = await buscarEmLotes(
    'hub_areas_por_entregador?select=entregador_id,subpraca,data_mais_recente',
    entregadorIds,
    { campoId: 'entregador_id', tamanhoLote: 500, fetcher: (url) => hubPostgrestRequest(url, 'GET', null, claims) }
  );
  return agruparAreasPorEntregador(linhas || []);
}

/**
 * `true` se `id` referencia um `Entregador` DENTRO do escopo (`id_empresa`)
 * da entidade ativa do token — mesmo padrão de defesa em profundidade já
 * usado por `buscarDetalheMotorista`/`PATCH /:id` (filtro explícito por
 * `id_empresa`, complementar à RLS). Usado por `/:id/sugestoes` e
 * `/contas-elegiveis` (via `entregadorId`) para produzir `404` ANTES de
 * chamar o RPC de similaridade/busca — dec-038 (FASE 5).
 * @param {number} id
 * @param {number} entidadeAtiva
 * @param {object} claims
 * @returns {Promise<boolean>}
 */
async function entregadorExisteNoEscopo(id, entidadeAtiva, claims) {
  const linhas = await hubPostgrestRequest(
    `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id`,
    'GET', null, claims
  );
  return !!(linhas && linhas.length > 0);
}

/**
 * `true` se a entidade ativa (`id_empresa`) pertence ao grupo elegível para
 * vínculo (`EmpresaGrupoMovee`, migration 0022 — allowlist global, sem RLS,
 * `GRANT SELECT ... TO authenticated`). Query direta e barata (chave
 * primária), resolvida ANTES do RPC para poder responder `entidadeElegivel:
 * false` sem executar `hub_motoristas_candidatos`/`hub_motoristas_busca`
 * (FR-011, dec-038 — distinção entre "0 linhas porque não-elegível" e "0
 * linhas porque não há candidatos" fica explícita no backend, não inferida
 * do resultado vazio do RPC).
 * @param {number} entidadeAtiva
 * @param {object} claims
 * @returns {Promise<boolean>}
 */
async function entidadeEhElegivel(entidadeAtiva, claims) {
  const linhas = await hubPostgrestRequest(
    `EmpresaGrupoMovee?id_empresa=eq.${entidadeAtiva}&select=id_empresa`,
    'GET', null, claims
  );
  return !!(linhas && linhas.length > 0);
}

// ────────────────────────────────────────────────────────────────────────────
// GET /motoristas — lista paginada (task 3.1)
// ────────────────────────────────────────────────────────────────────────────

router.get('/', requirePermission('motoristas.listar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.listar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    const { nome, area } = req.query;
    const ativoQuery = req.query.ativo;
    const comVinculoQuery = req.query.comVinculo;
    const { page, pageSize } = parsePaginacao(req.query);

    // 1. filtros baratos/exatos empurrados ao PostgREST (sempre escopado por
    // id_empresa — Princípio II).
    const filtros = [`id_empresa=eq.${entidadeAtiva}`];
    if (ativoQuery === 'true' || ativoQuery === 'false') {
      filtros.push(`ativo=eq.${ativoQuery}`);
    }
    if (comVinculoQuery === 'true') {
      filtros.push('motorista_id=not.is.null');
    } else if (comVinculoQuery === 'false') {
      filtros.push('motorista_id=is.null');
    }
    filtros.push('order=nome.asc');
    // FASE 4 (task 4.1.1): id_externo (uuid) exposto como `idExterno` nos
    // DTOs de listagem (FR-016).
    filtros.push('select=id,nome,ativo,motorista_id,id_externo');

    const candidatos = await hubPostgrestRequest(
      `Entregador?${filtros.join('&')}`,
      'GET', null, claims
    );
    const linhas = candidatos || [];

    // 3.1.3 — estado vazio: nunca erro.
    if (linhas.length === 0) {
      return res.status(200).json({ items: [], total: 0, page, pageSize });
    }

    // 2. mapa de áreas SÓ para os candidatos já filtrados por escopo.
    const areasMap = await buscarAreasPorEntregador(linhas.map((r) => r.id), claims);

    // 3. filtro de nome/área em JS (tolerante a acento/caixa).
    const filtrados = linhas.filter((row) => {
      const areasDoRow = areasMap.get(row.id) || [];
      return nomeCasa(nome, row.nome) && areaCasa(area, areasDoRow);
    });

    // 3b. ordenação (rodada 16) — sobre o conjunto JÁ filtrado e ANTES de
    // paginar: ordenar depois do `slice` ordenaria só a página, e "o primeiro
    // nome" seria o primeiro dos 20 visíveis.
    const ordem = parseOrdenacao(req.query, ORDENAVEIS_MOTORISTAS, { coluna: 'nome', direcao: 'asc' });
    const fator = ordem.direcao === 'asc' ? 1 : -1;
    filtrados.sort((a, b) => compararMotorista(a, b, areasMap, ordem.coluna) * fator);

    // 4. paginação em JS, após todos os filtros.
    const total = filtrados.length;
    const inicio = (page - 1) * pageSize;
    const pagina = filtrados.slice(inicio, inicio + pageSize);

    const items = pagina.map((row) => mapMotoristaListItem(row, areasMap.get(row.id) || []));

    return res.status(200).json({ items, total, page, pageSize });
  } catch (e) {
    console.error('[hub-motoristas] erro em GET /motoristas:', e.message, e.cause && (e.cause.code || e.cause.message));
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// GET /motoristas/areas — subpraças distintas visíveis à entidade ativa
// (uiux-hub pós-F4: alimenta o combobox do filtro "Área" da lista, no lugar
// do campo de texto livre). Lê a view `hub_areas_por_entregador` (0024) com
// os claims do usuário — a RLS das tabelas base já limita à empresa do
// escopo (validado em hub-motoristas-integration.sh). DECLARADA ANTES de
// `GET /:id` (mesma restrição de ordem descrita em /contas-elegiveis).
// ────────────────────────────────────────────────────────────────────────────

router.get('/areas', requirePermission('motoristas.listar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.listar');
    if (!ctx) return;
    const { claims } = ctx;

    const linhas = await hubPostgrestRequest(
      'hub_areas_por_entregador?select=subpraca',
      'GET', null, claims
    );
    const distintas = [...new Set((linhas || [])
      .map((row) => row && row.subpraca)
      .filter((s) => typeof s === 'string' && s.trim() !== ''))];
    distintas.sort((a, b) => a.localeCompare(b, 'pt-BR'));

    return res.status(200).json({ areas: distintas });
  } catch (e) {
    console.error('[hub-motoristas] erro em GET /motoristas/areas:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// GET /motoristas/contas-elegiveis — busca manual de conta de acesso (task 5.2)
//
// DECLARADA ANTES de `GET /:id` deliberadamente: Express casa rotas na ordem
// de registro — se `/:id` viesse primeiro, `/contas-elegiveis` seria
// capturada como `req.params.id = 'contas-elegiveis'` (e falharia em
// `idValido`, nunca alcançando este handler). Mesma restrição vale para
// qualquer rota literal de 1 segmento futura sob `/motoristas/*`.
// ────────────────────────────────────────────────────────────────────────────

router.get('/contas-elegiveis', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    // `entregadorId` obrigatório (contracts/motoristas-api.md §contas-elegiveis)
    // — ancora a checagem de escopo/elegibilidade no mesmo Entregador do
    // fluxo de vínculo. Ausente/malformado -> 422 (erro de parâmetro de
    // requisição, distinto do 404 de "existe mas fora do escopo").
    if (!idValido(req.query.entregadorId)) {
      return res.status(422).json({ erro: 'INVALIDO' });
    }
    const entregadorId = parseInt(req.query.entregadorId, 10);

    // 404 fora do escopo (Decision 11) — mesma regra de `/:id/sugestoes`.
    const existe = await entregadorExisteNoEscopo(entregadorId, entidadeAtiva, claims);
    if (!existe) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    const { page, pageSize, from } = parsePaginacao(req.query);

    // entidadeElegivel=false -> lista vazia sem erro (FR-011), sem chamar o RPC.
    const elegivel = await entidadeEhElegivel(entidadeAtiva, claims);
    if (!elegivel) {
      return res.status(200).json({ items: [], total: 0, page, pageSize, entidadeElegivel: false });
    }

    // `q` abaixo do mínimo (2 chars, dec-038/termoBuscaValido) -> lista vazia
    // sem erro, mesmo padrão de "estado vazio claro" do resto do módulo —
    // evita golpear o RPC com um termo vazio/de 1 caractere antes mesmo de a
    // pessoa usuária terminar de digitar.
    const termoBruto = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!termoBuscaValido(termoBruto)) {
      return res.status(200).json({ items: [], total: 0, page, pageSize, entidadeElegivel: true });
    }

    const { items, total } = await buscarContasElegiveis(entregadorId, termoBruto, pageSize, from, claims);
    return res.status(200).json({ items, total, page, pageSize, entidadeElegivel: true });
  } catch (e) {
    console.error('[hub-motoristas] erro em GET /motoristas/contas-elegiveis:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// GET /motoristas/:id — detalhe com indicadores all-time (task 3.2)
// ────────────────────────────────────────────────────────────────────────────

/**
 * Busca 1 Entregador (escopado por `id_empresa`) + embed `ContaMotorista` +
 * areas + resumo de indicadores all-time e monta o shape de detalhe do
 * contrato (`GET /motoristas/:id`). Extraído para ser reusado por
 * `PATCH /motoristas/:id` (task 4.1 — "Response 200: mesmo shape do
 * detalhe", contracts/motoristas-api.md §PATCH), evitando duplicar as 3
 * queries (Entregador+embed, áreas, resumo) entre os dois handlers.
 * @returns {Promise<object|null>} `null` se `id` fora do escopo/inexistente.
 */
/**
 * FASE 6 (task 6.4) — histórico de atividades correlacionadas por uuid
 * (data-model.md §Entity Atividade, dec-046/dec-048). União read-only de 3
 * fontes:
 *   - FaturamentoLancamento/PerformanceTurno: já correlacionadas por
 *     `entregador_id` (FK física) — escopadas por `id_empresa` (RLS +
 *     filtro explícito, mesmo padrão do resumo all-time).
 *   - EnvioMassa (validação de NF, schema legado espelhado no hub — SEM
 *     RLS, 0006_rls_policies.sql): correlacionada por `entregador_uuid`
 *     (migration 0046) **E** `cnpj_prestador` da conta vinculada (dec-048 —
 *     fecha risco de colisão de uuid entre empresas, já que
 *     `Entregador.id_externo` só é único POR empresa). Sem vínculo
 *     (`contaMotorista` null) não há `cnpj_prestador` para correlacionar —
 *     fonte fica vazia legitimamente (não é erro).
 * Performance (task 6.4.5): 3 contagens exatas (count=exact + range 0-0,
 * índice em coluna de correlação já existe — 0013/0014/0046) para o
 * `total`; cada fonte busca só o topo `offset+limit` (ordenado desc) —
 * nunca a tabela inteira, mesmo sem limite fixo de período/quantidade
 * (FR-022).
 * @param {number} id - Entregador.id
 * @param {string|null} idExterno - Entregador.id_externo (uuid)
 * @param {object|null} contaMotorista - embed já resolvido (cnpj_prestador)
 * @param {number} entidadeAtiva
 * @param {object} claims
 * @param {number} offset
 * @param {number} limit
 * @returns {Promise<{items:object[], total:number, offset:number, limit:number}>}
 */
async function buscarAtividadesMotorista(id, idExterno, contaMotorista, entidadeAtiva, claims, offset, limit) {
  const janela = offset + limit;
  // Guard nas DUAS variáveis interpoladas na URL da EnvioMassa (review-task
  // de fechamento, finding #3): sem `idExterno` o filtro viraria
  // `entregador_uuid=eq.null` — sintaxe inválida para o tipo uuid no
  // Postgres, derrubando o GET /:id inteiro com 500. Entregador com
  // `id_externo` nulo é raro (backfill da 0010), mas o gate correto é nas
  // duas pontas da correlação (uuid E cnpj), não só no cnpj.
  const cnpjPrestadorVinculo = idExterno
    ? (contaMotorista && contaMotorista.cnpj_prestador)
    : null;

  const faturCount = await hubPostgrestRequest(
    `FaturamentoLancamento?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id`,
    'GET', null, claims, { count: true, range: { from: 0, to: 0 } }
  );
  const perfCount = await hubPostgrestRequest(
    `PerformanceTurno?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id`,
    'GET', null, claims, { count: true, range: { from: 0, to: 0 } }
  );
  const validCount = cnpjPrestadorVinculo
    ? await hubPostgrestRequest(
      `EnvioMassa?entregador_uuid=eq.${encodeURIComponent(idExterno)}`
      + `&${cnpjEnvioMassaFilter(cnpjPrestadorVinculo)}&select=id`,
      'GET', null, claims, { count: true, range: { from: 0, to: 0 } }
    )
    : { total: 0 };

  const total = (faturCount.total || 0) + (perfCount.total || 0) + (validCount.total || 0);

  if (janela <= 0) {
    return montarAtividades([], [], [], total, offset, limit);
  }

  const faturRows = await hubPostgrestRequest(
    `FaturamentoLancamento?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
    + `&select=data_referencia,descricao,valor&order=data_referencia.desc&limit=${janela}`,
    'GET', null, claims
  );
  const perfRows = await hubPostgrestRequest(
    `PerformanceTurno?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
    + `&select=data_periodo,periodo,subpraca:subpraca_efetiva&order=data_periodo.desc&limit=${janela}`,
    'GET', null, claims
  );
  const validRows = cnpjPrestadorVinculo
    ? await hubPostgrestRequest(
      `EnvioMassa?entregador_uuid=eq.${encodeURIComponent(idExterno)}`
      + `&${cnpjEnvioMassaFilter(cnpjPrestadorVinculo)}`
      + `&select=data_emissao,criado_em:created_at,numnota,valor&order=created_at.desc&limit=${janela}`,
      'GET', null, claims
    )
    : [];

  return montarAtividades(faturRows || [], perfRows || [], validRows || [], total, offset, limit);
}

// FASE 7 (task 7.1.3, contracts/hub-motoristas-detalhe.md) — deriva se o
// vínculo ATUAL do Entregador foi criado pelo hook automático (FR-009,
// lib/hub-motorista-vinculo-automatico.js) ou pelo backfill retroativo
// (FR-012, scripts/backfill-vinculo-motorista.js) — ambos os callers gravam
// a MESMA ação de auditoria `motorista.vinculado_automaticamente` (única
// origem da lógica, ver cabeçalho daquele arquivo) — vs. vínculo manual via
// `POST /:id/vinculo` (`motorista.vinculado`). Sem coluna dedicada: a
// decisão foi derivar da trilha de auditoria, que já MUST existir para as
// duas ações (FR-018/FR-024, Auditoria é imutável). O vínculo manual sempre
// SUBSTITUI o automático em uma única ação (comentário acima do handler de
// `POST /:id/vinculo`), então o evento mais recente entre as duas ações
// reflete o vínculo atual.
async function vinculoAtualEhAutomatico(entregadorId, claims) {
  const linhas = await hubPostgrestRequest(
    `Auditoria?recurso=eq.Entregador&recurso_id=eq.${entregadorId}`
    + '&acao=in.(motorista.vinculado,motorista.vinculado_automaticamente)'
    + '&select=acao&order=criado_em.desc&limit=1',
    'GET', null, claims
  );
  return !!(linhas && linhas[0] && linhas[0].acao === 'motorista.vinculado_automaticamente');
}

async function buscarDetalheMotorista(id, entidadeAtiva, claims, atividadesOpts) {
  // 404 se fora do escopo do token: filtro explícito por id_empresa (defesa
  // em profundidade — RLS já nega a linha via escopo). Embed nativo do
  // PostgREST via FK física Entregador.motorista_id -> ContaMotorista(id)
  // (migration 0021) — confirmado empiricamente no teste de integração.
  // FASE 4 (task 4.1.2): id_externo (uuid) exposto como `idExterno` no
  // detalhe (FR-016). FASE 5 (task 5.5): `ContaMotorista.ativo` incluído no
  // embed — aditivo, campo já existente desde 0021_conta_motorista.sql —
  // para a UI de "Ativar/Desativar credencial" (routes/hub-motoristas.js
  // §PATCH /:id/credencial) refletir o estado REAL da credencial em vez de
  // adivinhar/assumir um default no cliente. FASE 5 (task 5.4):
  // `dados_entrego_json`/`dados_entrego_enriquecidos_em` (migration 0057)
  // incluídos aqui — a filtragem RBAC de campo acontece DEPOIS, em
  // mapEntregoEnriquecimento (lib/hub-motoristas-dto.js), nunca empurrada ao
  // PostgREST (a linha inteira já está confinada por RLS/id_empresa).
  const linhas = await hubPostgrestRequest(
    `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
    + '&select=id,nome,ativo,nome_editado_manualmente,motorista_id,id_externo,'
    + 'dados_entrego_json,dados_entrego_enriquecidos_em,'
    + 'ContaMotorista(id,nome,cnpj_prestador,ativo)',
    'GET', null, claims
  );
  if (!linhas || linhas.length === 0) return null;
  const row = linhas[0];
  // PostgREST embed 1:1 via FK única pode devolver objeto único ou array
  // de 1 elemento dependendo da versão/config — normaliza para objeto.
  if (Array.isArray(row.ContaMotorista)) {
    row.ContaMotorista = row.ContaMotorista[0] || null;
  }

  // Entregador sem histórico de importação: `areas`/`resumo` zerados, sem
  // erro (as queries abaixo naturalmente retornam vazio/0).
  const areasMap = await buscarAreasPorEntregador([id], claims);
  const areas = areasMap.get(id) || [];

  // Resumo de indicadores all-time (data-model.md §Resumo de indicadores):
  // 1 query por tabela, combinando count=exact (header Content-Range) com
  // a linha mais recente (order+limit via range 0-0) — nenhuma linha de
  // fato crua além da 1 necessária para `dataMaisRecente`.
  const fatur = await hubPostgrestRequest(
    `FaturamentoLancamento?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
    + '&select=data_referencia&order=data_referencia.desc',
    'GET', null, claims,
    { count: true, range: { from: 0, to: 0 } }
  );
  const perf = await hubPostgrestRequest(
    `PerformanceTurno?entregador_id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
    + '&select=data_periodo&order=data_periodo.desc',
    'GET', null, claims,
    { count: true, range: { from: 0, to: 0 } }
  );

  const dataFatur = fatur.data && fatur.data[0] ? fatur.data[0].data_referencia : null;
  const dataPerf = perf.data && perf.data[0] ? perf.data[0].data_periodo : null;
  let dataMaisRecente = null;
  if (dataFatur && dataPerf) {
    dataMaisRecente = dataFatur >= dataPerf ? dataFatur : dataPerf;
  } else {
    dataMaisRecente = dataFatur || dataPerf || null;
  }

  const resumo = {
    totalFaturamento: fatur.total || 0,
    totalPerformance: perf.total || 0,
    dataMaisRecente,
  };

  // FASE 6 (task 6.4) — seção "Atividades". `atividadesOpts` é opcional
  // (PATCH /:id reusa esta função e não precisa da janela paginada — mesmo
  // padrão de reuso já documentado no cabeçalho desta função); default
  // offset=0/limit=20 quando ausente.
  const { offset: atividadesOffset, limit: atividadesLimit } = atividadesOpts || { offset: 0, limit: 20 };
  const atividades = await buscarAtividadesMotorista(
    id, row.id_externo, row.ContaMotorista, entidadeAtiva, claims, atividadesOffset, atividadesLimit
  );

  // hub-motorista-360 FASE 5 (task 5.4.1, contracts/hub-motoristas-detalhe.md
  // §RBAC de campo) — união FLAT de permissões (mesmo helper usado por
  // middleware/hub-require-permission.js, contrato explícito da tarefa),
  // não a variante por-entidade: mantém paridade com o gate de rota
  // (`motoristas.consultar`, também flat).
  const temPermissaoDadosSensiveis = claims && claims.usuarioId
    ? (await obterPermissoesEfetivas(claims.usuarioId)).has('motoristas.dados_sensiveis')
    : false;

  // FASE 7 (task 7.1.3) — só faz sentido consultar a trilha quando HÁ
  // vínculo (sem ContaMotorista, é trivialmente "não automático").
  const vinculoCredencialAutomatico = row.ContaMotorista
    ? await vinculoAtualEhAutomatico(id, claims)
    : false;

  const detalhe = mapMotoristaDetalhe(
    row, areas, resumo, atividades, temPermissaoDadosSensiveis, vinculoCredencialAutomatico
  );

  // Auditoria de leitura (FR-018, task 5.5.1) — só quando a resposta de fato
  // INCLUI campo sensível (entregoEnriquecimento não-nulo E permissão
  // presente); ver detalhe da regra em mapEntregoEnriquecimento. Um motorista
  // nunca enriquecido não gera evento mesmo para quem tem a permissão — não
  // há dado sensível nenhum na resposta para auditar.
  if (temPermissaoDadosSensiveis && detalhe.entregoEnriquecimento) {
    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: claims.usuarioId,
      acao: 'motorista.dados_sensiveis_visualizados',
      recurso: 'Entregador',
      recursoId: id,
      claims,
    });
  }

  return detalhe;
}

router.get('/:id', requirePermission('motoristas.consultar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.consultar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);
    const atividadesOpts = parsePaginacaoAtividades(req.query);

    const detalhe = await buscarDetalheMotorista(id, entidadeAtiva, claims, atividadesOpts);
    if (!detalhe) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    return res.status(200).json(detalhe);
  } catch (e) {
    console.error('[hub-motoristas] erro em GET /motoristas/:id:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// GET /motoristas/:id/sugestoes — candidatos por semelhança de nome (task 5.1)
// ────────────────────────────────────────────────────────────────────────────

router.get('/:id/sugestoes', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    // 404 fora do escopo (Decision 11) — Entregador já vinculado TAMBÉM
    // responde normalmente aqui (permite trocar — FR-013); não há checagem
    // de "já vinculado" nesta rota.
    const existe = await entregadorExisteNoEscopo(id, entidadeAtiva, claims);
    if (!existe) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    // entidadeElegivel=false -> items:[] sem erro (FR-011), sem chamar o RPC.
    const elegivel = await entidadeEhElegivel(entidadeAtiva, claims);
    if (!elegivel) {
      return res.status(200).json({ items: [], entidadeElegivel: false });
    }

    // RPC hub_motoristas_candidatos já resolve corte top-10 + limiar 0.3
    // (migration 0023, Decision 10) — este handler nunca reimplementa a
    // lógica de similaridade.
    const items = await buscarCandidatos(id, claims);
    return res.status(200).json({ items, entidadeElegivel: true });
  } catch (e) {
    console.error('[hub-motoristas] erro em GET /motoristas/:id/sugestoes:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas — cadastro manual com uuid obrigatório (task 4.2)
//
// Allowlist estrita do corpo (mandato S2 — BOPLA/mass assignment):
// `lib/hub-motoristas-dto.js#validarCriacaoMotorista` só lê `nome` +
// `idExterno` do corpo cru — qualquer outra chave (`ativo`, `motoristaId`,
// `id`, `idEmpresa`, etc.) nunca é lida, nunca chega ao PostgREST.
// `id_empresa` é SEMPRE resolvido do contexto do token
// (`resolverContextoEntidade`), nunca do corpo (Princípio II). Sem
// verificação de duplicidade PRÉVIA por SELECT: a UNIQUE (id_empresa,
// id_externo) do banco (migration 0010) é a fonte de verdade — a violação é
// mapeada para 409 amigável DEPOIS do INSERT (mesmo padrão de defesa em
// profundidade de `POST /:id/vinculo` acima, evita corrida entre o
// pre-check e o INSERT). FR-012..FR-014.
// ────────────────────────────────────────────────────────────────────────────

router.post('/', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    const validado = validarCriacaoMotorista(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: validado.erro });
    }
    const { nome, idExterno } = validado;

    let criados;
    try {
      criados = await hubPostgrestRequest(
        'Entregador', 'POST',
        { nome, id_externo: idExterno, id_empresa: entidadeAtiva, ativo: true },
        claims
      );
    } catch (e) {
      // Violação de UNIQUE (id_empresa, id_externo) -> 409 amigável
      // (contracts/api-motorista-canonico.md §POST /motoristas). PostgREST
      // já mapeia unique_violation (23505) para HTTP 409 nativamente —
      // mesmo padrão de POST /usuarios (routes/hub-usuarios.js).
      if (e && e.status === 409) {
        return res.status(409).json({ erro: 'uuid_duplicado' });
      }
      throw e;
    }
    const novo = criados && criados[0];
    if (!novo) {
      return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
    }

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.criado',
      recurso: 'Entregador',
      recursoId: novo.id,
      detalhes: { idExterno },
      claims,
    });

    return res.status(201).json({
      id: novo.id,
      idExterno: novo.id_externo,
      nome: novo.nome,
      ativo: novo.ativo,
    });
  } catch (e) {
    console.error('[hub-motoristas] erro em POST /motoristas:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// PATCH /motoristas/:id — editar nome/situação com allowlist estrita (task 4.1)
// ────────────────────────────────────────────────────────────────────────────

router.patch('/:id', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    // Allowlist estrita — só `nome`/`ativo` do corpo cru chegam ao PostgREST
    // (guarda anti mass-assignment/BOPLA, research.md Decision 12).
    const validado = validarPatchMotorista(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: 'INVALIDO' });
    }

    // 404 fora do escopo ANTES do PATCH — filtro explícito por id_empresa
    // (defesa em profundidade, mesmo padrão de GET /:id); evita um PATCH
    // "no-op" silencioso contra 0 linhas de outro tenant.
    const existente = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!existente || existente.length === 0) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    // O e-mail mora na "ContaMotorista" (0096), não no "Entregador": sem conta
    // vinculada não há onde gravar. Recusar com motivo é melhor que aceitar e
    // perder o dado em silêncio — quem edita precisa saber que falta vincular.
    const temEmailNoPatch = validado.patchConta && Object.keys(validado.patchConta).length > 0;
    const contaMotoristaId = existente[0].motorista_id;
    if (temEmailNoPatch && !contaMotoristaId) {
      return res.status(409).json({ erro: 'SEM_CONTA_VINCULADA', motivo: 'email' });
    }

    // Único UPDATE (nome/ativo/nome_editado_manualmente juntos, FR-004) —
    // nunca toca FaturamentoLancamento/PerformanceTurno.
    if (Object.keys(validado.patch).length > 0) {
      await hubPostgrestRequest(
        `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`,
        'PATCH', validado.patch, claims,
        { returnMinimal: true }
      );
    }

    // O e-mail grava com `email_origem='hub'`: a partir daqui o gatilho da 0096
    // impede que o enriquecimento da EntreGô o sobrescreva.
    if (temEmailNoPatch) {
      await hubPostgrestRequest(
        `ContaMotorista?id=eq.${contaMotoristaId}`,
        'PATCH', validado.patchConta, claims,
        { returnMinimal: true }
      );
    }

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.editado',
      recurso: 'Entregador',
      recursoId: id,
      detalhes: { camposAlterados: validado.camposAlterados },
      claims,
    });

    const detalhe = await buscarDetalheMotorista(id, entidadeAtiva, claims);
    if (!detalhe) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    return res.status(200).json(detalhe);
  } catch (e) {
    console.error('[hub-motoristas] erro em PATCH /motoristas/:id:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas/:id/entrego-enriquecimento — aciona a busca sob demanda na
// EntreGô (hub-motorista-360 FASE 5, task 5.1, FR-005,
// contracts/entrego-enriquecimento.md §1). Só GRAVA o pedido pendente
// (`dados_entrego_solicitado_em`) e responde 202 — o processamento real é
// assíncrono, feito pelo worker de infra/robo-entrego/ (task 5.3) via a fila
// de routes/hub-robo-entrego.js (task 5.2, research.md Decision 7).
// ────────────────────────────────────────────────────────────────────────────

router.post(
  '/:id/entrego-enriquecimento',
  entregoEnriquecimentoRateLimiter,
  requirePermission('motoristas.editar'),
  async (req, res) => {
    try {
      const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
      if (!ctx) return;
      const { entidadeAtiva, claims } = ctx;

      if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
      const id = parseInt(req.params.id, 10);

      const linhas = await hubPostgrestRequest(
        `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`
        + '&select=id,id_externo,dados_entrego_solicitado_em',
        'GET', null, claims
      );
      if (!linhas || linhas.length === 0) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
      const entregador = linhas[0];

      // FR-006/Decision 9 — sem id_externo não há como localizar o motorista
      // na EntreGô (User Story 2, cenário 3).
      if (!entregador.id_externo) {
        return res.status(409).json({ erro: 'SEM_IDENTIFICADOR_ENTREGO' });
      }
      // Dedup por motorista (FR-005) — distinto do rate limit acima (que
      // limita RAJADA por gestor); este 429 impede um SEGUNDO pedido para o
      // MESMO motorista enquanto o primeiro segue pendente.
      if (entregador.dados_entrego_solicitado_em) {
        return res.status(429).json({ erro: 'JA_PENDENTE' });
      }

      // contracts/entrego-desfecho.md §Prioridade do pedido manual — marca a
      // origem manual para o GET /motoristas-para-enriquecer priorizar este
      // pedido; escopo multi-tenant continua 100% via entidadeAtiva/claims
      // (resolverContextoEntidade acima), nenhuma mudança de auth. O PATCH do
      // robô (hub-robo-entrego.js) zera esta flag nos dois ramos ao atender
      // o pedido, então nunca fica marcado "manual" indefinidamente.
      await hubPostgrestRequest(
        `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`,
        'PATCH', {
          dados_entrego_solicitado_em: new Date().toISOString(),
          dados_entrego_solicitado_manual: true,
        }, claims,
        { returnMinimal: true }
      );

      return res.status(202).json({ status: 'pendente' });
    } catch (e) {
      console.error('[hub-motoristas] erro em POST /motoristas/:id/entrego-enriquecimento:', e.message);
      return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
    }
  }
);

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas/:id/vinculo — criar ou substituir vínculo (task 6.1)
//
// FR-013: se o Entregador já tinha vínculo, substitui em uma única ação —
// nenhuma chamada de desvínculo prévia é exigida (o handler nunca checa o
// motorista_id atual antes de sobrescrever). NUNCA automático — este
// endpoint só é alcançado por ação explícita da pessoa usuária (a
// confirmação humana em si é responsabilidade da UI, FASE 7); o backend
// apenas garante que a operação é idempotente-substitutiva e auditada.
// ────────────────────────────────────────────────────────────────────────────

router.post('/:id/vinculo', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    // Allowlist estrita (Decision 12, mesmo padrão do PATCH) — só
    // `contaMotoristaId` influencia o UPDATE; `origem` é lida só para a
    // auditoria (lib/hub-motoristas-dto.js#validarVinculoBody).
    const validado = validarVinculoBody(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: 'INVALIDO' });
    }
    const { contaMotoristaId, origem } = validado;

    // 404 fora do escopo (Decision 11, mesmo padrão de /sugestoes/PATCH).
    const existe = await entregadorExisteNoEscopo(id, entidadeAtiva, claims);
    if (!existe) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });

    // 422 entidade fora do grupo elegível (FR-010/FR-011 Edge Case) — mesmo
    // que `contaMotoristaId` exista no banco (contracts/motoristas-api.md
    // §POST vinculo).
    const elegivel = await entidadeEhElegivel(entidadeAtiva, claims);
    if (!elegivel) {
      return res.status(422).json({ erro: 'INVALIDO', motivo: 'entidade_fora_do_grupo' });
    }

    // FK: `contaMotoristaId` precisa existir em `ContaMotorista` -> 404
    // (distinto do 409 de conflito abaixo — contrato §POST vinculo, "404 ...
    // OU contaMotoristaId inexistente").
    const contaLinhas = await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}&select=id,nome,cnpj_prestador,ativo`,
      'GET', null, claims
    );
    if (!contaLinhas || contaLinhas.length === 0) {
      return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    }
    const conta = contaLinhas[0];

    // Conflito (FR-012): a conta já vinculada a OUTRO Entregador. Consultado
    // ANTES do UPDATE para poder informar o nome no 409 amigável (contrato
    // — "motivo consultado antes de tentar o UPDATE"). Escopado
    // explicitamente por `id_empresa` (defesa em profundidade, RLS já filtra
    // por escopo) — só enxerga conflito DENTRO do tenant da entidade ativa;
    // um conflito cross-tenant (índice único é GLOBAL sobre `motorista_id`)
    // é pego pelo catch abaixo, sem expor dados de outro tenant.
    const conflitoLinhas = await hubPostgrestRequest(
      `Entregador?motorista_id=eq.${contaMotoristaId}&id=neq.${id}`
      + `&id_empresa=eq.${entidadeAtiva}&select=id,nome`,
      'GET', null, claims
    );
    if (conflitoLinhas && conflitoLinhas.length > 0) {
      return res.status(409).json({
        erro: 'CONFLITO',
        motivo: 'conta_ja_vinculada',
        vinculadaA: { entregadorId: conflitoLinhas[0].id, nome: conflitoLinhas[0].nome },
      });
    }

    try {
      await hubPostgrestRequest(
        `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`,
        'PATCH', { motorista_id: contaMotoristaId }, claims,
        { returnMinimal: true }
      );
    } catch (updateErr) {
      // Defesa em profundidade: violação do índice único não detectada pelo
      // pre-check acima (conflito cross-tenant, invisível pela RLS — o
      // índice único é GLOBAL e a checagem de constraint do Postgres não
      // respeita RLS). Sem visibilidade sobre a linha conflitante
      // (isolamento multi-tenant, Constitution II), o 409 aqui NUNCA expõe
      // entregadorId/nome de outro tenant.
      if (updateErr && updateErr.status === 409) {
        return res.status(409).json({ erro: 'CONFLITO', motivo: 'conta_ja_vinculada' });
      }
      throw updateErr;
    }

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.vinculado',
      recurso: 'Entregador',
      recursoId: id,
      detalhes: { contaMotoristaId, origem },
      claims,
    });

    return res.status(200).json({
      id,
      vinculo: {
        contaMotoristaId: conta.id,
        nome: conta.nome,
        cnpjPrestadorMascarado: mascararCnpj(conta.cnpj_prestador),
        ativo: !!conta.ativo,
      },
    });
  } catch (e) {
    console.error('[hub-motoristas] erro em POST /motoristas/:id/vinculo:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// DELETE /motoristas/:id/vinculo — desfazer vínculo (task 6.2, fecha CHK006)
//
// Semântica idempotente (CHK006 — contracts/motoristas-api.md §DELETE
// vinculo): chamar sobre um Entregador que já está sem vínculo é um no-op
// que retorna `204` sem erro (não `404`) — o estado-alvo do DELETE
// ("Entregador sem vínculo") já está satisfeito, consistente com a
// semântica REST padrão de idempotência (RFC 7231 §4.2.2, chamadas
// repetidas produzem o mesmo efeito). Auditoria `motorista.
// desvinculado` só é registrada quando havia de fato um vínculo antes
// (no-op nunca gera entrada de auditoria vazia).
// ────────────────────────────────────────────────────────────────────────────

router.delete('/:id/vinculo', requirePermission('motoristas.editar'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.editar');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    // 404 fora do escopo — filtro explícito por id_empresa (defesa em
    // profundidade, mesmo padrão de GET/PATCH /:id).
    const linhas = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!linhas || linhas.length === 0) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const contaMotoristaIdAnterior = linhas[0].motorista_id;

    // No-op idempotente (CHK006): já sem vínculo -> 204 direto, sem UPDATE
    // nem auditoria.
    if (contaMotoristaIdAnterior === null || contaMotoristaIdAnterior === undefined) {
      return res.status(204).end();
    }

    await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`,
      'PATCH', { motorista_id: null }, claims,
      { returnMinimal: true }
    );

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.desvinculado',
      recurso: 'Entregador',
      recursoId: id,
      detalhes: { contaMotoristaIdAnterior },
      claims,
    });

    return res.status(204).end();
  } catch (e) {
    console.error('[hub-motoristas] erro em DELETE /motoristas/:id/vinculo:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// Credencial de acesso ao app do motorista (FASE 5 — tasks.md 5.1/5.2/5.3;
// contracts/api-motorista-canonico.md §WS-C Credencial). Todas as rotas
// abaixo exigem `motoristas.credencial` — permissão distinta de
// `motoristas.editar` (seed 0044): gestão de credencial é ação sensível
// (define/reseta segredo de acesso ao app), separada do cadastro/edição
// operacional do Entregador.
// ────────────────────────────────────────────────────────────────────────────

// mandato S3 (research.md) — cost >= 12, LITERAL. NÃO reusar o cost=10 do
// legado de `Usuario`/`Motorista` (bcrypt mais barato, aceitável em 2020,
// insuficiente para hardware atual).
const CREDENCIAL_BCRYPT_COST = 12;

// CHK011/tasks.md 5.2.2 — MESMO valor do fluxo legado `recuperar-senha`/
// `redefinir-senha` (routes/hub-auth.js#RECUPERACAO_TOKEN_TTL_MS = 1 hora).
// Documentado aqui em vez de importado: os dois arquivos mantêm cada um sua
// própria cópia de constantes pequenas (mesmo padrão de duplicação
// deliberada descrito no cabeçalho deste arquivo) — o valor precisa
// permanecer IDÊNTICO por decisão de produto (espelhar o legado), não por
// acoplamento de código.
const CREDENCIAL_TOKEN_RESET_TTL_MS = 60 * 60 * 1000; // 1 hora

/**
 * SHA-256 hex do token bruto de reset de senha — NUNCA persiste o token em
 * claro (mesmo padrão de `hashToken()` em routes/hub-auth.js).
 * @param {string} tokenBruto
 * @returns {string}
 */
function hashTokenResetCredencial(tokenBruto) {
  return crypto.createHash('sha256').update(tokenBruto).digest('hex');
}

/**
 * 256 bits de entropia via `crypto.randomBytes` (NUNCA `Math.random()`/uuid
 * v4 para segredo criptográfico) — mesmo padrão de `gerarTokenBruto()` em
 * routes/hub-auth.js.
 * @returns {string}
 */
function gerarTokenResetCredencial() {
  return crypto.randomBytes(32).toString('hex');
}

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas/:id/credencial — criar credencial (task 5.1)
// ────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────
// Sincronia com a tabela LEGADA (`Motorista`) — migration 0123.
//
// O login do app motorista ainda autentica contra `Motorista` (o gate
// `HUB_MOTORISTA_LOGIN_CONTA_ATIVA` está desligado em produção). Quem mantém
// `ContaMotorista` e `Motorista` em sincronia é o BANCO (gatilhos da 0123):
// senha, ativo, nome e CNPJ da conta chegam ao legado na MESMA transação, e a
// linha legada é criada quando falta (só com senha e CNPJ do grupo Movee).
// Por isso as rotas abaixo escrevem SÓ na conta — o antigo espelho por HTTP
// (PATCH que afetava 0 linhas e devolvia "ok") foi removido.
//
// ⚠️ Para o gatilho reconhecer o CNPJ como Movee, o VÍNCULO Entregador→conta
// tem de existir ANTES de a senha ser gravada (o G3 da 0123 cria a linha
// legada no vínculo; o G2, na senha). Daí a ordem em POST /:id/credencial.
// ─────────────────────────────────────────────────────────────────────────

/**
 * Gate Movee das rotas de credencial: a credencial do app é exclusiva do grupo
 * Movee (`EmpresaGrupoMovee`). Responde 422 e devolve `true` quando a entidade
 * ativa está fora do grupo — o chamador faz `return`.
 */
async function recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res) {
  if (await entidadeEhElegivel(entidadeAtiva, claims)) return false;
  res.status(422).json({ erro: 'INVALIDO', motivo: 'entidade_fora_do_grupo' });
  return true;
}

router.post('/:id/credencial', requirePermission('motoristas.credencial'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.credencial');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    // Allowlist estrita (5.1.2, mandato S2) — só `cnpjPrestador`/`senhaInicial`
    // influenciam esta rota; `ativo` (ou qualquer outra chave) do corpo é
    // ignorado, nunca lido.
    const validado = validarCriacaoCredencialBody(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: validado.erro });
    }
    const { cnpjPrestador, senhaInicial } = validado;

    if (await recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res)) return;

    // 1. 404 fora do escopo — filtro explícito por id_empresa (defesa em
    // profundidade, mesmo padrão de GET/PATCH /:id).
    const entregadorLinhas = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,nome,motorista_id`,
      'GET', null, claims
    );
    if (!entregadorLinhas || entregadorLinhas.length === 0) {
      return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    }
    const entregador = entregadorLinhas[0];

    // 2. já tem credencial (ContaMotorista.senha IS NOT NULL) vinculada a
    // ESTE Entregador -> 409.
    if (entregador.motorista_id) {
      const vinculadaAtual = await hubPostgrestRequest(
        `ContaMotorista?id=eq.${entregador.motorista_id}&select=id,senha`,
        'GET', null, claims
      );
      if (vinculadaAtual && vinculadaAtual[0] && vinculadaAtual[0].senha) {
        return res.status(409).json({ erro: 'credencial_existente' });
      }
    }

    // 3. ContaMotorista por cnpj_prestador informado. `ContaMotorista` é GLOBAL
    // (sem id_empresa nem RLS): a conta pode ser de outra entidade ou já ter
    // senha (o motorista a criou pelo app). Esta rota CRIA credencial, nunca
    // sobrescreve uma existente -> 409 `credencial_existente`.
    const contasPorCnpj = await hubPostgrestRequest(
      `ContaMotorista?cnpj_prestador=eq.${encodeURIComponent(cnpjPrestador)}&select=id,nome,senha,ativo`,
      'GET', null, claims
    );
    const contaExistente = contasPorCnpj && contasPorCnpj[0];
    if (contaExistente) {
      if (contaExistente.senha) {
        return res.status(409).json({ erro: 'credencial_existente' });
      }
      const vinculoOutro = await hubPostgrestRequest(
        `Entregador?motorista_id=eq.${contaExistente.id}&id=neq.${id}`
        + `&id_empresa=eq.${entidadeAtiva}&select=id`,
        'GET', null, claims
      );
      if (vinculoOutro && vinculoOutro.length > 0) {
        return res.status(409).json({ erro: 'credencial_existente' });
      }
    } else {
      // Sem conta, mas o motorista pode já ter senha NO LEGADO (se cadastrou
      // pelo app): a conta nova adotaria essa senha (G1 da 0123) e este POST a
      // sobrescreveria. Mesma recusa.
      const legado = await hubPostgrestRequest(
        `Motorista?cnpj_prestador=eq.${encodeURIComponent(cnpjPrestador)}&select=senha`,
        'GET', null, claims
      );
      if (legado && legado[0] && legado[0].senha) {
        return res.status(409).json({ erro: 'credencial_existente' });
      }
    }

    // 4. senha em claro: do body se veio válida (validada acima, >=8
    // chars), senão gerada (alta entropia, ~12 chars via base64url de 9
    // bytes aleatórios).
    let senhaGerada = false;
    let senhaEmClaro = senhaInicial;
    if (!senhaEmClaro) {
      senhaEmClaro = crypto.randomBytes(9).toString('base64url');
      senhaGerada = true;
    }

    // 5. bcrypt cost >= 12 (mandato S3).
    const hash = await bcrypt.hash(senhaEmClaro, CREDENCIAL_BCRYPT_COST);

    // 6. a conta existe (reaproveita o cadastro) ou nasce SEM senha.
    let conta = contaExistente;
    if (!conta) {
      const criados = await hubPostgrestRequest(
        'ContaMotorista', 'POST',
        { cnpj_prestador: cnpjPrestador, nome: entregador.nome, ativo: true },
        claims
      );
      conta = criados && criados[0];
      if (!conta) return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
    }

    // 7. VÍNCULO ANTES DA SENHA. O índice único global
    // `idx_entregador_motorista_id_unico` aborta aqui se a conta já pertence a
    // um Entregador que a RLS esconde (outra entidade) — e nenhuma senha foi
    // gravada ainda. E o gatilho da 0123 só reconhece o CNPJ como Movee com o
    // vínculo feito.
    if (entregador.motorista_id !== conta.id) {
      try {
        await hubPostgrestRequest(
          `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}`, 'PATCH', { motorista_id: conta.id }, claims,
          { returnMinimal: true }
        );
      } catch (e) {
        if (e && e.status === 409) return res.status(409).json({ erro: 'credencial_existente' });
        throw e;
      }
    }

    // 8. a senha, por último. O gatilho G2 da 0123 a leva ao legado (criando a
    // linha, se for o caso) na mesma transação.
    await hubPostgrestRequest(
      `ContaMotorista?id=eq.${conta.id}`, 'PATCH', { senha: hash }, claims, { returnMinimal: true }
    );

    // 9. auditoria — NUNCA a senha (mandato S4, defesa em profundidade além
    // do scrub automático de lib/hub-auditoria.js).
    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.credencial_criada',
      recurso: 'ContaMotorista',
      recursoId: conta.id,
      detalhes: { contaMotoristaId: conta.id },
      claims,
    });

    // 10. resposta — NUNCA a chave `senha`; `senhaTemporaria` só quando
    // AUTO-gerada (nunca ecoa uma senha que o próprio caller já sabia).
    const resposta = { id: conta.id, cnpjPrestador: mascararCnpj(cnpjPrestador), ativo: conta.ativo !== false };
    if (senhaGerada) {
      resposta.senhaTemporaria = senhaEmClaro;
    }
    return res.status(201).json(resposta);
  } catch (e) {
    console.error('[hub-motoristas] erro em POST /motoristas/:id/credencial:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas/:id/credencial/reset-senha — iniciar reset (task 5.2)
//
// Invalida a senha atual IMEDIATAMENTE (`senha: null`) — próximo login falha
// (mesma semântica de `if (!motorista.senha)` já existente no login legado,
// routes/motorista.js) — e emite um token de definição de nova senha
// (single-use, TTL de 1h, 256 bits — ver constantes acima).
// ────────────────────────────────────────────────────────────────────────────

router.post('/:id/credencial/reset-senha', requirePermission('motoristas.credencial'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.credencial');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    if (await recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res)) return;

    // 404 se fora do escopo OU sem credencial vinculada (motivo mais
    // preciso que 409 aqui: não há nada de "conflito", só nada para
    // resetar).
    const linhas = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!linhas || linhas.length === 0 || !linhas[0].motorista_id) {
      return res.status(404).json({ erro: 'credencial_inexistente' });
    }
    const contaMotoristaId = linhas[0].motorista_id;

    const tokenBruto = gerarTokenResetCredencial();
    const tokenHash = hashTokenResetCredencial(tokenBruto);
    const expira = new Date(Date.now() + CREDENCIAL_TOKEN_RESET_TTL_MS);

    await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}`, 'PATCH',
      { senha: null, token_reset_hash: tokenHash, token_reset_expira: expira.toISOString() },
      claims, { returnMinimal: true }
    );
    // A invalidação chega ao legado pelo gatilho G2 (0123), na mesma transação:
    // sem isso o motorista continuaria entrando com a senha antiga.

    // Auditoria — NUNCA o token (mandato S4).
    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.credencial_reset_iniciado',
      recurso: 'ContaMotorista',
      recursoId: contaMotoristaId,
      detalhes: { contaMotoristaId },
      claims,
    });

    // `tokenDefinicao` devolvido uma ÚNICA vez, diretamente na resposta:
    // diferente do fluxo `recuperar-senha` de Usuario (que "envia" por
    // e-mail mock), não existe canal de e-mail para o motorista — o
    // operador que aciona esta rota repassa o token à pessoa motorista por
    // fora do sistema (WhatsApp/telefone/presencial).
    return res.status(200).json({ ok: true, tokenDefinicao: tokenBruto });
  } catch (e) {
    console.error('[hub-motoristas] erro em POST /motoristas/:id/credencial/reset-senha:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// POST /motoristas/:id/credencial/reset-senha/definir — resgatar o token
// (GAP-FILL, CHK011/tasks.md 5.2.2)
//
// tasks.md 5.2 só descreve a rota que GERA o token de reset
// (`POST .../reset-senha`, acima). Sem um endpoint que CONSOME esse token,
// ele nunca teria semântica testável de expiração/single-use — o próprio
// CHK011 exige TTL + entropia + single-use CONCRETOS e VERIFICÁVEIS por
// teste (não só "documentados"). Esta rota fecha esse gap: consome o
// `tokenDefinicao` devolvido por `.../reset-senha` e define a senha nova.
// Mantida sob o MESMO gate (`motoristas.credencial`) — não abre superfície
// pública nova (só quem já pode gerenciar a credencial do motorista pode
// consumir o token de definição; o motorista em si não chama esta rota do
// hub, só o operador, que repassa a senha definida por fora do sistema —
// mesmo modelo operacional do `tokenDefinicao` acima).
// ────────────────────────────────────────────────────────────────────────────

router.post('/:id/credencial/reset-senha/definir', requirePermission('motoristas.credencial'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.credencial');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    if (await recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res)) return;

    // Allowlist estrita: só `token`/`novaSenha` — validação de FORMATO
    // apenas (a de NEGÓCIO — hash bate? expirou? — é feita abaixo).
    const validado = validarDefinirSenhaCredencialBody(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: validado.erro });
    }
    const { token, novaSenha } = validado;

    const linhas = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!linhas || linhas.length === 0 || !linhas[0].motorista_id) {
      return res.status(404).json({ erro: 'credencial_inexistente' });
    }
    const contaMotoristaId = linhas[0].motorista_id;

    const contas = await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}&select=id,token_reset_hash,token_reset_expira`,
      'GET', null, claims
    );
    const conta = contas && contas[0];

    // token ausente/hash não bate -> 400 (nunca revela QUAL parte falhou —
    // mesmo espírito anti-enumeração do resto do hub).
    if (!conta || !conta.token_reset_hash || hashTokenResetCredencial(token) !== conta.token_reset_hash) {
      return res.status(400).json({ erro: 'token_invalido' });
    }
    // expirado -> 410 (distinto de 400: prova que o token EXISTIU e bateu,
    // só não está mais dentro do TTL).
    if (!conta.token_reset_expira || new Date(conta.token_reset_expira) < new Date()) {
      return res.status(410).json({ erro: 'token_expirado' });
    }

    const hash = await bcrypt.hash(novaSenha, CREDENCIAL_BCRYPT_COST);

    // Single-use: hash/expira zerados no MESMO UPDATE que grava a senha
    // nova — uma segunda tentativa com o mesmo token não encontra mais
    // token_reset_hash para comparar.
    await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}`, 'PATCH',
      { senha: hash, token_reset_hash: null, token_reset_expira: null },
      claims, { returnMinimal: true }
    );
    // A senha nova chega ao legado pelo gatilho G2 (0123) — é ela que devolve o
    // acesso ao app depois do reset.

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.credencial_senha_definida',
      recurso: 'ContaMotorista',
      recursoId: contaMotoristaId,
      detalhes: { contaMotoristaId },
      claims,
    });

    return res.status(200).json({ ok: true });
  } catch (e) {
    console.error('[hub-motoristas] erro em POST /motoristas/:id/credencial/reset-senha/definir:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// PATCH /motoristas/:id/credencial — ativar/desativar (task 5.3)
//
// Independência (FR-015/FR-018, clarify Q3): esta rota SÓ toca
// `ContaMotorista.ativo` — nunca `Entregador.ativo` e vice-versa (PATCH
// /motoristas/:id, acima, só toca `Entregador`). Confirmado por teste
// unitário/integração (tasks.md 5.3.4).
// ────────────────────────────────────────────────────────────────────────────

router.patch('/:id/credencial', requirePermission('motoristas.credencial'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.credencial');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    if (await recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res)) return;

    // Allowlist estrita — só `ativo` (5.3.1).
    const validado = validarPatchCredencialBody(req.body);
    if (!validado.ok) {
      return res.status(422).json({ erro: validado.erro });
    }

    const linhas = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!linhas || linhas.length === 0 || !linhas[0].motorista_id) {
      return res.status(404).json({ erro: 'credencial_inexistente' });
    }
    const contaMotoristaId = linhas[0].motorista_id;

    await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}`, 'PATCH', { ativo: validado.ativo }, claims,
      { returnMinimal: true }
    );

    await registrarAuditoria({
      idEmpresa: entidadeAtiva,
      usuarioId: ctx.payload.sub,
      acao: 'motorista.credencial_situacao_alterada',
      recurso: 'ContaMotorista',
      recursoId: contaMotoristaId,
      detalhes: { ativo: validado.ativo },
      claims,
    });

    return res.status(200).json({ id: contaMotoristaId, ativo: validado.ativo });
  } catch (e) {
    console.error('[hub-motoristas] erro em PATCH /motoristas/:id/credencial:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

// ────────────────────────────────────────────────────────────────────────────
// PATCH /motoristas/:id/credencial/cnpj — trocar o CNPJ da conta vinculada
// (frente motorista-cadastro-hub F3). Substitui a troca do painel legado: a RPC
// `hub_motorista_trocar_cnpj` (0124) migra ContaMotorista, Motorista (gatilhos da
// 0123) e TODOS os movimentos da empresa numa transação, com pré-check de conflito
// antes de escrever. CNPJ novo que já tem conta/Motorista = 409, sem escrita: o
// operador usa "Trocar" (vínculo). Conta bancária PJ é mantida e apenas sinalizada.
// ────────────────────────────────────────────────────────────────────────────

router.patch('/:id/credencial/cnpj', requirePermission('motoristas.credencial'), async (req, res) => {
  try {
    const ctx = await resolverContextoEntidade(req, res, 'motoristas.credencial');
    if (!ctx) return;
    const { entidadeAtiva, claims } = ctx;

    if (!idValido(req.params.id)) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    const id = parseInt(req.params.id, 10);

    const validado = validarTrocaCnpjBody(req.body);
    if (!validado.ok) return res.status(422).json({ erro: validado.erro });

    if (await recusarEntidadeForaDoGrupo(entidadeAtiva, claims, res)) return;

    const vinculo = await hubPostgrestRequest(
      `Entregador?id=eq.${id}&id_empresa=eq.${entidadeAtiva}&select=id,motorista_id`,
      'GET', null, claims
    );
    if (!vinculo || vinculo.length === 0 || !vinculo[0].motorista_id) {
      return res.status(404).json({ erro: 'credencial_inexistente' });
    }
    const contaMotoristaId = vinculo[0].motorista_id;
    const contas = await hubPostgrestRequest(
      `ContaMotorista?id=eq.${contaMotoristaId}&select=cnpj_prestador`, 'GET', null, claims
    );
    const cnpjAntigo = contas && contas[0] && String(contas[0].cnpj_prestador || '');
    if (!cnpjAntigo) return res.status(404).json({ erro: 'credencial_inexistente' });

    const r = await trocarCnpjMotorista(
      (ep, m, b) => hubPostgrestRequest(ep, m, b, claims),
      { cnpjAntigo, cnpjNovo: validado.cnpjPrestador, idEmpresa: entidadeAtiva }
    );
    if (r.conflito) return res.status(409).json({ erro: 'CONFLITO', motivo: 'cnpj_ja_cadastrado' });
    if (r.invalido) return res.status(422).json({ erro: 'cnpj_invalido' });
    if (r.foraDoGrupo) return res.status(422).json({ erro: 'INVALIDO', motivo: 'entidade_fora_do_grupo' });
    if (r.naoEncontrado) return res.status(404).json({ erro: 'NAO_ENCONTRADO' });
    if (!r.ok) throw r.error;

    const out = r.resultado;
    if (!out.inalterado) {
      await registrarAuditoria({
        idEmpresa: entidadeAtiva,
        usuarioId: ctx.payload.sub,
        acao: 'motorista.cnpj_alterado',
        recurso: 'ContaMotorista',
        recursoId: contaMotoristaId,
        detalhes: {
          contaMotoristaId,
          cnpjAnterior: mascararCnpj(cnpjAntigo),
          cnpjNovo: mascararCnpj(validado.cnpjPrestador),
          movimentosMigrados: out.movimentos,
          contaBancariaPjDesatualizada: out.contaBancariaPjDesatualizada === true,
        },
        claims,
      });
    }

    return res.status(200).json({
      id: contaMotoristaId,
      cnpjPrestador: mascararCnpj(validado.cnpjPrestador),
      movimentosMigrados: out.movimentos || 0,
      inalterado: out.inalterado === true,
      contaBancariaPjDesatualizada: out.contaBancariaPjDesatualizada === true,
    });
  } catch (e) {
    console.error('[hub-motoristas] erro em PATCH /motoristas/:id/credencial/cnpj:', e.message);
    return res.status(500).json({ erro: 'ERRO_SERVIDOR' });
  }
});

module.exports = {
  router,
  // exportados para testes unitários
  resolverContextoEntidade,
  idValido,
  ORDENAVEIS_MOTORISTAS,
  compararMotorista,
};
