// campanhas do motorista (0134/0145) — desconsiderar turnos: dia na faixa + 1..N turnos (checkbox) + motivo 3..200.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CampanhaDesconsiderarTurnoDialog } from './campanha-desconsiderar-turno-dialog';
import { CampanhaApiError } from '@/lib/hub/campanhas-api';

function abrir(
  onConfirmar = vi.fn().mockResolvedValue(undefined),
  jaDesconsiderados: { data: string; periodo: string }[] = []
) {
  render(
    <CampanhaDesconsiderarTurnoDialog
      open
      onOpenChange={() => {}}
      dataInicio="2099-11-16"
      dataFim="2099-11-30"
      turnos={['ALMOCO', 'JANTAR', 'MADRUGADA']}
      jaDesconsiderados={jaDesconsiderados}
      onConfirmar={onConfirmar}
    />
  );
  return onConfirmar;
}
const botao = () => screen.getAllByRole('button', { name: /^Desconsiderar turnos?$/ }).at(-1)!;
const dia = (v: string) => fireEvent.change(screen.getByLabelText('Dia'), { target: { value: v } });
const motivo = (v: string) => fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: v } });
const marcar = (nome: string) => fireEvent.click(screen.getByRole('checkbox', { name: nome }));

describe('CampanhaDesconsiderarTurnoDialog', () => {
  it('nada marcado: desabilitado; só habilita com dia na faixa, turno marcado e motivo de 3+ caracteres', () => {
    abrir();
    expect(screen.getByRole('checkbox', { name: 'Todos' })).not.toBeChecked();
    expect(screen.getByRole('checkbox', { name: 'JANTAR' })).not.toBeChecked();
    dia('2099-12-05'); // fora da faixa
    motivo('Chuva');
    marcar('JANTAR');
    expect(botao()).toBeDisabled();
    dia('2099-11-20');
    expect(botao()).toBeEnabled();
    motivo('ab');
    expect(botao()).toBeDisabled();
    motivo('Chuva');
    marcar('JANTAR'); // desmarca o último: volta a nada marcado (não vira "Todos")
    expect(screen.getByRole('checkbox', { name: 'Todos' })).not.toBeChecked();
    expect(botao()).toBeDisabled();
  });

  it('marcar 2 envia os períodos na ordem marcada, com motivo aparado; botão no plural', async () => {
    const onConfirmar = abrir();
    expect(screen.getByLabelText('Dia')).toHaveAttribute('min', '2099-11-16');
    expect(screen.getByLabelText('Dia')).toHaveAttribute('max', '2099-11-30');
    dia('2099-11-20');
    motivo('  Chuva forte  ');
    marcar('JANTAR');
    expect(screen.getAllByRole('button', { name: 'Desconsiderar turno' }).length).toBeGreaterThan(0);
    marcar('ALMOCO');
    expect(botao()).toHaveTextContent('Desconsiderar turnos');
    fireEvent.click(botao());
    await waitFor(() =>
      expect(onConfirmar).toHaveBeenCalledWith({ data: '2099-11-20', periodos: ['JANTAR', 'ALMOCO'], motivo: 'Chuva forte' })
    );
  });

  it('"Todos" envia todas as opções', async () => {
    const onConfirmar = abrir();
    dia('2099-11-20');
    motivo('Chuva forte');
    marcar('Todos');
    fireEvent.click(botao());
    await waitFor(() =>
      expect(onConfirmar).toHaveBeenCalledWith({ data: '2099-11-20', periodos: ['ALMOCO', 'JANTAR', 'MADRUGADA'], motivo: 'Chuva forte' })
    );
  });

  it('já desconsiderados no dia somem das opções e a nota aparece; "Todos" não os inclui', async () => {
    const onConfirmar = abrir(undefined, [
      { data: '2099-11-20', periodo: 'JANTAR' },
      { data: '2099-11-21', periodo: 'ALMOCO' },
    ]);
    dia('2099-11-20');
    expect(screen.queryByRole('checkbox', { name: 'JANTAR' })).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'ALMOCO' })).toBeInTheDocument();
    expect(screen.getByText('Já desconsiderados neste dia: JANTAR.')).toBeInTheDocument();
    motivo('Chuva forte');
    marcar('Todos');
    fireEvent.click(botao());
    await waitFor(() =>
      expect(onConfirmar).toHaveBeenCalledWith({ data: '2099-11-20', periodos: ['ALMOCO', 'MADRUGADA'], motivo: 'Chuva forte' })
    );
  });

  it('trocar o dia remove da seleção o que deixou de ser opção', () => {
    abrir(undefined, [{ data: '2099-11-21', periodo: 'JANTAR' }]);
    dia('2099-11-20');
    motivo('Chuva forte');
    marcar('JANTAR');
    expect(botao()).toBeEnabled();
    dia('2099-11-21');
    expect(screen.queryByRole('checkbox', { name: 'JANTAR' })).not.toBeInTheDocument();
    expect(botao()).toBeDisabled();
  });

  it('todos os turnos do dia já desconsiderados: mensagem e botão desabilitado', () => {
    abrir(undefined, ['ALMOCO', 'JANTAR', 'MADRUGADA'].map((periodo) => ({ data: '2099-11-20', periodo })));
    dia('2099-11-20');
    motivo('Chuva forte');
    expect(screen.getByText('Todos os turnos deste dia já estão desconsiderados.')).toBeInTheDocument();
    expect(botao()).toBeDisabled();
  });

  it('erro da API aparece e o botão volta a poder enviar', async () => {
    abrir(vi.fn().mockRejectedValue(new CampanhaApiError(409, 'A situação da campanha mudou', 'CAMPANHA_SITUACAO_INVALIDA')));
    dia('2099-11-20');
    motivo('Chuva forte');
    marcar('JANTAR');
    fireEvent.click(botao());
    expect(await screen.findByRole('alert')).toHaveTextContent('A situação da campanha mudou');
    expect(botao()).toBeEnabled();
  });
});
