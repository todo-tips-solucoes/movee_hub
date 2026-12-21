// chat-motorista (FASE 6.2) — chamadas HTTP para `/api/v1/hub/chat-app`
// (docs/specs/chat-motorista/contracts/hub-chat-app.md). Molde de `campanhas-api.ts`.

import { HubApiError, codigoDoErro, criarRequest, mensagemPorCodigo } from './api';

const BASE = '/hub/chat-app';

export interface SetorChat {
  id: number;
  /** `null` = id gravado que não existe mais no CMV (o responsável vê e desmarca). */
  nome: string | null;
  noApp: boolean;
}

export interface SaudeChat {
  pendentes: number;
  comErro: number;
  semTelefone: number;
  cpfPendente: number;
  sincronizados: number;
  pedidoMaisAntigoEm: string | null;
  webhookUltimoEm: string | null;
  pushSemVinculo: number;
  pushAmbiguo: number;
}

export interface ChatApp {
  cmvDisponivel: boolean;
  setores: SetorChat[];
  gravadoEm: string | null;
  saude: SaudeChat;
}

export interface CorpoSalvarChatApp {
  setorIds: number[];
}

/** Literais de spec.md §Textos + os tokens do contrato. */
export const TEXTO_CMV_RECUSOU = 'O Chat Master Veloz recusou a alteração. Nada foi gravado.';
export const TEXTO_CMV_FORA =
  'Não foi possível falar com o Chat Master Veloz agora. Os setores abaixo são os últimos gravados.';
export const TEXTO_SALVO = 'Setores do chat atualizados.';

export const MENSAGENS_CHAT_APP: Record<string, string> = {
  NAO_AUTENTICADO: 'Sua sessão expirou. Faça login novamente.',
  ENTIDADE_NAO_SELECIONADA: 'Selecione uma entidade antes de continuar.',
  PERMISSAO_NEGADA: 'Você não tem permissão para esta ação.',
  FORA_DO_GRUPO_MOVEE: 'Esta tela só está disponível para o grupo Movee.',
  MODULO_DESABILITADO: 'O módulo Chat do app está desabilitado para esta empresa.',
  ERRO_SERVIDOR: 'Erro no servidor. Tente novamente em instantes.',
  LIMITE_EXCEDIDO: 'Muitas tentativas em pouco tempo. Aguarde alguns minutos.',
  CMV_RECUSOU: TEXTO_CMV_RECUSOU,
  CMV_INDISPONIVEL: 'Não foi possível falar com o Chat Master Veloz agora. Nada foi gravado; tente de novo em instantes.',
  CMV_DESLIGADO: 'O Chat Master Veloz ainda não foi ligado neste ambiente. Peça a quem cuida do servidor para configurar a integração.',
  SETOR_DESCONHECIDO: 'Algum setor não existe mais no Chat Master Veloz. Atualize a página e escolha de novo.',
  VALIDACAO: 'Confira o formulário: até 50 setores e saudação de 1 a 1000 caracteres.',
};

export class ChatAppApiError extends HubApiError {
  constructor(
    status: number,
    message: string,
    codigo?: string,
    /** Segundos do `Retry-After` (409/429), quando vier legível. */
    public readonly retryAfter?: number,
    /** 409 ATENDIMENTO_EM_OUTRA_EQUIPE: onde a conversa está (o backend não a moveu). */
    public readonly outraEquipe?: { situacao: string; setorAtualId: number | null }
  ) {
    super(status, message, codigo);
    this.name = 'ChatAppApiError';
  }
}

function segundosRetryAfter(headers?: Headers): number | undefined {
  const n = Number(headers?.get('Retry-After'));
  return Number.isFinite(n) && n > 0 ? Math.ceil(n) : undefined;
}

export const mensagemChatApp = (body: Record<string, unknown>, status: number): string =>
  mensagemPorCodigo(MENSAGENS_CHAT_APP, body, status);

const request = criarRequest(
  (status, body, headers) =>
    new ChatAppApiError(
      status,
      mensagemChatApp(body, status),
      codigoDoErro(body),
      segundosRetryAfter(headers),
      typeof body.situacao === 'string'
        ? { situacao: body.situacao, setorAtualId: Number.isInteger(body.setorAtualId) ? (body.setorAtualId as number) : null }
        : undefined
    )
);

export const obterChatApp = (): Promise<ChatApp> => request<ChatApp>(BASE);

