// chat-motorista (6.2.4) — mapeamento de cada token de erro e formato exato do PUT.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatAppApiError,
  MENSAGENS_CHAT_APP,
  TEXTO_CMV_RECUSOU,
  mensagemChatApp,
  obterChatApp,
  salvarChatApp,
} from './chat-app-api';

const TOKENS = ['CMV_RECUSOU', 'CMV_INDISPONIVEL', 'CMV_DESLIGADO', 'SETOR_DESCONHECIDO', 'VALIDACAO'];

function stubFetch(body: unknown, status: number) {
  const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async () => ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response
  );
  vi.stubGlobal('fetch', f);
  return f;
}
afterEach(() => vi.unstubAllGlobals());

describe('tokens do contrato → mensagem em português', () => {
  it.each(TOKENS)('%s tem mensagem própria, sem o token cru', (t) => {
    const m = mensagemChatApp({ erro: t }, 400);
    expect(m).toBe(MENSAGENS_CHAT_APP[t]);
    expect(m).not.toContain(t);
  });

  it('CMV_RECUSOU usa o literal da spec', () => {
    expect(mensagemChatApp({ erro: 'CMV_RECUSOU' }, 502)).toBe(TEXTO_CMV_RECUSOU);
  });

  it('token desconhecido cai no status', () => {
    expect(mensagemChatApp({ erro: 'XYZ' }, 418)).toBe('Erro 418. Tente novamente.');
  });
});

describe('chamadas', () => {
  it('PUT leva exatamente { setorIds, saudacao }, mesmo que sobre campo', async () => {
    const f = stubFetch({}, 200);
    await salvarChatApp({ setorIds: [3, 16], saudacao: 'Oi', extra: 'x' } as never);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('/api/v1/hub/chat-app');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ setorIds: [3, 16], saudacao: 'Oi' });
  });

  it('erro do backend vira ChatAppApiError com código e mensagem', async () => {
    stubFetch({ erro: 'CMV_RECUSOU' }, 502);
    const e = await salvarChatApp({ setorIds: [], saudacao: 'x' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ChatAppApiError);
    expect((e as ChatAppApiError).codigo).toBe('CMV_RECUSOU');
    expect((e as ChatAppApiError).message).toBe(TEXTO_CMV_RECUSOU);
  });

  it('GET devolve o corpo', async () => {
    stubFetch({ cmvDisponivel: true }, 200);
    expect((await obterChatApp()).cmvDisponivel).toBe(true);
  });
});
