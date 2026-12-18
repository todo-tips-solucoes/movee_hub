// Login REAL do admin uma vez por worker; os testes reaproveitam os cookies. O /hub/auth/login aceita 10
// tentativas por janela (backend routes/hub-auth.js) e um login por teste — somado às re-tentativas —
// estourava o limite e derrubava os últimos testes com "Muitas tentativas" (medido em 17/12, PR #368).
import { expect, type Browser, type Cookie } from '@playwright/test';

let cookies: Cookie[] | null = null;

export async function cookiesDoAdmin(browser: Browser, baseURL: string | undefined): Promise<Cookie[]> {
  if (cookies) return cookies;
  const ctx = await browser.newContext({ baseURL });
  const page = await ctx.newPage();
  await page.goto('/hub/login');
  await page.getByLabel('Email', { exact: true }).fill(process.env.CHAT_ADMIN_EMAIL || '');
  await page.getByLabel('Senha', { exact: true }).fill(process.env.CHAT_ADMIN_SENHA || '');
  await page.getByRole('button', { name: 'Entrar' }).click();
  await page.waitForURL('**/hub/dashboard', { timeout: 20_000 });
  await expect(page).toHaveURL(/\/hub\/dashboard/);
  cookies = await ctx.cookies();
  await ctx.close();
  return cookies;
}
