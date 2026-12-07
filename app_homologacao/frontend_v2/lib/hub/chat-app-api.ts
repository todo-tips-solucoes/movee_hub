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
  saudacao: string;
  gravadoEm: string | null;
  saude: SaudeChat;
}

export interface CorpoSalvarChatApp {
  setorIds: number[];
  saudacao: string;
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
  constructor(status: number, message: string, codigo?: string) {
    super(status, message, codigo);
    this.name = 'ChatAppApiError';
  }
}

export const mensagemChatApp = (body: Record<string, unknown>, status: number): string =>
  mensagemPorCodigo(MENSAGENS_CHAT_APP, body, status);

const request = criarRequest(
  (status, body) => new ChatAppApiError(status, mensagemChatApp(body, status), codigoDoErro(body))
);

export const obterChatApp = (): Promise<ChatApp> => request<ChatApp>(BASE);

/** O corpo é EXATAMENTE `{ setorIds, saudacao }` (o backend lê por whitelist). */
export const salvarChatApp = ({ setorIds, saudacao }: CorpoSalvarChatApp): Promise<ChatApp> =>
  request<ChatApp>(BASE, { method: 'PUT', body: JSON.stringify({ setorIds, saudacao }) });
