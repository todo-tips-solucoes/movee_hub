// chat-motorista (FASE 8.2.1) — E2E de browser da tela "Chat do app" do hub. Roda via
// infra/hub/testes/hub-chat-app-e2e-browser.sh contra o stack efêmero hub-test-<runid> (login real;
// só /api/v1/hub/chat-app é stubado com o contrato completo).
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e-hub-chat-app',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.HUB_E2E_BASE_URL || 'http://127.0.0.1:3005',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
