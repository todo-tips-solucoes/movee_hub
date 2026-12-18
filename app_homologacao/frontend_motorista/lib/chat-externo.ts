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

/** `aqui` = a conversa está no setor tocado; as outras = está com outra equipe e NÃO foi movida (contato único). */
export type SituacaoConversa = 'aqui' | 'em_atendimento' | 'aguardando';

export interface ConversaAberta {
  /** URL já validada, ou null (resposta fora do contrato). */
  url: string | null;
  situacao: SituacaoConversa;
  /** Setor em que a conversa está; null se não veio. */
  setorAtualId: number | null;
}

/**
 * POST da conversa do setor. Mesmo quando o backend recusa a troca de setor a `url` vem (a conversa existente).
 * Situação ausente ou desconhecida = `aqui` (o comportamento de antes: navegar direto).
 */
export async function abrirConversaChat(setorId: number): Promise<ConversaAberta> {
  const r = await api.post<{ url?: unknown; situacao?: unknown; setorAtualId?: unknown }>('/motorista/chat/conversa', { setorId });
  const situacao = r?.situacao === 'em_atendimento' || r?.situacao === 'aguardando' ? r.situacao : 'aqui';
  const setorAtualId = Number.isInteger(r?.setorAtualId) ? (r.setorAtualId as number) : null;
  return { url: urlConversaValida(r?.url), situacao, setorAtualId };
}

/** Aviso quando a conversa ficou com outra equipe; null quando está no setor tocado. */
export function avisoConversa(situacao: SituacaoConversa, nomeSetor: string | undefined): string | null {
  if (situacao === 'aqui') return null;
  const equipe = nomeSetor ? `a equipe ${nomeSetor}` : 'outra equipe';
  return situacao === 'em_atendimento'
    ? `Sua conversa está com ${equipe}. Continue por aqui.`
    : `Sua conversa está aguardando ${equipe}. Continue por aqui.`;
}
