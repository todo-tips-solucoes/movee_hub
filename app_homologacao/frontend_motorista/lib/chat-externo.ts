/**
 * chat-externo.ts — Chat Externo do CMV por setor (chat-motorista V2).
 * O link da conversa (`?c=&h=`) vem do backend por setor e por sessão; nada dele vive no bundle.
 * Antes de navegar, a URL devolvida é validada (fail-closed): o app nunca leva o motorista a outro host.
 */
import { api, ApiError } from './api-client.ts';

/**
 * Falha ao abrir a conversa → texto para o motorista e quantos segundos esperar antes de tentar de novo.
 * `CMV_OCUPADO` = o CMV recusou por limite de entradas (só a 1ª conversa de cada setor gasta entrada):
 * a tela segura novos toques até `esperaSeg` passar, para não gastar mais tentativas contra o limite; o toque
 * durante a espera chama de novo com `faltaSeg` e repete a mesma mensagem (com o tempo que falta).
 */
export function erroAberturaChat(e: unknown, faltaSeg?: number): { texto: string; esperaSeg: number } {
  if (e instanceof ApiError && e.status === 429 && e.code === 'CMV_OCUPADO') {
    const s = faltaSeg ?? e.retryAfter ?? 30; // toque durante a espera: o que falta, não o total
    return { texto: `Muitas conversas novas agora. Tente de novo em ${s} segundos.`, esperaSeg: s };
  }
  if (e instanceof ApiError && e.status === 422 && e.code === 'CMV_TELEFONE_OBRIGATORIO') {
    // tentar de novo não resolve: o celular precisa entrar no cadastro (a tela segura os toques por 1 min)
    return { texto: 'Para usar o chat, seu celular precisa estar no cadastro. Fale com a Movee para atualizar.', esperaSeg: 60 };
  }
  if (e instanceof ApiError && e.status === 429) return { texto: 'Muitas tentativas. Aguarde um instante e tente de novo.', esperaSeg: 0 };
  if (e instanceof ApiError && e.status === 502) return { texto: 'O chat não respondeu agora. Tente de novo.', esperaSeg: 0 };
  return { texto: 'Não foi possível abrir o chat. Tente de novo.', esperaSeg: 0 };
}

export interface SetorChat {
  id: number;
  nome: string;
  naoLidas: number;
}

const HOST_CHAT = 'app.chatmasterveloz.com';
const PATH_CHAT = '/chat/index.html';

/** Só `https://app.chatmasterveloz.com/chat/index.html` com `c` e `h` preenchidos; senão null. */
export function urlConversaValida(valor: unknown): string | null {
  if (typeof valor !== 'string') return null;
  try {
    const u = new URL(valor.trim());
    if (u.protocol !== 'https:' || u.host !== HOST_CHAT || u.username || u.password) return null;
    if (u.pathname !== PATH_CHAT || !u.searchParams.get('c') || !u.searchParams.get('h')) return null;
    return u.href;
  } catch {
    return null;
  }
}

export async function listarSetoresChat(): Promise<SetorChat[]> {
  const r = await api.get<{ setores: SetorChat[] }>('/motorista/chat/setores');
  return r.setores ?? [];
}

/** POST da conversa do setor; devolve a URL já validada ou null (resposta fora do contrato). */
export async function abrirConversaChat(setorId: number): Promise<string | null> {
  const r = await api.post<{ url?: unknown }>('/motorista/chat/conversa', { setorId });
  return urlConversaValida(r?.url);
}
