// Detalhe da campanha — tipo "Melhor extrato" (PLANO-MELHOR-EXTRATO E8, tela 11):
// selo do tipo, 4 cards, tabela com turnos válidos/trabalhados/valor e abas sem
// "Abaixo do corte". A nota ponderada segue como era.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CampanhaDetalhePage from './page';
import { parseCampanhaDetalhe, parseRanking } from '@/lib/hub/campanhas-dto';
import { toast } from 'sonner';

// Router estável: um objeto novo a cada render refaria o `carregar` e desfaria a troca otimista.
const router = { push: vi.fn(), replace: vi.fn() };
vi.mock('next/navigation', () => ({
  useParams: () => ({ id: '9' }),
  useRouter: () => router,
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock('@/contexts/hub-auth-context', () => ({ useHubAuth: () => ({ permissoes: ['campanhas.gerir'] }) }));

const mockCampanha = vi.fn();
const mockRanking = vi.fn();
const mockVis = vi.fn();
const mockData = vi.fn();
const mockDesc = vi.fn();
const mockReat = vi.fn();
const mockOpcoes = vi.fn();
vi.mock('@/lib/hub/campanhas-api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/hub/campanhas-api')>('@/lib/hub/campanhas-api');
  return {
    ...actual,
    obterCampanha: (...a: unknown[]) => mockCampanha(...a),
    obterRanking: (...a: unknown[]) => mockRanking(...a),
    obterVencedores: vi.fn().mockResolvedValue([]),
    baixarRankingCsv: vi.fn(),
    atualizarVisibilidadeCampanha: (...a: unknown[]) => mockVis(...a),
    alterarDataPremio: (...a: unknown[]) => mockData(...a),
    desconsiderarTurnos: (...a: unknown[]) => mockDesc(...a),
    reativarTurno: (...a: unknown[]) => mockReat(...a),
    obterOpcoes: (...a: unknown[]) => mockOpcoes(...a),
  };
});

const BASE = {
  id: 9,
  nome: 'Melhor extrato — 2ª quinzena',
  situacao: 'em_andamento',
  dataInicio: '2099-11-16',
  dataFim: '2099-11-30',
  pracas: ['SAO PAULO'],
  turnos: null,
  modais: null,
  minTurnos: 8,
  premiosPendentes: 0,
  dadosAte: '2099-11-21',
  descricao: '',
  premios: [],
  avisar: true,
};

const EXTRATO = {
  ...BASE,
  tipo: 'extrato',
  categorias: ['Corridas concluidas', 'familia:promocao'],
  minTurnosBase: 'validos',
  pesos: { aceitacao: 0, conclusao: 0, tempo: 0, pedidos: 0 },
  cortes: { aceitacao: 0.9, conclusao: null, tempo: 0.7, pedidos: null },
  contagem: { classificado: 2, abaixoCorte: 0, semMinimo: 1, semModal: 0, turnos: 29, turnosValidos: 22, valorCentavos: 330000 },
};

const LINHA = { modal: 'MOTO', aceitacao: null, conclusao: null, tempo: null, pedidos: null, nota: null, motivoCorte: [] };
const RANKING = {
  classificado: [
    { ...LINHA, posicao: 1, posicaoAnterior: 1, entregadorId: 1, nome: 'Marcos Vinícius Andrade', situacao: 'classificado', turnosValidos: 14, turnos: 15, valorCentavos: 203140 },
    { ...LINHA, posicao: 2, posicaoAnterior: 3, entregadorId: 2, nome: 'Juliana Pereira Lima', situacao: 'classificado', turnosValidos: 6, turnos: 10, valorCentavos: 96860 },
  ],
  sem_minimo: [
    { ...LINHA, posicao: null, posicaoAnterior: null, entregadorId: 3, nome: 'Rafael Souza', situacao: 'sem_minimo', turnosValidos: 2, turnos: 4, valorCentavos: 30000 },
  ],
};

beforeEach(() => {
  mockCampanha.mockReset();
  mockRanking.mockReset();
  mockVis.mockReset();
  mockData.mockReset();
  mockDesc.mockReset();
  mockReat.mockReset();
  mockOpcoes.mockReset();
  mockRanking.mockImplementation((_id: number, situacao: keyof typeof RANKING) =>
    Promise.resolve(
      parseRanking({ itens: RANKING[situacao] ?? [], contagem: EXTRATO.contagem, pagina: 1, porPagina: 50 })
    )
  );
});

describe('detalhe — Melhor extrato', () => {
  it('selo do tipo, 4 cards com totais da contagem e regras do extrato', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(EXTRATO));
    render(<CampanhaDetalhePage />);
    expect(await screen.findAllByText('Melhor extrato')).not.toHaveLength(0);
    expect(screen.getByText('Participantes')).toBeInTheDocument();
    expect(screen.getByText('Classificados', { selector: 'div,span,p,h3,h4' })).toBeInTheDocument();
    // vem de contagem: 22 de 29 → 75,9%; R$ 3.300,00
    await waitFor(() => expect(screen.getByText('75,9%')).toBeInTheDocument());
    expect(screen.getByText(/3\.300,00/)).toBeInTheDocument();
    // regras travadas
    expect(screen.getByText('Critério do turno')).toBeInTheDocument();
    expect(screen.getByText(/Taxa de aceitação ≥ 90%/)).toBeInTheDocument();
    expect(screen.getByText(/Promoção/)).toBeInTheDocument();
    expect(screen.getByText(/mín\. 8 turnos válidos/)).toBeInTheDocument();
  });

  it('extrato apurando com o fechamento (fim + 3) já passado: "fecha sozinha na próxima importação", sem data', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...EXTRATO, situacao: 'apurando', dataInicio: '2020-01-01', dataFim: '2020-01-10' }));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText(/fecha sozinha na próxima importação/)).toBeInTheDocument();
    expect(screen.queryByText(/fecha sozinha em/)).not.toBeInTheDocument();
  });

  it('tabela do extrato: colunas, valor em R$, variação; sem aba "Abaixo do corte"', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(EXTRATO));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Marcos Vinícius Andrade')).toBeInTheDocument();
    for (const col of ['Pos.', 'Motorista', 'Turnos válidos', 'Trabalhados', 'Valor somado', 'Variação']) {
      expect(screen.getByRole('columnheader', { name: col })).toBeInTheDocument();
    }
    expect(screen.getByText(/2\.031,40/)).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Abaixo do corte/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Nota' })).not.toBeInTheDocument();
    // Juliana subiu de 3º para 2º
    expect(screen.getByText('subiu')).toBeInTheDocument();
  });

  it('aba "Sem o mínimo" lista quem não chegou lá, sem posição', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(EXTRATO));
    render(<CampanhaDetalhePage />);
    await screen.findByText('Marcos Vinícius Andrade');
    fireEvent.click(screen.getByRole('tab', { name: /Sem o mínimo · 1/ }));
    expect(await screen.findByText('Rafael Souza')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Sem modal · 0/ })).toBeInTheDocument();
  });
});

