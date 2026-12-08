/**
 * Testes unitários — hub-fundacoes lib/hub-postgrest-jwt.js (FASE 5, task 5.1.3)
 * Rodam com: node --test tests/hub-postgrest-jwt-unit.test.js
 *
 * DEPARTE deliberadamente da convenção de "cópia local" usada em
 * tests/hub-auth-unit.test.js/hub-rbac-unit.test.js/hub-auditoria-unit.test.js
 * (que evitam `require` de módulos com dependências externas para rodar fora
 * do container Dockerfile.hub): o objetivo central deste arquivo — provar que
 * a pinagem de algoritmo (research.md Decision 12) realmente REJEITA um token
 * assinado com um algoritmo diferente de HS256 — só é verificável contra a
 * biblioteca `jsonwebtoken` real (uma cópia local reimplementaria a própria
 * lib, não o uso que o hub faz dela). `jsonwebtoken` já é dependência
 * declarada em package.json (usada pelo código legado desde antes desta
 * fundação) e sempre presente após `npm install`/build do Dockerfile.hub —
 * mesmo padrão de tests/motorista-integration.test.js.
 *
 * Cobre:
 *   - claims corretos por request: role sempre 'authenticated'; sub/
 *     empresa_ativa/escopo só aparecem quando informados (FASE 3 sem
 *     argumentos vs FASE 5 com claims completas)
 *   - alg-pinning na ASSINATURA: token sempre sai HS256 (header.alg)
 *   - alg-pinning na VERIFICAÇÃO: jwt.verify(token, secret, { algorithms:
 *     ['HS256'] }) aceita um token HS256 legítimo, mas REJEITA um token
 *     assinado com outro algoritmo (HS384) usando o MESMO segredo —
 *     confusão de algoritmo (research.md Decision 12, owasp-security)
 *   - PGRST_JWT_SECRET ausente -> lança (nega-por-padrão em vez de assinar
 *     com segredo vazio/undefined)
 *
 * Ref: research.md Decision 3/12, tasks.md 5.1.1/5.1.2/5.1.3.
 */

'use strict';

const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const SECRET_ORIGINAL = process.env.PGRST_JWT_SECRET;

function comSecret(valor, fn) {
  process.env.PGRST_JWT_SECRET = valor;
  try {
    // Módulo não tem estado próprio (lê process.env a cada chamada) — sem
    // cache exigindo `delete require.cache` entre variações de secret.
    delete require.cache[require.resolve('../lib/hub-postgrest-jwt')];
    const { generateHubPostgrestJWT } = require('../lib/hub-postgrest-jwt');
    return fn(generateHubPostgrestJWT);
  } finally {
    process.env.PGRST_JWT_SECRET = SECRET_ORIGINAL;
    delete require.cache[require.resolve('../lib/hub-postgrest-jwt')];
  }
}

const TEST_SECRET = 'segredo-sintetico-teste-hub-postgrest-jwt-32chars!!';

