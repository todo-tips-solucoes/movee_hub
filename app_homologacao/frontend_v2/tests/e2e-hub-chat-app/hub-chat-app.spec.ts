// chat-motorista (8.2.1) — tela "Chat do app" do hub. Login REAL (stack efêmero); /api/v1/hub/chat-app é
// stubado com TODOS os campos obrigatórios do contrato (stub que omite campo é invisível ao tsc).
import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { TEXTO_CMV_FORA, TEXTO_CMV_RECUSOU, TEXTO_SALVO, type ChatApp } from '../../lib/hub/chat-app-api';

const SAUDE = {
  pendentes: 3, comErro: 1, semTelefone: 2, cpfPendente: 0, sincronizados: 40,
  pedidoMaisAntigoEm: '2026-12-07T15:30:00.000Z', webhookUltimoEm: null, pushSemVinculo: 0, pushAmbiguo: 0,
};
const base = (extra: Partial<ChatApp> = {}): ChatApp => ({
  cmvDisponivel: true,
  setores: [
    { id: 1, nome: 'Financeiro', noApp: true },
    { id: 2, nome: 'Suporte', noApp: false },
    { id: 99, nome: null, noApp: true },
  ],
  saudacao: 'Olá! Como podemos ajudar?',
  gravadoEm: '2026-12-07T12:00:00.000Z',
  saude: SAUDE,
  ...extra,
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

async function abrir(page: Page, get: ChatApp, put?: (route: Route, corpo: unknown) => Promise<void>) {
  await page.route('**/api/v1/hub/chat-app', async (route) => {
    if (route.request().method() === 'PUT') {
      const corpo = JSON.parse(route.request().postData() || '{}');
      return put ? put(route, corpo) : json(route, 200, get);
    }
    return json(route, 200, get);
  });
  await page.goto('/hub/dashboard/chat_app');
  await expect(page.getByRole('heading', { name: 'Setores que aparecem no app' })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/hub/login');
  await page.getByLabel('Email', { exact: true }).fill(process.env.CHAT_ADMIN_EMAIL || '');
  await page.getByLabel('Senha', { exact: true }).fill(process.env.CHAT_ADMIN_SENHA || '');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/hub/dashboard', { timeout: 20_000 });
});

test('lista os setores, alterna e só habilita Salvar com mudança; setor sem nome aparece para desmarcar', async ({ page }) => {
  await abrir(page, base());
  await expect(page.getByRole('switch', { name: 'Financeiro' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Suporte' })).not.toBeChecked();
  const orfao = page.getByRole('switch', { name: 'Setor removido do Chat Master Veloz (id 99)' });
  await expect(orfao).toBeChecked();
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await page.getByRole('switch', { name: 'Suporte' }).click();
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeEnabled();
  await orfao.click();
  await expect(orfao).not.toBeChecked();
  // saúde: nunca / dd/mm hh:mm
  await expect(page.getByText('Último aviso do chat').locator('xpath=following-sibling::dd')).toHaveText('nunca');
});

test('saudação obrigatória desabilita Salvar', async ({ page }) => {
  await abrir(page, base());
  await page.getByRole('switch', { name: 'Suporte' }).click();
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeEnabled();
  await page.getByLabel('Saudação ao abrir a conversa').fill('');
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeDisabled();
  await expect(page.getByText(/Escreva a saudação/)).toBeVisible();
});

test('salvar envia exatamente {setorIds, saudacao} e mostra a confirmação', async ({ page }) => {
  let corpoPut: unknown = null;
  await abrir(page, base(), async (route, corpo) => {
    corpoPut = corpo;
    await json(route, 200, base({ setores: base().setores.map((s) => (s.id === 2 ? { ...s, noApp: true } : s)) }));
  });
  await page.getByRole('switch', { name: 'Suporte' }).click();
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText(TEXTO_SALVO)).toBeVisible();
  expect(corpoPut).toEqual({ setorIds: [1, 2, 99], saudacao: 'Olá! Como podemos ajudar?' });
});

test('502 CMV_RECUSOU mostra o texto de recusa', async ({ page }) => {
  await abrir(page, base(), async (route) => json(route, 502, { erro: 'CMV_RECUSOU' }));
  await page.getByRole('switch', { name: 'Suporte' }).click();
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.getByText(TEXTO_CMV_RECUSOU)).toBeVisible();
});

test('CMV fora do ar: aviso e Salvar desabilitado', async ({ page }) => {
  await abrir(page, base({ cmvDisponivel: false }));
  await expect(page.getByText(TEXTO_CMV_FORA)).toBeVisible();
  await page.getByRole('switch', { name: 'Suporte' }).click();
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeDisabled();
});

test('axe: nenhuma violação WCAG A/AA', async ({ page }) => {
  await abrir(page, base());
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
});