describe('detalhe — nota ponderada', () => {
  it('segue com os cards e colunas de sempre', async () => {
    mockCampanha.mockResolvedValue(
      parseCampanhaDetalhe({
        ...BASE,
        tipo: 'nota',
        pesos: { aceitacao: 50, conclusao: 50, tempo: 0, pedidos: 0 },
        cortes: { aceitacao: null, conclusao: null, tempo: null, pedidos: null },
        contagem: { classificado: 0, abaixoCorte: 0, semMinimo: 0, semModal: 0 },
        notaCorteTop10: null,
      })
    );
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Nota de corte do top 10')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Abaixo do corte/ })).toBeInTheDocument();
    expect(screen.getByText('Nota ponderada')).toBeInTheDocument();
  });
});

describe('detalhe — visibilidade no app', () => {
  const SW = { name: 'Motoristas veem esta campanha no app' };

  it('selo "Oculta no app" e liga o interruptor chamando a API', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(EXTRATO));
    mockVis.mockResolvedValue({ id: 9, visivelApp: true });
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Oculta no app')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', SW));
    await waitFor(() => expect(screen.getByRole('switch', SW)).toHaveAttribute('aria-checked', 'true'));
    expect(mockVis.mock.calls).toEqual([[9, true]]);
    expect(await screen.findByText('Visível no app')).toBeInTheDocument();
  });

  it('API falha: reverte o interruptor e mostra toast de erro', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(EXTRATO));
    mockVis.mockRejectedValue(new Error('boom'));
    render(<CampanhaDetalhePage />);
    await screen.findByText('Oculta no app');
    fireEvent.click(screen.getByRole('switch', SW));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.getByRole('switch', SW)).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Oculta no app')).toBeInTheDocument();
  });

  it('cancelada: sem interruptor', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...EXTRATO, situacao: 'cancelada', motivoCancelamento: 'x' }));
    render(<CampanhaDetalhePage />);
    await screen.findByText(/Motivo: x/);
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.queryByText('Oculta no app')).not.toBeInTheDocument();
    expect(screen.queryByText('Visível no app')).not.toBeInTheDocument();
  });
});

