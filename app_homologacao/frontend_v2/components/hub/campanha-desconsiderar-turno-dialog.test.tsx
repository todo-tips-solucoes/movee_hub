// campanhas do motorista (0134) — desconsiderar turno: dia na faixa + turno + motivo 3..200.

import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { CampanhaDesconsiderarTurnoDialog } from './campanha-desconsiderar-turno-dialog';
import { escolherNoSelect } from '@/lib/test-helpers/select';
import { CampanhaApiError } from '@/lib/hub/campanhas-api';

function abrir(onConfirmar = vi.fn().mockResolvedValue(undefined)) {
  render(
    <CampanhaDesconsiderarTurnoDialog
      open
      onOpenChange={() => {}}
      dataInicio="2099-11-16"
      dataFim="2099-11-30"
      turnos={['ALMOCO', 'JANTAR']}
      onConfirmar={onConfirmar}
    />
  );
  return onConfirmar;
}
const botao = () => screen.getAllByRole('button', { name: 'Desconsiderar turno' }).at(-1)!;
const dia = (v: string) => fireEvent.change(screen.getByLabelText('Dia'), { target: { value: v } });
const motivo = (v: string) => fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: v } });
const turno = (nome: string) => escolherNoSelect('Turno', nome);

describe('CampanhaDesconsiderarTurnoDialog', () => {
  it('só habilita com dia na faixa, turno escolhido e motivo de 3+ caracteres', async () => {
    abrir();
    expect(botao()).toBeDisabled();
    dia('2099-12-05'); // fora da faixa
    motivo('Chuva');
    await turno('JANTAR');
    expect(botao()).toBeDisabled();
    dia('2099-11-20');
    expect(botao()).toBeEnabled();
    motivo('ab');
    expect(botao()).toBeDisabled();
  });

  it('envia dia, turno e motivo aparado; o campo de data carrega min/max da campanha', async () => {
    const onConfirmar = abrir();
    expect(screen.getByLabelText('Dia')).toHaveAttribute('min', '2099-11-16');
    expect(screen.getByLabelText('Dia')).toHaveAttribute('max', '2099-11-30');
    dia('2099-11-20');
    motivo('  Chuva forte  ');
    await turno('ALMOCO');
    fireEvent.click(botao());
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledWith({ data: '2099-11-20', periodo: 'ALMOCO', motivo: 'Chuva forte' }));
  });

  it('erro da API aparece e o botão volta a poder enviar', async () => {
    abrir(vi.fn().mockRejectedValue(new CampanhaApiError(409, 'A situação da campanha mudou', 'CAMPANHA_SITUACAO_INVALIDA')));
    dia('2099-11-20');
    motivo('Chuva forte');
    await turno('JANTAR');
    fireEvent.click(botao());
    expect(await screen.findByRole('alert')).toHaveTextContent('A situação da campanha mudou');
    expect(botao()).toBeEnabled();
  });
});
