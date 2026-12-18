// Chamar motorista (PLANO-CHAMAR-MOTORISTA F3) — botão da ficha do motorista. Roda pelo mesmo driver da tela
// "Chat do app" (infra/hub/testes/hub-chat-app-e2e-browser.sh): login REAL do admin_entidade (que recebe
// `chat_app.chamar_motorista` na 0143, decisão D1); o detalhe do motorista e as duas rotas novas do chat são
// stubados com o contrato COMPLETO — tipados pelas interfaces do cliente, para o tsc acusar campo faltando.
import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { MENSAGENS_CHAT_APP, textoOcupado, textoOutraEquipe, type ChamarMotoristaResposta, type SetorChamar } from '../../lib/hub/chat-app-api';
import type { MotoristaDetalhe } from '../../lib/hub/motoristas-dto';

const ID = 4242;
const DETALHE: MotoristaDetalhe = {
  id: ID,
  nome: 'Ana Teste',
  idExterno: '11111111-1111-1111-1111-111111111111',
  ativo: true,
  nomeEditadoManualmente: false,
  cnpjPrestador: '91000000000001',
  entregoEnriquecimento: null,
  vinculoCredencialAutomatico: false,
  areas: [],
  resumo: { totalFaturamento: 0, totalPerformance: 0, dataMaisRecente: null },
  vinculo: {
    contaMotoristaId: 7,
    nome: 'Ana Teste',
    cnpjPrestadorMascarado: '91.***.***/0001-**',
    ativo: true,
    email: null,
    emailOrigem: null,
  },
  atividades: { items: [], total: 0, offset: 0, limit: 20 },
};
const SETORES: { setores: SetorChamar[] } = { setores: [{ id: 3, nome: 'Financeiro' }, { id: 16, nome: 'Operacional' }] };

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });

async function abrirFicha(page: Page, chamar: (route: Route, corpo: unknown) => Promise<void>) {
  await page.route(`**/api/v1/motoristas/${ID}*`, (route) => json(route, 200, DETALHE));
  await page.route('**/api/v1/motoristas/*/sugestoes*', (route) => json(route, 200, { items: [], entidadeElegivel: false }));
  await page.route('**/api/v1/hub/chat-app/setores-chamar', (route) => json(route, 200, SETORES));
  await page.route('**/api/v1/hub/chat-app/chamar', (route) =>
    chamar(route, JSON.parse(route.request().postData() || '{}'))
  );
  await page.goto(`/hub/dashboard/motoristas/${ID}`);
  await expect(page.getByRole('heading', { name: 'Conta de acesso vinculada' })).toBeVisible();
}

async function escolherSetorEConfirmar(page: Page) {
  await page.getByRole('button', { name: 'Chamar motorista' }).click();
  const dialogo = page.getByRole('alertdialog');
  await dialogo.getByRole('combobox', { name: 'Setor' }).click();
  await page.getByRole('option', { name: 'Operacional' }).click();
  await dialogo.getByRole('button', { name: 'Chamar motorista' }).click();
  return dialogo;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/hub/login');
  await page.getByLabel('Email', { exact: true }).fill(process.env.CHAT_ADMIN_EMAIL || '');
  await page.getByLabel('Senha', { exact: true }).fill(process.env.CHAT_ADMIN_SENHA || '');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/hub/dashboard', { timeout: 20_000 });
});

test('conversa nova: envia {contaMotoristaId, setorId} e mostra o nº do atendimento', async ({ page }) => {
  let corpo: unknown = null;
  const ok: ChamarMotoristaResposta = { ticketId: 4321, reutilizada: false, situacao: 'aqui', setorAtualId: 16 };
  await abrirFicha(page, async (route, c) => {
    corpo = c;
    await json(route, 200, ok);
  });
  const dialogo = await escolherSetorEConfirmar(page);
  await expect(dialogo.getByRole('status')).toContainText('Atendimento nº 4321 aberto no Chat Master Veloz.');
  await expect(dialogo.getByText('Conversa já aberta')).toHaveCount(0);
  expect(corpo).toEqual({ contaMotoristaId: 7, setorId: 16 });
});

test('conversa reutilizada: selo "Conversa já aberta"', async ({ page }) => {
  const ok: ChamarMotoristaResposta = { ticketId: 99, reutilizada: true, situacao: 'aqui', setorAtualId: 16 };
  await abrirFicha(page, (route) => json(route, 200, ok));
  const dialogo = await escolherSetorEConfirmar(page);
  await expect(dialogo.getByText('Conversa já aberta')).toBeVisible();
});

test('429 CMV_OCUPADO: espera do Retry-After com o botão segurado', async ({ page }) => {
  await abrirFicha(page, (route) => json(route, 429, { erro: 'CMV_OCUPADO' }, { 'Retry-After': '40' }));
  const dialogo = await escolherSetorEConfirmar(page);
  await expect(dialogo.getByRole('alert')).toHaveText(textoOcupado(40));
  await expect(dialogo.getByRole('button', { name: 'Chamar motorista' })).toBeDisabled();
});

test('503 CMV_DESLIGADO: texto existente da tela "Chat do app"', async ({ page }) => {
  await abrirFicha(page, (route) => json(route, 503, { erro: 'CMV_DESLIGADO' }));
  const dialogo = await escolherSetorEConfirmar(page);
  await expect(dialogo.getByRole('alert')).toHaveText(MENSAGENS_CHAT_APP.CMV_DESLIGADO);
});

test('409 ATENDIMENTO_EM_OUTRA_EQUIPE: diz com qual equipe está e não segura o botão', async ({ page }) => {
  await abrirFicha(page, (route) =>
    json(route, 409, { erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao: 'em_atendimento', setorAtualId: 3 })
  );
  const dialogo = await escolherSetorEConfirmar(page);
  await expect(dialogo.getByRole('alert')).toHaveText(textoOutraEquipe('em_atendimento', 'Financeiro'));
  await expect(dialogo.getByRole('button', { name: 'Chamar motorista' })).toBeEnabled();
});

test('axe: diálogo aberto sem violação WCAG A/AA', async ({ page }) => {
  await abrirFicha(page, (route) => json(route, 200, { ticketId: 1, reutilizada: false }));
  await page.getByRole('button', { name: 'Chamar motorista' }).click();
  await expect(page.getByRole('combobox', { name: 'Setor' })).toBeVisible();
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});