describe('detalhe — 0133: descarte, data do prêmio e categorias da nota', () => {
  const NOTA = {
    ...BASE, tipo: 'nota', pesos: { aceitacao: 50, conclusao: 50, tempo: 0, pedidos: 0 },
    cortes: { aceitacao: null, conclusao: null, tempo: null, pedidos: null },
    contagem: { classificado: 0, abaixoCorte: 0, semMinimo: 0, semModal: 0 }, notaCorteTop10: null,
    descarteTurnoMin: 5, dataPremio: null, categorias: ['Bônus X'],
  };

  it('mostra descarte, categorias da nota e "Não definida"; Alterar data chama a API com a data nova', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(NOTA));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    mockData.mockResolvedValue(undefined);
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Turnos de até 5 min sem corridas não contam')).toBeInTheDocument();
    expect(screen.getByText('Não definida')).toBeInTheDocument();
    expect(screen.getByText('Lançamentos exigidos no turno')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Alterar data' }));
    fireEvent.change(await screen.findByLabelText('Nova data'), { target: { value: '2099-12-05' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(mockData).toHaveBeenCalledWith(9, '2099-12-05'));
  });

  it('descarte 0 = "Nenhum turno descartado"; cancelada não tem "Alterar data"', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, descarteTurnoMin: 0, dataPremio: '2099-12-05', situacao: 'cancelada' }));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Nenhum turno descartado')).toBeInTheDocument();
    expect(screen.getByText('05/12/2099')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Alterar data' })).not.toBeInTheDocument();
  });

  it('encerrada com todos os prêmios pagos/entregues: sem "Alterar data" (R5)', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, situacao: 'encerrada', premiosPendentes: 0 }));
    render(<CampanhaDetalhePage />);
    await screen.findByText('Turnos de até 5 min sem corridas não contam');
    expect(screen.queryByRole('button', { name: 'Alterar data' })).not.toBeInTheDocument();
  });

  it('encerrada com prêmio pendente: "Alterar data" continua', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, situacao: 'encerrada', premiosPendentes: 2 }));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByRole('button', { name: 'Alterar data' })).toBeInTheDocument();
  });
});