/** O corpo é EXATAMENTE `{ setorIds }`: setor de entrada e saudação da conexão ficam só no painel do CMV. */
export const salvarChatApp = ({ setorIds }: CorpoSalvarChatApp): Promise<ChatApp> =>
  request<ChatApp>(BASE, { method: 'PUT', body: JSON.stringify({ setorIds }) });

// ── Chamar motorista (docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md F3) ──
// Permissão `chat_app.chamar_motorista`. O backend abre a conversa da conta×setor e devolve SÓ o ticket.

export interface SetorChamar {
  id: number;
  nome: string;
}

export interface ChamarMotoristaResposta {
  ticketId: number;
  /** `true` = a conversa do motorista já existia (nenhuma entrada nova no CMV). */
  reutilizada: boolean;
  /** Contato único: no sucesso a conversa está sempre no setor pedido. */
  situacao: 'aqui';
  setorAtualId: number;
  /** `true` = no setor pedido o atendimento já está com alguém; `false` = em Aguardando, para a equipe aceitar. */
  emAtendimento?: boolean;
}

export const listarSetoresChamar = (): Promise<{ setores: SetorChamar[] }> =>
  request<{ setores: SetorChamar[] }>(`${BASE}/setores-chamar`);

/** O corpo é EXATAMENTE `{ contaMotoristaId, setorId }`. */
export const chamarMotorista = ({ contaMotoristaId, setorId }: { contaMotoristaId: number; setorId: number }) =>
  request<ChamarMotoristaResposta>(`${BASE}/chamar`, {
    method: 'POST',
    body: JSON.stringify({ contaMotoristaId, setorId }),
  });

/** Códigos que só o "chamar" usa, ou que nele significam outra coisa que no PUT da config. */
const MENSAGENS_CHAMAR: Record<string, string> = {
  VALIDACAO: 'Escolha um setor e tente de novo.',
  CHAT_INDISPONIVEL: 'O chat do app não está disponível para este motorista (conta inativa ou fora do grupo Movee).',
  SETOR_NAO_PERMITIDO: 'Este setor não aparece mais no app. Feche, abra de novo e escolha outro.',
  CMV_RECUSOU: 'O Chat Master Veloz recusou abrir a conversa. Tente de novo em instantes.',
};

/** Mesmo texto do app do motorista (`frontend_motorista/lib/chat-externo.ts`). */
const OCUPADO = new Set(['CMV_OCUPADO', 'HUB_SEM_VAGA', 'CONVERSA_EM_ABERTURA']);
export const textoOcupado = (s: number) => `Muitas conversas novas agora. Tente de novo em ${s} segundos.`;

/** 409 do contato único: a conversa está com outra equipe e o hub não a move (decisão D2/D5 do operador). */
export function textoOutraEquipe(situacao: string, nomeSetor: string | undefined): string {
  const equipe = nomeSetor ? `a equipe ${nomeSetor}` : 'outra equipe';
  const estado = situacao === 'aguardando' ? 'aguardando' : 'em atendimento';
  return `Este motorista já está com ${equipe} (${estado}). Transfira pelo CMV se precisar.`;
}

/**
 * Falha do "chamar" → texto e quantos segundos segurar o botão (0 = não segura).
 * Ocupado sem `Retry-After` legível espera 30 s, o mesmo padrão do app.
 * `setores` (a lista que o diálogo já carregou) dá o nome do setor atual no 409 ATENDIMENTO_EM_OUTRA_EQUIPE.
 */
export function erroChamar(e: unknown, setores: SetorChamar[] = []): { texto: string; esperaSeg: number } {
  if (!(e instanceof ChatAppApiError)) return { texto: 'Não foi possível chamar o motorista. Tente de novo.', esperaSeg: 0 };
  if (e.codigo === 'ATENDIMENTO_EM_OUTRA_EQUIPE') {
    const nome = setores.find((s) => s.id === e.outraEquipe?.setorAtualId)?.nome;
    return { texto: textoOutraEquipe(e.outraEquipe?.situacao ?? '', nome), esperaSeg: 0 };
  }
  if (e.codigo && OCUPADO.has(e.codigo)) {
    const s = e.retryAfter ?? 30;
    return { texto: textoOcupado(s), esperaSeg: s };
  }
  if (e.codigo && MENSAGENS_CHAMAR[e.codigo]) return { texto: MENSAGENS_CHAMAR[e.codigo], esperaSeg: 0 };
  return { texto: e.message, esperaSeg: 0 };
}
