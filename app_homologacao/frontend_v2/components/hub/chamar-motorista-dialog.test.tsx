// Chamar motorista (PLANO-CHAMAR-MOTORISTA F3): sem conta, sucesso nova/reutilizada, 429 com espera, 503, 409 outra equipe,
// trava de duplo clique. O gate de permissão é testado na ficha (motoristas/[id]/page.test.tsx).
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChamarMotorista, TEXTO_SEM_CONTA } from './chamar-motorista-dialog';
import { ChatAppApiError, MENSAGENS_CHAT_APP } from '@/lib/hub/chat-app-api';
import { escolherNoSelect } from '@/lib/test-helpers/select';

const mockListar = vi.fn();
const mockChamar = vi.fn();
vi.mock('@/lib/hub/chat-app-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/hub/chat-app-api')>('@/lib/hub/chat-app-api');
  return {
    ...actual,
    listarSetoresChamar: (...a: unknown[]) => mockListar(...a),
    chamarMotorista: (...a: unknown[]) => mockChamar(...a),
  };
});

beforeEach(() => {
  mockListar.mockReset().mockResolvedValue({ setores: [{ id: 3, nome: 'Financeiro' }, { id: 16, nome: 'Operacional' }] });
  mockChamar.mockReset();
});
afterEach(() => vi.useRealTimers());

async function abrirEEscolher() {
  fireEvent.click(screen.getByRole('button', { name: 'Chamar motorista' }));
  await screen.findByRole('combobox', { name: 'Setor' });
  await escolherNoSelect('Setor', 'Operacional');
}
const confirmar = () => screen.getAllByRole('button', { name: 'Chamar motorista' }).at(-1)!;

describe('ChamarMotorista', () => {
  it('sem conta vinculada: botão desabilitado com a explicação no title', () => {
    render(<ChamarMotorista contaMotoristaId={null} />);
    const b = screen.getByRole('button', { name: 'Chamar motorista' });
    expect(b).toBeDisabled();
    expect(b).toHaveAttribute('title', TEXTO_SEM_CONTA);
  });

  it('conversa nova: mostra o nº do atendimento e a orientação, sem selo', async () => {
    mockChamar.mockResolvedValue({ ticketId: 4321, reutilizada: false });
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    const ok = await screen.findByRole('status');
    expect(ok).toHaveTextContent('Atendimento nº 4321 aberto no Chat Master Veloz.');
    expect(ok).toHaveTextContent('Ele está em Aguardando no setor escolhido: aceite no Chat Master Veloz e escreva para o motorista.');
    expect(screen.queryByText('Conversa já aberta')).toBeNull();
    expect(mockChamar).toHaveBeenCalledWith({ contaMotoristaId: 7, setorId: 16 });
    expect(ok.querySelector('a')).toBeNull(); // sem link para o painel do CMV
  });

  it('atendimento já com alguém do setor: diz isso em vez de mandar aceitar', async () => {
    mockChamar.mockResolvedValue({ ticketId: 99, reutilizada: true, emAtendimento: true });
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    const ok = await screen.findByRole('status');
    expect(ok).toHaveTextContent('Ele já está em atendimento com alguém deste setor no Chat Master Veloz.');
    expect(ok).not.toHaveTextContent('Aguardando');
  });

  it('conversa reutilizada: selo "Conversa já aberta"', async () => {
    mockChamar.mockResolvedValue({ ticketId: 99, reutilizada: true });
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    expect(await screen.findByText('Conversa já aberta')).toBeInTheDocument();
  });

  it('duplo clique gera uma chamada só', async () => {
    let resolver: (v: unknown) => void = () => {};
    mockChamar.mockReturnValue(new Promise((r) => (resolver = r)));
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    const b = confirmar();
    fireEvent.click(b);
    fireEvent.click(b);
    expect(await screen.findByText('Abrindo…')).toBeInTheDocument();
    await act(async () => resolver({ ticketId: 1, reutilizada: false }));
    expect(mockChamar).toHaveBeenCalledTimes(1);
  });

  it('429 CMV_OCUPADO: texto com o Retry-After e botão segurado até passar', async () => {
    mockChamar.mockRejectedValue(new ChatAppApiError(429, 'x', 'CMV_OCUPADO', 2));
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    expect(await screen.findByRole('alert')).toHaveTextContent('Muitas conversas novas agora. Tente de novo em 2 segundos.');
    expect(confirmar()).toBeDisabled();
    await waitFor(() => expect(confirmar()).toBeEnabled(), { timeout: 3500 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('503 CMV_DESLIGADO: mensagem existente da tela "Chat do app"', async () => {
    mockChamar.mockRejectedValue(new ChatAppApiError(503, MENSAGENS_CHAT_APP.CMV_DESLIGADO, 'CMV_DESLIGADO'));
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    expect(await screen.findByRole('alert')).toHaveTextContent(MENSAGENS_CHAT_APP.CMV_DESLIGADO);
    expect(confirmar()).toBeEnabled();
  });

  it.each([
    ['em_atendimento', 'em atendimento'],
    ['aguardando', 'aguardando'],
  ])('409 ATENDIMENTO_EM_OUTRA_EQUIPE (%s): diz com qual equipe está, sem segurar o botão', async (situacao, estado) => {
    mockChamar.mockRejectedValue(
      new ChatAppApiError(409, 'x', 'ATENDIMENTO_EM_OUTRA_EQUIPE', undefined, { situacao, setorAtualId: 3 })
    );
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    const alertas = await screen.findAllByRole('alert');
    expect(alertas).toHaveLength(1); // anúncio único
    expect(alertas[0]).toHaveTextContent(
      `Este motorista já está com a equipe Financeiro (${estado}). Transfira pelo CMV se precisar.`
    );
    expect(screen.queryByRole('status')).toBeNull();
    expect(confirmar()).toBeEnabled();
  });

  it('sem setor escolhido o confirmar fica desabilitado', async () => {
    render(<ChamarMotorista contaMotoristaId={7} />);
    fireEvent.click(screen.getByRole('button', { name: 'Chamar motorista' }));
    await screen.findByRole('combobox', { name: 'Setor' });
    expect(confirmar()).toBeDisabled();
  });

  it('sucesso leva o foco para "Fechar"', async () => {
    mockChamar.mockResolvedValue({ ticketId: 5, reutilizada: false });
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    await screen.findByRole('status');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Fechar' })).toHaveFocus());
  });

  it('resposta da abertura anterior não aparece no diálogo reaberto', async () => {
    let resolver: (v: unknown) => void = () => {};
    mockChamar.mockReturnValue(new Promise((r) => (resolver = r)));
    render(<ChamarMotorista contaMotoristaId={7} />);
    await abrirEEscolher();
    fireEvent.click(confirmar());
    await screen.findByText('Abrindo…');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText('Abrindo…')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Chamar motorista' }));
    await screen.findByRole('combobox', { name: 'Setor' });
    await act(async () => resolver({ ticketId: 77, reutilizada: false })); // chega com o diálogo NOVO aberto
    expect(screen.queryByText(/Atendimento nº 77/)).toBeNull();
  });
});
