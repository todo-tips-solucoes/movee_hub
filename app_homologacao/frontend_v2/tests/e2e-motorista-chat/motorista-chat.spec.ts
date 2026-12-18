// chat-motorista V2 — /chat é a lista de setores; tocar abre a conversa do CMV por setor. Todo /api/* é stubado
// e qualquer host externo é interceptado e abortado (nada sai da máquina); a navegação ao CMV é só registrada.
import { test, expect, type Page } from '@playwright/test';

const BASE = process.env.MOTORISTA_E2E_BASE_URL || 'http://127.0.0.1:3006';
const URL_CMV = 'https://app.chatmasterveloz.com/chat/index.html?c=conv123&h=hash456&api=https%3A%2F%2Fapi.exemplo.invalid';
const SETORES = [
  { id: 11, nome: 'Financeiro', naoLidas: 3 },
  { id: 22, nome: 'Operação', naoLidas: 0 },
];

// O PWA registra service worker; fetches dele escapam do page.route (foi o que expôs o proxy real na navegação client-side).
test.use({ serviceWorkers: 'block' });

interface Opcoes {
  setoresStatus?: number;
  conversaStatus?: number;
  conversaBody?: unknown;
  conversaDelayMs?: number;
}

async function stubs(page: Page, externos: string[], posts: unknown[], o: Opcoes = {}) {
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(BASE)) return route.fallback();
    if (route.request().isNavigationRequest()) externos.push(url); // só navegações (fontes etc. não contam)
    return route.abort(); // nada sai da máquina
  });
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace(/^\/api/, '');
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/motorista/verify-auth') return json(200, { authenticated: true, cnpjPrestador: '90000000000401', nome: 'Motorista E2E' });
    if (path === '/motorista/empresas-proprietarias') return json(200, { empresas: ['Empresa E2E'] });
    if (path === '/motorista/movimento-aberto') return json(200, { movimento: null });
    if (path === '/motorista/push/chave-publica') return json(200, { chavePublica: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', keyId: 'k1' });
    if (path === '/motorista/chat/setores') {
      return o.setoresStatus && o.setoresStatus !== 200 ? json(o.setoresStatus, { erro: 'CHAT_INDISPONIVEL' }) : json(200, { setores: SETORES });
    }
    if (path === '/motorista/chat/conversa' && req.method() === 'POST') {
      posts.push(req.postDataJSON());
      if (o.conversaDelayMs) await new Promise((r) => setTimeout(r, o.conversaDelayMs));
      return json(o.conversaStatus ?? 200, o.conversaBody ?? { url: URL_CMV });
    }
    return json(404, { message: 'stub sem handler', path });
  });
}

test('lista 2 setores com selo de não lidas só onde há', async ({ page }) => {
  await stubs(page, [], []);
  await page.goto(`${BASE}/chat`);
  await expect(page.getByRole('button', { name: /Financeiro/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Operação/ })).toBeVisible();
  await expect(page.getByLabel('3 não lidas')).toBeVisible();
  await expect(page.getByLabel(/não lida/)).toHaveCount(1); // Operação (0) sem selo
});

test('tocar num setor faz POST com o setorId e navega para a URL do CMV', async ({ page }) => {
  const externos: string[] = [];
  const posts: unknown[] = [];
  await stubs(page, externos, posts);
  await page.goto(`${BASE}/chat`);
  await page.getByRole('button', { name: /Operação/ }).click();
  await expect.poll(() => externos.length).toBeGreaterThan(0);
  expect(posts).toEqual([{ setorId: 22 }]);
  expect(externos[0]).toBe(URL_CMV);
});

for (const [situacao, texto] of [
  ['em_atendimento', 'Sua conversa está com a equipe Financeiro. Continue por aqui.'],
  ['aguardando', 'Sua conversa está aguardando a equipe Financeiro. Continue por aqui.'],
] as const) {
  test(`contato único: conversa ${situacao} em outro setor avisa, marca o setor atual e não navega sozinho`, async ({ page }) => {
    const externos: string[] = [];
    const posts: unknown[] = [];
    await stubs(page, externos, posts, { conversaBody: { url: URL_CMV, situacao, setorAtualId: 11 } });
    await page.goto(`${BASE}/chat`);
    await page.getByRole('button', { name: /Operação/ }).click();
    const aviso = page.getByRole('status');
    await expect(aviso).toContainText(texto);
    await expect(page.getByRole('button', { name: /Financeiro/ })).toContainText('Conversa aberta aqui');
    await expect(page.getByRole('button', { name: /Operação/ })).not.toContainText('Conversa aberta aqui');
    expect(posts).toEqual([{ setorId: 22 }]);
    expect(externos).toEqual([]);
    await aviso.getByRole('link', { name: 'Continuar conversa' }).click();
    await expect.poll(() => externos.length).toBeGreaterThan(0);
    expect(externos[0]).toBe(URL_CMV);
  });
}