describe('lib/hub-postgrest-jwt — claims por request (FASE 3 -> FASE 5)', () => {
  test('sem argumentos (FASE 3): payload só tem role=authenticated', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const token = generateHubPostgrestJWT();
      const payload = jwt.decode(token);
      assert.equal(payload.role, 'authenticated');
      assert.equal('sub' in payload, false);
      assert.equal('empresa_ativa' in payload, false);
      assert.equal('escopo' in payload, false);
    });
  });

  test('com claims completas (FASE 5): sub/empresa_ativa/escopo presentes e corretos', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const token = generateHubPostgrestJWT({ usuarioId: 42, empresaAtiva: 920001, escopo: [920001] });
      const payload = jwt.decode(token);
      assert.equal(payload.role, 'authenticated');
      assert.equal(payload.sub, '42'); // sempre String() — Decision 3
      assert.equal(payload.empresa_ativa, 920001);
      assert.deepEqual(payload.escopo, [920001]);
    });
  });

  test('claims parciais (só usuarioId): empresa_ativa/escopo ausentes, não null', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const token = generateHubPostgrestJWT({ usuarioId: 7 });
      const payload = jwt.decode(token);
      assert.equal(payload.sub, '7');
      assert.equal('empresa_ativa' in payload, false);
      assert.equal('escopo' in payload, false);
    });
  });

  test('PGRST_JWT_SECRET ausente -> lança (nega-por-padrão em vez de assinar sem segredo)', () => {
    comSecret('', (generateHubPostgrestJWT) => {
      assert.throws(() => generateHubPostgrestJWT({ usuarioId: 1 }), /PGRST_JWT_SECRET ausente/);
    });
  });

  // F1.3 (pós-review PR #57) — claim interna hub_boot_recovery, usada só
  // por lib/hub-import-processor.js#recuperarImportacoesOrfas.
  test('hubBootRecovery=true -> payload.hub_boot_recovery=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comRecovery = jwt.decode(generateHubPostgrestJWT({ hubBootRecovery: true }));
      assert.equal(comRecovery.hub_boot_recovery, true);
      assert.equal('sub' in comRecovery, false, 'claim de recuperação não deve carregar sub de usuário');
      assert.equal('escopo' in comRecovery, false, 'claim de recuperação não deve carregar escopo de tenant');

      const semRecovery = jwt.decode(generateHubPostgrestJWT({ usuarioId: 1 }));
      assert.equal('hub_boot_recovery' in semRecovery, false, 'requests normais NUNCA devem carregar esta claim');

      const recoveryFalso = jwt.decode(generateHubPostgrestJWT({ hubBootRecovery: false }));
      assert.equal('hub_boot_recovery' in recoveryFalso, false, 'hubBootRecovery:false não deve virar claim (só true habilita)');
    });
  });

  // S5/hub-motoristas (tasks.md 8.2.4, block-004/dec-048) — claim interna
  // origem_importacao, usada só por
  // lib/hub-import-processor.js#upsertEntregadoresDoLote para distinguir a
  // reimportação S4 de um PATCH manual do operador (trigger
  // trg_entregador_protege_nome, migration 0025).
  test('origemImportacao=true -> payload.origem_importacao=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comOrigem = jwt.decode(generateHubPostgrestJWT({ usuarioId: 5, escopo: [5], origemImportacao: true }));
      assert.equal(comOrigem.origem_importacao, true);
      assert.equal(comOrigem.sub, '5', 'claim de origem coexiste com claims normais de usuário (aditiva)');
      assert.deepEqual(comOrigem.escopo, [5]);

      const semOrigem = jwt.decode(generateHubPostgrestJWT({ usuarioId: 1 }));
      assert.equal('origem_importacao' in semOrigem, false, 'requests normais (PATCH manual) NUNCA devem carregar esta claim');

      const origemFalsa = jwt.decode(generateHubPostgrestJWT({ origemImportacao: false }));
      assert.equal('origem_importacao' in origemFalsa, false, 'origemImportacao:false não deve virar claim (só true habilita)');
    });
  });

  // hub-auditoria-admin S9 (tasks.md FASE 3.2/4.5, research.md Decision 2) —
  // claim admin_plataforma, lida por hub_jwt_admin_plataforma() (migration
  // 0035) nas policies RLS de Auditoria/ModuloEntidade/UsuarioEntidade e na
  // RPC hub_papel_permissao_set. Emitida só pelo backend após
  // lib/hub-rbac-cache.js#usuarioEhAdminPlataforma confirmar o vínculo real
  // — NUNCA aceita de input do cliente (menor privilégio, gate owasp).
  test('adminPlataforma=true -> payload.admin_plataforma=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comClaim = jwt.decode(generateHubPostgrestJWT({ usuarioId: 9, empresaAtiva: 9001, escopo: [9001], adminPlataforma: true }));
      assert.equal(comClaim.admin_plataforma, true);
      assert.equal(comClaim.sub, '9', 'claim admin_plataforma coexiste com claims normais de usuário (aditiva)');
      assert.deepEqual(comClaim.escopo, [9001]);

      const semClaim = jwt.decode(generateHubPostgrestJWT({ usuarioId: 1 }));
      assert.equal('admin_plataforma' in semClaim, false, 'requests normais (admin_entidade/operador/leitura) NUNCA devem carregar esta claim');

      const claimFalsa = jwt.decode(generateHubPostgrestJWT({ adminPlataforma: false }));
      assert.equal('admin_plataforma' in claimFalsa, false, 'adminPlataforma:false não deve virar claim (só true habilita)');
    });
  });

  // push-motorista (tasks.md 3.2.1/3.2.2) — claim motorista_cnpj, emitida só
  // por routes/motorista-push.js a partir de req.motorista.cnpjPrestador
  // (identidade do token). hub_jwt_motorista_cnpj() (migration 0061) lê essa
  // claim nas RPCs hub_push_inscricao_registrar/revogar,
  // hub_push_estado_reportar e hub_aviso_para_motorista.
  test('motoristaCnpj presente -> payload.motorista_cnpj; ausente -> claim NUNCA aparece (chamadas do hub)', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comClaim = jwt.decode(generateHubPostgrestJWT({ motoristaCnpj: '22222222000199' }));
      assert.equal(comClaim.motorista_cnpj, '22222222000199');
      assert.equal('sub' in comClaim, false, 'claim de motorista não deve carregar sub de usuário do hub');

      // Chamada originada do hub (usuarioId/empresaAtiva/escopo, sem motoristaCnpj)
      const semClaim = jwt.decode(generateHubPostgrestJWT({ usuarioId: 9, empresaAtiva: 6, escopo: [6] }));
      assert.equal('motorista_cnpj' in semClaim, false, 'chamadas originadas do hub nunca devem carregar motorista_cnpj');

      const claimVazia = jwt.decode(generateHubPostgrestJWT({ motoristaCnpj: '' }));
      assert.equal('motorista_cnpj' in claimVazia, false, 'motoristaCnpj vazio não deve virar claim');
    });
  });

  // push-motorista (tasks.md 3.2.3/5.2.2, mitigação S10 no lado do emissor;
  // plan.md §Project Structure "hub-postgrest-jwt.js (alterar) ...
  // hubPushWorker → hub_push_worker") — hub_push_worker segue o MESMO molde
  // já estabelecido por hubBootRecovery/origemImportacao/adminPlataforma
  // acima: o parâmetro existe na função compartilhada, mas só é setado
  // `true` por código interno confiável (aqui, lib/hub-push-worker.js) —
  // NUNCA a partir de dado de requisição HTTP. A ATUALIZAÇÃO 2026-09-11
  // (FASE 5) corrige a suposição anterior desta suíte (2.3/3.2, escrita
  // antes da FASE 5 ser alcançada) de que a função "não aceitaria o
  // parâmetro" — o desenho real, como os demais claims internos, é aceitar
  // e confiar no chamador ser só lib/hub-push-worker.js (auditável por grep).
  test('hubPushWorker=true -> payload.hub_push_worker=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comClaim = jwt.decode(generateHubPostgrestJWT({ hubPushWorker: true }));
      assert.equal(comClaim.hub_push_worker, true);
      assert.equal('sub' in comClaim, false, 'claim de worker não deve carregar sub de usuário');

      const semClaim = jwt.decode(generateHubPostgrestJWT());
      assert.equal('hub_push_worker' in semClaim, false);

      const claimFalsa = jwt.decode(generateHubPostgrestJWT({ hubPushWorker: false }));
      assert.equal('hub_push_worker' in claimFalsa, false, 'hubPushWorker:false não deve virar claim (só true habilita)');
    });
  });

  test('nenhuma chamada com claims de rota HTTP (sem hubPushWorker explícito) produz a claim hub_push_worker', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const chamadas = [
        generateHubPostgrestJWT({ motoristaCnpj: '22222222000199' }),
        generateHubPostgrestJWT({ usuarioId: 9, empresaAtiva: 6, escopo: [6], adminPlataforma: true }),
        generateHubPostgrestJWT({ usuarioId: 1, origemImportacao: true }),
        generateHubPostgrestJWT(),
      ];
      for (const token of chamadas) {
        const payload = jwt.decode(token);
        assert.equal('hub_push_worker' in payload, false, 'hub_push_worker só pode ser emitida por lib/hub-push-worker.js (FASE 5), nunca por uma rota HTTP');
      }
    });
  });

  // adiantamento-motorista (tasks.md 3.4.1/3.4.2, contracts/sql-rpc.md
  // §Claims) — hub_adiantamento_worker segue o MESMO molde de
  // hub_push_worker acima: parâmetro aceito pela função compartilhada, só
  // setado `true` por lib/adiantamento-worker.js (tick de 60s), nunca a
  // partir de dado de requisição HTTP.
  test('adiantamentoWorker=true -> payload.hub_adiantamento_worker=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comClaim = jwt.decode(generateHubPostgrestJWT({ adiantamentoWorker: true }));
      assert.equal(comClaim.hub_adiantamento_worker, true);
      assert.equal('sub' in comClaim, false, 'claim de worker não deve carregar sub de usuário');

      const semClaim = jwt.decode(generateHubPostgrestJWT());
      assert.equal('hub_adiantamento_worker' in semClaim, false);

      const claimFalsa = jwt.decode(generateHubPostgrestJWT({ adiantamentoWorker: false }));
      assert.equal('hub_adiantamento_worker' in claimFalsa, false, 'adiantamentoWorker:false não deve virar claim (só true habilita)');
    });
  });

  test('token do worker de adiantamento não serve para rota de usuário humano, e vice-versa (3.4.2)', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      // token do worker: só a claim do worker, nada de identidade humana.
      const tokenWorker = jwt.decode(generateHubPostgrestJWT({ adiantamentoWorker: true }));
      assert.equal('motorista_cnpj' in tokenWorker, false, 'token do worker não deve carregar motorista_cnpj');
      assert.equal('sub' in tokenWorker, false, 'token do worker não deve carregar sub (usuário do hub)');
      assert.equal('escopo' in tokenWorker, false, 'token do worker não deve carregar escopo');

      // tokens de rota humana (motorista/hub) nunca carregam a claim do worker.
      const chamadas = [
        generateHubPostgrestJWT({ motoristaCnpj: '22222222000199' }),
        generateHubPostgrestJWT({ usuarioId: 9, empresaAtiva: 6, escopo: [6] }),
        generateHubPostgrestJWT({ hubPushWorker: true }),
        generateHubPostgrestJWT(),
      ];
      for (const token of chamadas) {
        const payload = jwt.decode(token);
        assert.equal('hub_adiantamento_worker' in payload, false, 'hub_adiantamento_worker só pode ser emitida por lib/adiantamento-worker.js, nunca por uma rota HTTP ou outro worker');
      }
    });
  });

  // adiantamento-motorista FASE 8 (tasks.md 8.1.7) — hub_carga_inicial_worker
  // segue o MESMO molde: só scripts/carga-contas-bancarias.js seta `true`.
  test('cargaInicialWorker=true -> payload.hub_carga_inicial_worker=true; ausente/false -> claim NUNCA aparece', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const comClaim = jwt.decode(generateHubPostgrestJWT({ cargaInicialWorker: true }));
      assert.equal(comClaim.hub_carga_inicial_worker, true);
      assert.equal('sub' in comClaim, false, 'claim de worker não deve carregar sub de usuário');

      const semClaim = jwt.decode(generateHubPostgrestJWT());
      assert.equal('hub_carga_inicial_worker' in semClaim, false);

      const claimFalsa = jwt.decode(generateHubPostgrestJWT({ cargaInicialWorker: false }));
      assert.equal('hub_carga_inicial_worker' in claimFalsa, false, 'cargaInicialWorker:false não deve virar claim (só true habilita)');
    });
  });
});

