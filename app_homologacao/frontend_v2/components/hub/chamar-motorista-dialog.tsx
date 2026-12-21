'use client';

// Chamar motorista pelo hub (docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md, F3 + revisão R1–R3).
// O backend abre a conversa da conta no Chat Master Veloz e deixa o atendimento em Aguardando no setor
// (operador, 20/12), devolvendo só o nº dele; o atendente aceita no CMV e escreve. A página-mãe só
// renderiza isto com `chat_app.chamar_motorista`. Sem link para o painel do CMV: a URL não é documentada.
//
// Vocabulário herdado: "Abrindo…" e "Muitas conversas novas agora…" (app do motorista,
// frontend_motorista/lib/chat-externo.ts) e MENSAGENS_CHAT_APP (tela "Chat do app").

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, MessageCircle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  chamarMotorista,
  erroChamar,
  listarSetoresChamar,
  type ChamarMotoristaResposta,
  type SetorChamar,
} from '@/lib/hub/chat-app-api';

export const TEXTO_SEM_CONTA = 'Vincule uma conta de acesso antes de chamar o motorista.';

export function ChamarMotorista({ contaMotoristaId }: { contaMotoristaId: number | null }) {
  const [open, setOpenState] = useState(false);
  const [setores, setSetores] = useState<SetorChamar[] | null>(null);
  const [erroSetores, setErroSetores] = useState<string | null>(null);
  const [setorId, setSetorId] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<ChamarMotoristaResposta | null>(null);
  // Fica no componente (não zera ao fechar o diálogo): reabrir não pode furar a espera do Retry-After.
  const [esperando, setEsperando] = useState(false);
  const enviando = useRef(false);
  // Cada abertura ganha um número: resposta de uma abertura anterior (ou chegando com o diálogo fechado) é ignorada.
  const abertura = useRef(0);
  const fechar = useRef<HTMLButtonElement>(null);

  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    const minha = ++abertura.current;
    if (next) {
      setSetores(null);
      setErroSetores(null);
      setResultado(null);
      if (!esperando) setErro(null);
      listarSetoresChamar()
        .then((r) => { if (abertura.current === minha) setSetores(r.setores); })
        .catch((e: unknown) => { if (abertura.current === minha) setErroSetores(erroChamar(e).texto); });
    } else {
      setSetorId(null);
      setResultado(null);
      // a mensagem de "ocupado" segue valendo enquanto o botão está segurado
      if (!esperando) setErro(null);
    }
  }, [esperando]);

  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const confirmar = useCallback(async () => {
    if (enviando.current || !contaMotoristaId || !setorId) return;
    enviando.current = true;
    const minha = abertura.current;
    setAbrindo(true);
    setErro(null);
    try {
      const r = await chamarMotorista({ contaMotoristaId, setorId: Number(setorId) });
      if (abertura.current === minha) setResultado(r);
    } catch (e) {
      const { texto, esperaSeg } = erroChamar(e, setores ?? []);
      if (abertura.current === minha) setErro(texto);
      if (esperaSeg > 0) {
        setEsperando(true);
        timer.current = window.setTimeout(() => {
          setEsperando(false);
          setErro(null);
        }, esperaSeg * 1000);
      }
    } finally {
      enviando.current = false;
      setAbrindo(false);
    }
  }, [contaMotoristaId, setorId, setores]);

  // O botão de confirmar some no sucesso: o foco vai para "Fechar" em vez de cair no body.
  useEffect(() => { if (resultado) fechar.current?.focus(); }, [resultado]);

  const items = (setores ?? []).map((s) => ({ value: String(s.id), label: s.nome }));
  const semConta = !contaMotoristaId;

  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="min-h-11 sm:min-h-8"
        disabled={semConta}
        title={semConta ? TEXTO_SEM_CONTA : undefined}
        onClick={() => setOpen(true)}
      >
        <MessageCircle className="size-4" aria-hidden="true" />
        Chamar motorista
      </Button>

      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Chamar motorista</AlertDialogTitle>
            <AlertDialogDescription>
              Abre a conversa do motorista no setor escolhido, no Chat Master Veloz. Nada é enviado a ele agora.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="flex flex-col gap-3">
            {resultado ? (
              <div role="status" className="flex flex-col gap-2 rounded-md border p-3 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-medium">
                  <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-hidden="true" />
                  Atendimento nº {resultado.ticketId} aberto no Chat Master Veloz.
                  {resultado.reutilizada && <Badge variant="secondary">Conversa já aberta</Badge>}
                </p>
                <p className="text-muted-foreground">
                  {resultado.emAtendimento
                    ? 'Ele já está em atendimento com alguém deste setor no Chat Master Veloz.'
                    : 'Ele está em Aguardando no setor escolhido: aceite no Chat Master Veloz e escreva para o motorista.'}
                </p>
              </div>
            ) : erroSetores ? (
              <p role="alert" className="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                {erroSetores}
              </p>
            ) : setores === null ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
                Carregando setores…
              </p>
            ) : setores.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum setor do chat aparece no app hoje.</p>
            ) : (
              <div className="flex flex-col gap-1">
                <label htmlFor="chamar-setor" className="text-sm font-medium text-foreground">
                  Setor
                </label>
                <Select items={items} value={setorId} onValueChange={(v: string | null) => setSetorId(v)} disabled={abrindo}>
                  <SelectTrigger id="chamar-setor" aria-label="Setor" className="w-full">
                    <SelectValue placeholder="Escolha o setor" />
                  </SelectTrigger>
                  <SelectContent>
                    {items.map((i) => (
                      <SelectItem key={i.value} value={i.value}>
                        {i.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {erro && !resultado && (
              <p role="alert" className="flex items-center gap-2 rounded-md bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                <AlertCircle className="size-4 shrink-0" aria-hidden="true" />
                {erro}
              </p>
            )}
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel ref={fechar} className="min-h-11 sm:min-h-8" disabled={abrindo}>
              {resultado ? 'Fechar' : 'Cancelar'}
            </AlertDialogCancel>
            {!resultado && (
              <AlertDialogAction
                className="min-h-11 sm:min-h-8"
                disabled={abrindo || esperando || !setorId}
                onClick={confirmar}
              >
                {abrindo && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />}
                {abrindo ? 'Abrindo…' : 'Chamar motorista'}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