test('contato único: situacao "aqui" navega direto, sem aviso', async ({ page }) => {
  const externos: string[] = [];
  await stubs(page, externos, [], { conversaBody: { url: URL_CMV, situacao: 'aqui', setorAtualId: 22 } });
  await page.goto(`${BASE}/chat`);
  await page.getByRole('button', { name: /Operação/ }).click();
  await expect.poll(() => externos.length).toBeGreaterThan(0);
  expect(externos[0]).toBe(URL_CMV);
});

test('?setor=<id> abre direto, sem toque', async ({ page }) => {
  const externos: string[] = [];
  const posts: unknown[] = [];
  await stubs(page, externos, posts);
  await page.goto(`${BASE}/chat?setor=11`);
  await expect.poll(() => externos.length).toBeGreaterThan(0);
  expect(posts).toEqual([{ setorId: 11 }]);
  expect(externos[0]).toBe(URL_CMV);
});

test('403 na lista mostra "Chat indisponível"', async ({ page }) => {
  await stubs(page, [], [], { setoresStatus: 403 });
  await page.goto(`${BASE}/chat`);
  await expect(page.getByText('Chat indisponível')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Voltar ao início' })).toHaveAttribute('href', '/movimento');
});

test('502 na conversa mantém a lista e mostra erro, sem navegar', async ({ page }) => {
  const externos: string[] = [];
  const posts: unknown[] = [];
  await stubs(page, externos, posts, { conversaStatus: 502, conversaBody: { erro: 'CHAT_502' } });
  await page.goto(`${BASE}/chat`);
  await page.getByRole('button', { name: /Financeiro/ }).click();
  await expect(page.locator('p[role=alert]')).toHaveText('O chat não respondeu agora. Tente de novo.');
  await expect(page.getByRole('button', { name: /Operação/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Financeiro/ })).toBeEnabled();
  expect(posts).toHaveLength(1); // guarda anti-oco: o POST rodou
  expect(externos).toEqual([]);
});

for (const [nome, url] of [
  ['host errado', 'https://evil.invalid/chat/index.html?c=1&h=2'],
  ['http', 'http://app.chatmasterveloz.com/chat/index.html?c=1&h=2'],
  ['sem h', 'https://app.chatmasterveloz.com/chat/index.html?c=1'],
  ['ausente', undefined],
] as const) {
  test(`URL inválida do backend (${nome}) NÃO navega`, async ({ page }) => {
    const externos: string[] = [];
    const posts: unknown[] = [];
    await stubs(page, externos, posts, { conversaBody: { url } });
    await page.goto(`${BASE}/chat`);
    await page.getByRole('button', { name: /Financeiro/ }).click();
    await expect(page.locator('p[role=alert]')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(externos).toEqual([]);
  });
}

test('card "Fale com a Movee" na home leva a /chat', async ({ page }) => {
  await stubs(page, [], []);
  await page.goto(`${BASE}/movimento`);
  const card = page.getByRole('link', { name: /Fale com a Movee/ });
  await expect(card).toHaveAttribute('href', '/chat');
  await card.click();
  await expect(page).toHaveURL(`${BASE}/chat`);
  await expect(page.getByRole('button', { name: /Financeiro/ })).toBeVisible();
});

test('toque duplo gera um POST só', async ({ page }) => {
  const externos: string[] = [];
  const posts: unknown[] = [];
  await stubs(page, externos, posts, { conversaDelayMs: 500 });
  await page.goto(`${BASE}/chat`);
  await page.getByRole('button', { name: /Financeiro/ }).click({ clickCount: 2 });
  await expect.poll(() => externos.length).toBeGreaterThan(0);
  expect(posts).toEqual([{ setorId: 11 }]);
});
