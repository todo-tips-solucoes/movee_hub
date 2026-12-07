// chat-motorista (8.2.2) — card "Fale com a Movee" na home do app e rota /chat (D1). O build do app é feito
// COM e SEM NEXT_PUBLIC_CHAT_EXTERNO_URL pelo driver (CHAT_MODO=com|sem). Todo /api/* é stubado; nada sai da
// máquina (o destino do redirecionamento do /chat é interceptado e abortado).
import { test, expect, type Page } from '@playwright/test';

const BASE = process.env.MOTORISTA_E2E_BASE_URL || 'http://127.0.0.1:3006';
const MODO = process.env.CHAT_MODO; // 'com' | 'sem'
const URL_CHAT = 'https://exemplo.invalid/e?x=1';

async function stubs(page: Page, externos: string[]) {
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(BASE)) return route.continue();
    if (url.startsWith('https://exemplo.invalid/')) externos.push(url);
    return route.abort(); // nada sai da máquina
  });
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api/, '');
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/motorista/verify-auth') return json(200, { authenticated: true, cnpjPrestador: '90000000000401', nome: 'Motorista E2E' });
    if (path === '/motorista/empresas-proprietarias') return json(200, { empresas: ['Empresa E2E'] });
    if (path === '/motorista/movimento-aberto') return json(200, { movimento: null });
    if (path === '/motorista/push/chave-publica') return json(200, { chavePublica: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', keyId: 'k1' });
    return json(404, { message: 'stub sem handler', path });
  });
}

test.describe('build COM a URL do chat', () => {
  test.skip(MODO !== 'com');

  test('card visível com href exato, nova aba e noopener', async ({ page }) => {
    await stubs(page, []);
    await page.goto(`${BASE}/movimento`);
    const card = page.getByRole('link', { name: /Fale com a Movee/ });
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute('href', URL_CHAT);
    await expect(card).toHaveAttribute('target', '_blank');
    expect(await card.getAttribute('rel')).toContain('noopener');
  });

  test('/chat redireciona para a URL do chat', async ({ page }) => {
    const externos: string[] = [];
    await stubs(page, externos);
    await page.goto(`${BASE}/chat`).catch(() => {});
    await expect.poll(() => externos.length).toBeGreaterThan(0);
    expect(externos[0]).toBe(URL_CHAT);
  });
});

test.describe('build SEM a URL do chat', () => {
  test.skip(MODO !== 'sem');

  test('card ausente na home', async ({ page }) => {
    await stubs(page, []);
    await page.goto(`${BASE}/movimento`);
    await expect(page.getByText('Nenhum movimento aberto')).toBeVisible(); // a home carregou (guarda anti-oco da ausência)
    await expect(page.getByRole('link', { name: /Fale com a Movee/ })).toHaveCount(0);
  });

  test('/chat mostra o estado vazio com volta para /movimento', async ({ page }) => {
    const externos: string[] = [];
    await stubs(page, externos);
    await page.goto(`${BASE}/chat`);
    await expect(page.getByText('Chat indisponível')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Voltar ao início' })).toHaveAttribute('href', '/movimento');
    expect(externos).toEqual([]);
  });
});