describe('lib/hub-postgrest-jwt — alg-pinning (research.md Decision 12, owasp-security)', () => {
  test('token gerado é sempre HS256 no header (assinatura)', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const token = generateHubPostgrestJWT({ usuarioId: 1 });
      const [headerB64] = token.split('.');
      const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
      assert.equal(header.alg, 'HS256');
    });
  });

  test('verify com algorithms:[HS256] ACEITA um token HS256 legítimo', () => {
    comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
      const token = generateHubPostgrestJWT({ usuarioId: 1, empresaAtiva: 1, escopo: [1] });
      const payload = jwt.verify(token, TEST_SECRET, { algorithms: ['HS256'] });
      assert.equal(payload.role, 'authenticated');
    });
  });

  test('verify com algorithms:[HS256] REJEITA um token assinado com HS384 (mesmo segredo) — confusão de algoritmo', () => {
    const payloadForjado = { role: 'authenticated', sub: '1', empresa_ativa: 1, escopo: [1] };
    const tokenHS384 = jwt.sign(payloadForjado, TEST_SECRET, { algorithm: 'HS384' });

    assert.throws(
      () => jwt.verify(tokenHS384, TEST_SECRET, { algorithms: ['HS256'] }),
      /invalid algorithm/
    );

    // Confirma que, SEM pinagem (comportamento inseguro que estamos evitando),
    // o mesmo token seria aceito — prova que a pinagem é o que faz a diferença,
    // não uma peculiaridade do token/segredo sintéticos deste teste.
    const payloadSemPinagem = jwt.verify(tokenHS384, TEST_SECRET, { algorithms: ['HS256', 'HS384'] });
    assert.equal(payloadSemPinagem.role, 'authenticated');
  });

  test('verify REJEITA token alg=none (ataque clássico de confusão de algoritmo)', () => {
    const payloadForjado = { role: 'authenticated', sub: '1', empresa_ativa: 999999, escopo: [999999] };
    const tokenNone = jwt.sign(payloadForjado, undefined, { algorithm: 'none' });

    // jsonwebtoken pode rejeitar já na própria verificação de assinatura
    // ('jwt signature is required') antes mesmo de checar `algorithms` — o
    // que importa para nós é que `algorithms:['HS256']` NUNCA deixa passar
    // um payload forjado com alg=none, qualquer que seja a mensagem exata.
    assert.throws(() => jwt.verify(tokenNone, TEST_SECRET, { algorithms: ['HS256'] }));
  });

  test('cmvSyncWorker/cmvWebhook: claim só com === true (string "true" não emite)', () => {
    for (const [opt, claim] of [['cmvSyncWorker', 'hub_cmv_sync_worker'], ['cmvWebhook', 'hub_cmv_webhook']]) {
      comSecret(TEST_SECRET, (generateHubPostgrestJWT) => {
        assert.equal(jwt.decode(generateHubPostgrestJWT({ [opt]: true }))[claim], true);
        assert.equal(claim in jwt.decode(generateHubPostgrestJWT({ [opt]: 'true' })), false);
        assert.equal(claim in jwt.decode(generateHubPostgrestJWT({ [opt]: false })), false);
        assert.equal(claim in jwt.decode(generateHubPostgrestJWT({})), false);
      });
    }
  });
});
