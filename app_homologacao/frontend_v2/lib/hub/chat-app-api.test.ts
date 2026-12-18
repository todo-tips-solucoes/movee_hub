// chat-motorista (6.2.4) — mapeamento de cada token de erro e formato exato do PUT.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ChatAppApiError,
  MENSAGENS_CHAT_APP,
  TEXTO_CMV_RECUSOU,
  chamarMotorista,
  erroChamar,
  listarSetoresChamar,
  mensagemChatApp,
  obterChatApp,
  salvarChatApp,
  textoOcupado,
  textoOutraEquipe,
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
  it('PUT leva exatamente { setorIds }, mesmo que sobre campo (saudação não vai mais)', async () => {
    const f = stubFetch({}, 200);
    await salvarChatApp({ setorIds: [3, 16], saudacao: 'Oi', extra: 'x' } as never);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('/api/v1/hub/chat-app');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({ setorIds: [3, 16] });
  });

  it('erro do backend vira ChatAppApiError com código e mensagem', async () => {
    stubFetch({ erro: 'CMV_RECUSOU' }, 502);
    const e = await salvarChatApp({ setorIds: [] }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ChatAppApiError);
    expect((e as ChatAppApiError).codigo).toBe('CMV_RECUSOU');
    expect((e as ChatAppApiError).message).toBe(TEXTO_CMV_RECUSOU);
  });

  it('GET devolve o corpo', async () => {
    stubFetch({ cmvDisponivel: true }, 200);
    expect((await obterChatApp()).cmvDisponivel).toBe(true);
  });
});

describe('chamar motorista', () => {
  function stubFetchHeaders(body: unknown, status: number, headers: Record<string, string> = {}) {
    const f = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
      async () =>
        ({ status, ok: status >= 200 && status < 300, json: async () => body, headers: new Headers(headers) }) as unknown as Response
    );
    vi.stubGlobal('fetch', f);
    return f;
  }

  it('POST leva exatamente { contaMotoristaId, setorId }', async () => {
    const f = stubFetchHeaders({ ticketId: 9, reutilizada: false }, 200);
    const r = await chamarMotorista({ contaMotoristaId: 7, setorId: 3, extra: 1 } as never);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('/api/v1/hub/chat-app/chamar');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({ contaMotoristaId: 7, setorId: 3 });
    expect(r).toEqual({ ticketId: 9, reutilizada: false });
  });

  it('GET de setores usa a rota própria (não a da config)', async () => {
    const f = stubFetchHeaders({ setores: [{ id: 1, nome: 'Financeiro' }] }, 200);
    expect((await listarSetoresChamar()).setores).toEqual([{ id: 1, nome: 'Financeiro' }]);
    expect(f.mock.calls[0][0]).toBe('/api/v1/hub/chat-app/setores-chamar');
  });

  it.each([
    [429, 'CMV_OCUPADO'],
    [429, 'HUB_SEM_VAGA'],
    [409, 'CONVERSA_EM_ABERTURA'],
  ])('%s %s → "Muitas conversas novas" com o Retry-After', async (status, erro) => {
    stubFetchHeaders({ erro }, status, { 'Retry-After': '45' });
    const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
    expect((e as ChatAppApiError).retryAfter).toBe(45);
    expect(erroChamar(e)).toEqual({ texto: textoOcupado(45), esperaSeg: 45 });
    expect(textoOcupado(45)).toBe('Muitas conversas novas agora. Tente de novo em 45 segundos.');
  });

  it('ocupado sem Retry-After legível espera 30 s', async () => {
    stubFetchHeaders({ erro: 'CMV_OCUPADO' }, 429, { 'Retry-After': 'xyz' });
    const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
    expect(erroChamar(e).esperaSeg).toBe(30);
  });

  it.each(['CMV_INDISPONIVEL', 'CMV_DESLIGADO'])('503 %s reaproveita MENSAGENS_CHAT_APP', async (erro) => {
    stubFetchHeaders({ erro }, 503);
    const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
    expect(erroChamar(e)).toEqual({ texto: MENSAGENS_CHAT_APP[erro], esperaSeg: 0 });
  });

  it.each(['VALIDACAO', 'CHAT_INDISPONIVEL', 'SETOR_NAO_PERMITIDO', 'CMV_RECUSOU', 'LIMITE_EXCEDIDO', 'PERMISSAO_NEGADA'])(
    '%s tem texto próprio, sem o token cru e sem segurar o botão',
    async (erro) => {
      stubFetchHeaders({ erro }, 422);
      const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
      const r = erroChamar(e);
      expect(r.texto).not.toContain(erro);
      expect(r.texto).not.toMatch(/^Erro \d+/);
      expect(r.esperaSeg).toBe(0);
    }
  );

  it.each([
    ['em_atendimento', 'Este motorista já está com a equipe Operacional (em atendimento). Transfira pelo CMV se precisar.'],
    ['aguardando', 'Este motorista já está com a equipe Operacional (aguardando). Transfira pelo CMV se precisar.'],
  ])('409 ATENDIMENTO_EM_OUTRA_EQUIPE %s: nome do setor atual pela lista do diálogo, sem segurar', async (situacao, texto) => {
    stubFetchHeaders({ erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao, setorAtualId: 16 }, 409);
    const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
    expect((e as ChatAppApiError).outraEquipe).toEqual({ situacao, setorAtualId: 16 });
    expect(erroChamar(e, [{ id: 3, nome: 'Financeiro' }, { id: 16, nome: 'Operacional' }])).toEqual({ texto, esperaSeg: 0 });
  });

  it('409 ATENDIMENTO_EM_OUTRA_EQUIPE com setor fora da lista: não inventa nome', async () => {
    stubFetchHeaders({ erro: 'ATENDIMENTO_EM_OUTRA_EQUIPE', situacao: 'aguardando', setorAtualId: 99 }, 409);
    const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
    expect(erroChamar(e).texto).toBe(textoOutraEquipe('aguardando', undefined));
    expect(textoOutraEquipe('aguardando', undefined)).toBe(
      'Este motorista já está com outra equipe (aguardando). Transfira pelo CMV se precisar.'
    );
  });

  it('VALIDACAO e CMV_RECUSOU do chamar não usam o texto da tela de config', async () => {
    for (const erro of ['VALIDACAO', 'CMV_RECUSOU']) {
      stubFetchHeaders({ erro }, 400);
      const e = await chamarMotorista({ contaMotoristaId: 7, setorId: 3 }).catch((x: unknown) => x);
      expect(erroChamar(e).texto).not.toBe(MENSAGENS_CHAT_APP[erro]);
    }
  });
});
