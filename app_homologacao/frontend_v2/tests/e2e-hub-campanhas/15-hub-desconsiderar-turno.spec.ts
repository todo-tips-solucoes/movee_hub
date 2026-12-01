// Fase 14 (0134): "Desconsiderar turno" numa campanha lançada e em andamento (a "Descarte zero E2E" da fase 10:
// Bruno e Carla com 3 turnos MADRUGADA 02H-06H em T-2, T-1 e T). Desconsiderar T-1 tira o par do ranking de todos
// (3 -> 2) e o item aparece com o motivo; "Reativar" (com confirmação inline) devolve (2 -> 3) e a lista volta a "Nenhum".
import { test, expect } from '@playwright/test';
import { HUB, NOME_PARAM_DESC0, TURNO_PARAM, campanhaIdPorPrefixo, ddmm, env, loginHub, somaDias } from './_comum';

const MOTIVO = 'Chuva forte E2E';

test('desconsiderar turno -> aparece com o motivo e o ranking cai -> reativar -> some e o ranking volta', async ({ page }) => {
  const T = env('CAMP_T');
  const dia = somaDias(T, -1);
  await loginHub(page, env('CAMP_ADMIN_EMAIL'), env('CAMP_ADMIN_SENHA'));
  const id = await campanhaIdPorPrefixo(page, NOME_PARAM_DESC0);
  await page.goto(`${HUB}/hub/dashboard/campanhas/${id}`);

  const turnosDe = async (nome: string) => {
    const linha = page.locator('tbody tr', { hasText: nome });
    const cabs = await page.locator('thead th').allInnerTexts();
    const i = cabs.findIndex((c) => c.trim() === 'Turnos');
    expect(i).toBeGreaterThanOrEqual(0);
    return (await linha.locator('td, th').nth(i).innerText()).trim();
  };
  await expect(page.getByText('Turnos desconsiderados').locator('..').getByText('Nenhum', { exact: true })).toBeVisible();
  await expect.poll(() => turnosDe('Bruno Teixeira Souza')).toBe('3');
  await expect.poll(() => turnosDe('Carla Dias Moreira')).toBe('3');

  // desconsiderar
  await page.getByRole('button', { name: 'Desconsiderar turno' }).click();
  const dlg = page.getByRole('dialog');
  const confirmar = dlg.getByRole('button', { name: 'Desconsiderar turno' });
  await expect(confirmar).toBeDisabled();
  await dlg.getByLabel('Dia').fill(dia);
  await dlg.getByRole('combobox').click();
  await page.getByRole('option', { name: TURNO_PARAM }).click();
  await dlg.getByLabel(/Motivo/).fill(MOTIVO);
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith(`/hub/campanhas/${id}/turnos-desconsiderados`)),
    confirmar.click(),
  ]);
  expect(req.postDataJSON()).toEqual({ data: dia, periodo: TURNO_PARAM, motivo: MOTIVO });
  await expect(dlg).toBeHidden();

  const item = page.getByRole('listitem').filter({ hasText: MOTIVO });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(`${ddmm(dia)} · ${TURNO_PARAM}`);
  // ranking recalculado na hora para TODOS os participantes
  await expect.poll(() => turnosDe('Bruno Teixeira Souza')).toBe('2');
  await expect.poll(() => turnosDe('Carla Dias Moreira')).toBe('2');
  // sobrevive ao reload (veio do banco)
  await page.reload();
  await expect(page.getByRole('listitem').filter({ hasText: MOTIVO })).toHaveCount(1);

  // reativar: exige a confirmação inline; "Manter fora" cancela sem chamar a API
  await page.getByRole('button', { name: 'Reativar' }).click();
  await page.getByRole('button', { name: 'Manter fora' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: MOTIVO })).toHaveCount(1);
  await page.getByRole('button', { name: 'Reativar' }).click();
  const [del] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'DELETE' && r.url().includes(`/hub/campanhas/${id}/turnos-desconsiderados/`)),
    page.getByRole('button', { name: 'Confirmar reativação' }).click(),
  ]);
  expect(del.url()).toMatch(/turnos-desconsiderados\/\d+$/);
  await expect(page.getByText(MOTIVO)).toHaveCount(0);
  await expect(page.getByText('Turnos desconsiderados').locator('..').getByText('Nenhum', { exact: true })).toBeVisible();
  await expect.poll(() => turnosDe('Bruno Teixeira Souza')).toBe('3');
  await expect.poll(() => turnosDe('Carla Dias Moreira')).toBe('3');
});
