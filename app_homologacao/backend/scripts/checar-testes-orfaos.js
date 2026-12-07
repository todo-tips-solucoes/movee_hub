#!/usr/bin/env node
/**
 * checar-testes-orfaos.js — falha se algum arquivo de teste existir em
 * `tests/` sem estar na suíte do `npm test`.
 *
 * POR QUE existe: o script `test` do package.json lista os arquivos UM A UM,
 * sem glob. Um teste novo passa quando rodado direto e fica silenciosamente
 * fora da suíte — foi o que aconteceu com 7 arquivos, descobertos só em
 * 2026-09-05, e com o teste de throttle do backfill, cuja ausência só apareceu
 * porque o total não mudou depois de adicionar 3 casos.
 *
 * A alternativa "usar glob" foi descartada: os testes que exigem ambiente
 * (`hub-homolog` no ar, rodados pelos drivers `infra/hub/testes/*.sh`) NÃO
 * podem entrar na suíte local. A lista explícita é deliberada; o que faltava
 * era alguém conferi-la.
 *
 * Uso: node scripts/checar-testes-orfaos.js     (exit 1 se houver órfão)
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const RAIZ = path.join(__dirname, '..');
const script = require(path.join(RAIZ, 'package.json')).scripts.test || '';
const listados = new Set(script.match(/tests\/[A-Za-z0-9._-]+\.test\.js/g) || []);
const existem = fs.readdirSync(path.join(RAIZ, 'tests'))
  .filter((f) => f.endsWith('.test.js'))
  .map((f) => `tests/${f}`);

// Ficam de fora POR DESENHO: exigem ambiente (hub-homolog no ar) e rodam pelos
// drivers .sh. Manter esta lista curta e justificada — não é lixeira.
const EXIGEM_AMBIENTE = new Set([
  'tests/hub-admin.test.js',
  'tests/hub-auditoria-integration.test.js',
  'tests/hub-avisos.test.js',
  'tests/hub-enriquecimento-automatico-integration.test.js',
  'tests/hub-faturamento.test.js',
  'tests/hub-import-processor-integration.test.js',
  'tests/hub-importacoes-integration.test.js',
  'tests/hub-motorista-360-integration.test.js',
  'tests/hub-motoristas-credencial.test.js',
  'tests/hub-motoristas.test.js',
  'tests/hub-papeis.test.js',
  'tests/hub-performance.test.js',
  'tests/hub-repasse-lote.test.js', // integração do lote de repasse: exige o ambiente efêmero hub-test-* (PR #272)
  'tests/hub-repasse-lote-planilha.test.js', // integração da 0109: exige o ambiente hub_homolog no ar (container hub_homolog_db)
  'tests/hub-rls-integration.test.js',
  'tests/hub-usuarios.test.js',
]);

const orfaos = existem.filter((f) => !listados.has(f) && !EXIGEM_AMBIENTE.has(f));
const fantasmas = [...listados].filter((f) => !existem.includes(f));

// A suíte do hub (`test:hub:unit`) também lista um a um. Todo `tests/hub-*`
// da suíte unit precisa estar nela. Os testes do hub SEM o prefixo ficam
// declarados abaixo: precisam estar nela, e nenhum outro sem prefixo entra
// sem ser declarado. Assim a lista do hub = hub-* do `test` + HUB_SEM_PREFIXO.
const HUB_SEM_PREFIXO = new Set([
  'tests/adiantamento-worker-unit.test.js',
  'tests/campanha-dto-unit.test.js',
  'tests/envio-gate-unit.test.js',
  'tests/lancamento-externo-unit.test.js',
  'tests/lancamento-externo-xlsx-nativo.test.js',
  'tests/motorista-adiantamento-rotas-unit.test.js',
  'tests/motorista-campanhas-rotas-unit.test.js',
  'tests/motorista-push-rotas-unit.test.js',
  'tests/motorista-refresh-rele-banco-unit.test.js',
  'tests/xlsx-import-core-equivalencia.test.js',
]);
// Todo teste da suíte unit SEM o prefixo hub- precisa estar classificado:
// ou em HUB_SEM_PREFIXO (é do hub) ou em NAO_HUB (não é). Teste novo sem
// classificação falha — é a única forma de saber se ele devia estar no hub,
// já que nem o nome nem o conteúdo dizem (heurística por import errou 9/103).
const NAO_HUB = new Set([
  'tests/adiantamento-bancos-compe-unit.test.js',
  'tests/adiantamento-conta-unit.test.js',
  'tests/adiantamento-dto-unit.test.js',
  'tests/adiantamento-geracao-movimento-unit.test.js',
  'tests/adiantamento-mensagem-unit.test.js',
  'tests/adiantamento-regras-unit.test.js',
  'tests/adiantamento-remanescente-unit.test.js',
  'tests/adiantamento-retorno-transfeera-arquivo-real.test.js',
  'tests/adiantamento-retorno-transfeera-unit.test.js',
  'tests/adiantamento-transfeera-xlsx-unit.test.js',
  'tests/backfill-vinculo-throttle.test.js',
  'tests/bancos-busca-unit.test.js',
  'tests/carga-contas-bancarias-unit.test.js',
  'tests/categorias-tokens-unit.test.js',
  'tests/dependencias-declaradas.test.js',
  'tests/disparo-alvo-unit.test.js',
  'tests/endpoints-threading-unit.test.js',
  'tests/envio-massa-correcao-db-integration.test.js',
  'tests/envio-massa-correcao-revisao-unit.test.js',
  'tests/envio-massa-correcao-unit.test.js',
  'tests/envio-massa-mensagem-hub-unit.test.js',
  'tests/envio-massa-reimportacao-unit.test.js',
  'tests/envio-selecao-unit.test.js',
  'tests/grupo-empresas-unit.test.js',
  'tests/grupo-escopo-unit.test.js',
  'tests/motorista-bancos-smoke.test.js',
  'tests/motorista-integration.test.js',
  'tests/motorista-login-dummy-hash.test.js',
  'tests/motorista-notas-pendentes-unit.test.js',
  'tests/motorista-recuperacao-senha-unit.test.js',
  'tests/motorista-register-reset-unit.test.js',
  'tests/motorista-unit.test.js',
  'tests/motorista-validacao-campos.test.js',
  'tests/notas-pendentes-corte-unit.test.js',
  'tests/resend-email-unit.test.js',
  'tests/resolve-empresa-alvo-unit.test.js',
  'tests/trust-proxy-hops.test.js',
  'tests/validacao-xml-lote-unit.test.js',
]);

const scriptHub = require(path.join(RAIZ, 'package.json')).scripts['test:hub:unit'] || '';
const listadosHub = new Set(scriptHub.match(/tests\/[A-Za-z0-9._-]+\.test\.js/g) || []);
const foraDoHub = [...listados, ...HUB_SEM_PREFIXO]
  .filter((f) => (f.startsWith('tests/hub-') || HUB_SEM_PREFIXO.has(f)) && !listadosHub.has(f))
  .filter((f, i, a) => a.indexOf(f) === i);
const naoDeclaradosHub = [...listadosHub].filter((f) => !f.startsWith('tests/hub-') && !HUB_SEM_PREFIXO.has(f));
const semClassificacao = [...listados].filter((f) => !f.startsWith('tests/hub-') && !HUB_SEM_PREFIXO.has(f) && !NAO_HUB.has(f));
const ambasListas = [...HUB_SEM_PREFIXO].filter((f) => NAO_HUB.has(f));
const fantasmasClassif = [...HUB_SEM_PREFIXO, ...NAO_HUB].filter((f) => !existem.includes(f));
const fantasmasHub = [...listadosHub].filter((f) => !existem.includes(f));

let erro = false;
if (orfaos.length) {
  erro = true;
  console.error(`\n${orfaos.length} teste(s) NAO rodam na suite (nem estao na lista de "exigem ambiente"):`);
  orfaos.forEach((f) => console.error(`   ${f}`));
  console.error('\n  -> se for unit, acrescente ao script "test" do package.json');
  console.error('  -> se exigir ambiente, acrescente a EXIGEM_AMBIENTE deste arquivo, com o motivo\n');
}
if (fantasmas.length) {
  erro = true;
  console.error(`\n${fantasmas.length} arquivo(s) listado(s) na suite mas INEXISTENTE(s):`);
  fantasmas.forEach((f) => console.error(`   ${f}`));
  console.error('');
}
if (foraDoHub.length) {
  erro = true;
  console.error(`\n${foraDoHub.length} teste(s) do hub na suite unit mas FORA do "test:hub:unit":`);
  foraDoHub.forEach((f) => console.error(`   ${f}`));
  console.error('\n  -> acrescente ao script "test:hub:unit" do package.json\n');
}
if (naoDeclaradosHub.length) {
  erro = true;
  console.error(`\n${naoDeclaradosHub.length} teste(s) sem prefixo hub- no "test:hub:unit" mas FORA de HUB_SEM_PREFIXO:`);
  naoDeclaradosHub.forEach((f) => console.error(`   ${f}`));
  console.error('\n  -> acrescente a HUB_SEM_PREFIXO deste arquivo (ou renomeie para hub-*)\n');
}
if (semClassificacao.length) {
  erro = true;
  console.error(`\n${semClassificacao.length} teste(s) sem prefixo hub- SEM classificação (nem HUB_SEM_PREFIXO nem NAO_HUB):`);
  semClassificacao.forEach((f) => console.error(`   ${f}`));
  console.error('\n  -> se for do hub: HUB_SEM_PREFIXO + script "test:hub:unit" (ou renomeie para hub-*)');
  console.error('  -> se não for: NAO_HUB deste arquivo\n');
}
if (ambasListas.length) {
  erro = true;
  console.error(`\n${ambasListas.length} teste(s) em HUB_SEM_PREFIXO E em NAO_HUB ao mesmo tempo:`);
  ambasListas.forEach((f) => console.error(`   ${f}`));
  console.error('');
}
if (fantasmasClassif.length) {
  erro = true;
  console.error(`\n${fantasmasClassif.length} arquivo(s) em HUB_SEM_PREFIXO/NAO_HUB mas INEXISTENTE(s):`);
  fantasmasClassif.forEach((f) => console.error(`   ${f}`));
  console.error('');
}
if (fantasmasHub.length) {
  erro = true;
  console.error(`\n${fantasmasHub.length} arquivo(s) listado(s) no "test:hub:unit" mas INEXISTENTE(s):`);
  fantasmasHub.forEach((f) => console.error(`   ${f}`));
  console.error('');
}
if (erro) process.exit(1);
console.log(`ok: ${listados.size} na suite + ${EXIGEM_AMBIENTE.size} que exigem ambiente = ${existem.length} arquivos; ${listadosHub.size} no test:hub:unit`);
