import { useId } from 'react';
import { AlertCircle } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { alternarSelecao } from '@/lib/hub/campanhas-form';

export function Erro({ id, texto }: { id: string; texto?: string }) {
  if (!texto) return null;
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-sm font-medium text-destructive">
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      {texto}
    </p>
  );
}

/** Multiseleção com "Todas/Todos" (= null) — praça, turno, modal. */
export function GrupoSelecao({
  legenda,
  todos,
  opcoes,
  valor,
  onChange,
  erro,
  nota,
  permiteVazio,
  disabled,
}: {
  legenda: string;
  todos: string;
  opcoes: string[];
  valor: string[] | null;
  onChange: (v: string[] | null) => void;
  erro?: string;
  nota?: React.ReactNode;
  /** true: desmarcar o último item dá [] (nada marcado) em vez de null ("Todos"). */
  permiteVazio?: boolean;
  disabled?: boolean;
}) {
  const id = useId();
  // Itens já escolhidos que sumiram das opções (ex.: rascunho antigo) continuam visíveis.
  const itens = [...opcoes, ...(valor ?? []).filter((v) => !opcoes.includes(v))];
  return (
    <fieldset className="flex flex-col gap-1.5" aria-describedby={erro ? `${id}-erro` : undefined}>
      <legend className="mb-1 text-sm font-medium">{legenda}</legend>
      <div className="flex max-h-44 flex-wrap gap-x-4 gap-y-0 overflow-y-auto">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-8">
          <Checkbox checked={valor === null} disabled={disabled} onCheckedChange={() => onChange(null)} />
          {todos}
        </label>
        {itens.map((o) => (
          <label key={o} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm sm:min-h-8">
            <Checkbox checked={valor?.includes(o) ?? false} disabled={disabled}
              onCheckedChange={() => {
                const p = alternarSelecao(valor, o);
                onChange(p === null && permiteVazio ? [] : p);
              }} />
            {o}
          </label>
        ))}
      </div>
      {nota && <p className="text-xs text-muted-foreground">{nota}</p>}
      <Erro id={`${id}-erro`} texto={erro} />
    </fieldset>
  );
}
