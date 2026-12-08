/**
 * chat-externo.ts — Chat Externo do CMV por setor (chat-motorista V2).
 * O link da conversa (`?c=&h=`) vem do backend por setor e por sessão; nada dele vive no bundle.
 * Antes de navegar, a URL devolvida é validada (fail-closed): o app nunca leva o motorista a outro host.
 */
import { api } from './api-client.ts';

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
