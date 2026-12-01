'use client';

// campanhas do motorista (0134) — "Desconsiderar turno": dia + turno + motivo. O par sai do ranking de
// TODOS os participantes e o ranking é recalculado na hora; dá para reativar até a campanha encerrar.

import { useId, useRef, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SelectFiltro } from '@/components/hub/select-filtro';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { CampanhaApiError } from '@/lib/hub/campanhas-api';
import { cn } from '@/lib/utils';

export const MOTIVO_TURNO_MIN = 3;
export const MOTIVO_TURNO_MAX = 200;

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dataInicio: string;
  dataFim: string;
  /** Turnos que o usuário pode escolher (os da campanha, ou os das opções quando ela vale para todos). */
  turnos: string[];
  onConfirmar: (corpo: { data: string; periodo: string; motivo: string }) => Promise<void>;
}

function Conteudo({ dataInicio, dataFim, turnos, onConfirmar, onOpenChange }: Omit<Props, 'open'>) {
  const id = useId();
  const [data, setData] = useState('');
  const [periodo, setPeriodo] = useState('');
  const [motivo, setMotivo] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const emVoo = useRef(false);
  const opcoes = turnos.map((t) => ({ value: t, label: t }));
  const dataOk = data >= dataInicio && data <= dataFim;
  const valido = dataOk && periodo !== '' && motivo.trim().length >= MOTIVO_TURNO_MIN && motivo.length <= MOTIVO_TURNO_MAX;

  async function confirmar() {
    if (emVoo.current || !valido) return;
    emVoo.current = true;
    setEnviando(true);
    setErro(null);
    try {
      await onConfirmar({ data, periodo, motivo: motivo.trim() });
    } catch (e) {
      setErro(e instanceof CampanhaApiError ? e.message : 'Não foi possível desconsiderar o turno.');
      emVoo.current = false;
      setEnviando(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Desconsiderar turno</DialogTitle>
        <DialogDescription>
          O turno sai do ranking de todos os participantes e o ranking é recalculado agora. Dá para reativar até a
          campanha encerrar.
        </DialogDescription>
      </DialogHeader>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-data`} className="text-sm font-medium">Dia</label>
        <Input id={`${id}-data`} type="date" className="min-h-11 sm:min-h-8 sm:w-48" value={data} min={dataInicio} max={dataFim}
          disabled={enviando} onChange={(e) => setData(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${id}-turno`} className="text-sm font-medium">Turno</label>
        <SelectFiltro id={`${id}-turno`} value={periodo} onChange={setPeriodo} opcoes={opcoes} placeholder="Escolha o turno"
          disabled={enviando} className="min-h-11 w-full sm:min-h-8 sm:w-64" />
      </div>
      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between">
          <label htmlFor={`${id}-motivo`} className="text-sm font-medium">Motivo (obrigatório)</label>
          <span className={cn('text-xs', motivo.length > MOTIVO_TURNO_MAX ? 'text-destructive' : 'text-muted-foreground')}>
            {motivo.length}/{MOTIVO_TURNO_MAX}
          </span>
        </div>
        <textarea
          id={`${id}-motivo`}
          value={motivo}
          maxLength={MOTIVO_TURNO_MAX}
          disabled={enviando}
          onChange={(e) => setMotivo(e.target.value)}
          rows={3}
          placeholder={`Ex.: chuva forte, app fora do ar (mínimo ${MOTIVO_TURNO_MIN} caracteres).`}
          className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 md:text-sm dark:bg-input/30"
        />
      </div>
      {erro && (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          {erro}
        </p>
      )}
      <DialogFooter>
        <Button variant="outline" className="min-h-11 sm:min-h-8" onClick={() => onOpenChange(false)} disabled={enviando}>
          Voltar
        </Button>
        <Button className="min-h-11 sm:min-h-8" onClick={confirmar} disabled={!valido || enviando}>
          {enviando && <Loader2 className="mr-2 size-4 motion-safe:animate-spin" aria-hidden="true" />}
          Desconsiderar turno
        </Button>
      </DialogFooter>
    </>
  );
}

export function CampanhaDesconsiderarTurnoDialog({ open, onOpenChange, ...resto }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <Conteudo {...resto} onOpenChange={onOpenChange} />
      </DialogContent>
    </Dialog>
  );
}