describe('detalhe — 0134: turnos desconsiderados', () => {
  const NOTA = {
    ...BASE, tipo: 'nota', pesos: { aceitacao: 50, conclusao: 50, tempo: 0, pedidos: 0 },
    cortes: { aceitacao: null, conclusao: null, tempo: null, pedidos: null },
    contagem: { classificado: 0, abaixoCorte: 0, semMinimo: 0, semModal: 0 }, notaCorteTop10: null,
    descarteTurnoMin: 5, dataPremio: null, categorias: null, turnos: ['ALMOCO', 'JANTAR'],
  };
  const TURNO = { id: 3, data: '2099-11-20', periodo: 'JANTAR', motivo: 'Chuva forte', criadoPor: 'Ana R.', criadoEm: '2099-11-20T10:00:00Z' };

  it('vazio mostra "Nenhum"; com item lista dia, turno, motivo e autor', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(NOTA));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    const { unmount } = render(<CampanhaDetalhePage />);
    expect(await screen.findByText('Turnos desconsiderados')).toBeInTheDocument();
    expect(screen.getByText('Nenhum')).toBeInTheDocument();
    unmount();
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, turnosDesconsiderados: [TURNO] }));
    render(<CampanhaDetalhePage />);
    expect(await screen.findByText(/20\/11 · JANTAR — Chuva forte/)).toBeInTheDocument();
    expect(screen.getByText('por Ana R.')).toBeInTheDocument();
  });

  it('Reativar pede confirmação e chama a API com o id do turno', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, turnosDesconsiderados: [TURNO] }));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    mockReat.mockResolvedValue(undefined);
    render(<CampanhaDetalhePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reativar' }));
    expect(mockReat).not.toHaveBeenCalled();
    await waitFor(() => expect(mockRanking).toHaveBeenCalled());
    const buscas = mockRanking.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar reativação' }));
    await waitFor(() => expect(mockReat).toHaveBeenCalledWith(9, 3));
    // a tabela do ranking é rebuscada (E2E 30/11: ficava com os números velhos até recarregar a página)
    await waitFor(() => expect(mockRanking.mock.calls.length).toBeGreaterThan(buscas));
  });

  it('Desconsiderar turno: abre o diálogo com os turnos da campanha e envia dia, turno e motivo', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(NOTA));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    mockDesc.mockResolvedValue({ turnos: [], novos: ['JANTAR'] });
    render(<CampanhaDetalhePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Desconsiderar turno' }));
    fireEvent.change(await screen.findByLabelText('Dia'), { target: { value: '2099-11-20' } });
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'Chuva forte' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'JANTAR' }));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Desconsiderar turno' }).at(-1)).toBeEnabled());
    const buscas = mockRanking.mock.calls.length;
    fireEvent.click(screen.getAllByRole('button', { name: 'Desconsiderar turno' }).at(-1)!);
    await waitFor(() => expect(mockDesc).toHaveBeenCalledWith(9, { data: '2099-11-20', periodos: ['JANTAR'], motivo: 'Chuva forte' }));
    await waitFor(() => expect(mockRanking.mock.calls.length).toBeGreaterThan(buscas));
    // o toast conta o que o banco gravou (`novos`), não o que foi pedido
    expect(toast.success).toHaveBeenCalledWith('1 turno desconsiderado. O ranking foi recalculado.');
    expect(mockOpcoes).not.toHaveBeenCalled();
  });

  it('Desconsiderar turno: nada novo (outro usuário já desconsiderou) → aviso, não sucesso', async () => {
    vi.mocked(toast.success).mockClear();
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe(NOTA));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    mockDesc.mockResolvedValue({ turnos: [], novos: [] });
    render(<CampanhaDetalhePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Desconsiderar turno' }));
    fireEvent.change(await screen.findByLabelText('Dia'), { target: { value: '2099-11-20' } });
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'Chuva forte' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'JANTAR' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Desconsiderar turno' }).at(-1)!);
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith('Esses turnos já estavam desconsiderados. Nada mudou.'));
    expect(toast.success).not.toHaveBeenCalledWith(expect.stringContaining('desconsiderado'));
  });

  it('campanha para todos os turnos: busca as opções ao abrir', async () => {
    mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, turnos: null }));
    mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
    mockOpcoes.mockResolvedValue({ pracas: [], turnos: ['MANHA'], modais: [], coberturaPedidos: null, alcance: { rodaram: 0, semModal: 0 } });
    render(<CampanhaDetalhePage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Desconsiderar turno' }));
    await waitFor(() => expect(mockOpcoes).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('checkbox', { name: 'MANHA' })).toBeInTheDocument();
  });

  it('sem botões em campanha cancelada ou encerrada', async () => {
    for (const situacao of ['cancelada', 'encerrada']) {
      mockCampanha.mockResolvedValue(parseCampanhaDetalhe({ ...NOTA, situacao, turnosDesconsiderados: [TURNO] }));
      mockRanking.mockResolvedValue(parseRanking({ itens: [], contagem: {}, pagina: 1, porPagina: 50 }));
      const { unmount } = render(<CampanhaDetalhePage />);
      await screen.findByText(/JANTAR — Chuva forte/);
      expect(screen.queryByRole('button', { name: 'Desconsiderar turno' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Reativar' })).not.toBeInTheDocument();
      unmount();
    }
  });
});
