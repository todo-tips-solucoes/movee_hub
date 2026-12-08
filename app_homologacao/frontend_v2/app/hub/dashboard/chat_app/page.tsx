'use client';

// chat-motorista (FASE 6.2) — tela "Chat do app": setores do CMV que aparecem no app, saudação da
// conversa e saúde da fila de contatos. Contrato: docs/specs/chat-motorista/contracts/hub-chat-app.md.

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { PageHeader } from '@/components/hub/page-header';
import { ListSkeleton } from '@/components/hub/table-skeleton';
import { LARGURA_LISTA } from '@/lib/hub/larguras';
import {
  ChatAppApiError,
  TEXTO_CMV_FORA,
  TEXTO_SALVO,
  obterChatApp,
  salvarChatApp,
  type ChatApp,
  type SaudeChat,
} from '@/lib/hub/chat-app-api';

const SAUDACAO_MAX = 1000;

const dataHora = (iso: string | null): string =>
  iso
    ? new Intl.DateTimeFormat('pt-BR', {
        timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(iso)).replace(', ', ' ')
    : 'nunca';

const CARTOES: { rotulo: string; valor: (s: SaudeChat) => string }[] = [
  { rotulo: 'Contatos na fila', valor: (s) => String(s.pendentes) },
  { rotulo: 'Contatos com erro', valor: (s) => String(s.comErro) },
  { rotulo: 'Contas sem telefone', valor: (s) => String(s.semTelefone) },
  { rotulo: 'Contas com CPF pendente', valor: (s) => String(s.cpfPendente) },
  { rotulo: 'Contatos sincronizados', valor: (s) => String(s.sincronizados) },
  { rotulo: 'Pedido mais antigo na fila', valor: (s) => dataHora(s.pedidoMaisAntigoEm) },
  { rotulo: 'Último aviso do chat', valor: (s) => dataHora(s.webhookUltimoEm) },
  { rotulo: 'Respostas sem conta ligada', valor: (s) => String(s.pushSemVinculo) },
  { rotulo: 'Respostas com telefone em mais de uma conta', valor: (s) => String(s.pushAmbiguo) },
];

export default function ChatAppPage() {
  const saudacaoId = useId();
  const [dados, setDados] = useState<ChatApp | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [marcados, setMarcados] = useState<Set<number>>(new Set());
  const [saudacao, setSaudacao] = useState('');

  const aplicar = useCallback((d: ChatApp) => {
    setDados(d);
    setMarcados(new Set(d.setores.filter((s) => s.noApp).map((s) => s.id)));
    setSaudacao(d.saudacao);
  }, []);

  const buscar = useCallback(async () => {
    setCarregando(true);
    setErro(null);
    try {
      aplicar(await obterChatApp());
    } catch (e) {
      setErro(e instanceof ChatAppApiError ? e.message : 'Não foi possível carregar a tela.');
      setDados(null);
    } finally {
      setCarregando(false);
    }
  }, [aplicar]);

  useEffect(() => {
    void buscar();
  }, [buscar]);

  const saudacaoValida = saudacao.trim().length >= 1 && saudacao.trim().length <= SAUDACAO_MAX;
  const mudou = useMemo(() => {
    if (!dados) return false;
    const antes = dados.setores.filter((s) => s.noApp).map((s) => s.id);
    return antes.length !== marcados.size || antes.some((id) => !marcados.has(id)) || saudacao.trim() !== dados.saudacao.trim();
  }, [dados, marcados, saudacao]);
  const podeSalvar = !!dados?.cmvDisponivel && mudou && saudacaoValida && !salvando;

  async function salvar() {
    if (!dados) return;
    setSalvando(true);
    try {
      const ordem = dados.setores.map((s) => s.id).filter((id) => marcados.has(id));
      aplicar(await salvarChatApp({ setorIds: ordem, saudacao: saudacao.trim() }));
      toast.success(TEXTO_SALVO);
    } catch (e) {
      toast.error(e instanceof ChatAppApiError ? e.message : 'Não foi possível salvar. Tente novamente.');
    } finally {
      setSalvando(false);
    }
  }

  function alternar(id: number, ligado: boolean) {
    setMarcados((atual) => {
      const novo = new Set(atual);
      if (ligado) novo.add(id);
      else novo.delete(id);
      return novo;
    });
  }

  return (
    <div className={`mx-auto flex w-full ${LARGURA_LISTA} flex-col gap-6 p-4 sm:p-6 lg:p-8`}>
      <PageHeader titulo="Chat do app" subtitulo="Escolha com quais equipes o motorista conversa pelo app e a saudação que ele vê ao abrir a conversa." />

      {carregando ? (
        <ListSkeleton label="Carregando o Chat do app..." />
      ) : erro || !dados ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-10 text-center">
          <AlertCircle className="size-8 text-destructive" aria-hidden="true" />
          <p className="text-sm font-medium text-destructive">{erro}</p>
          <Button size="sm" variant="outline" className="min-h-11 sm:min-h-8" onClick={() => void buscar()}>
            Tentar novamente
          </Button>
        </div>
      ) : (
        <>
          {!dados.cmvDisponivel && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <p>{TEXTO_CMV_FORA}</p>
            </div>
          )}

          <section aria-labelledby="titulo-setores" className="flex flex-col gap-3">
            <h2 id="titulo-setores" className="font-heading text-base font-semibold">Setores que aparecem no app</h2>
            {dados.setores.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum setor encontrado no Chat Master Veloz.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {dados.setores.map((s) => {
                  const rotulo = s.nome ?? `Setor removido do Chat Master Veloz (id ${s.id})`;
                  const nomeId = `${saudacaoId}-setor-${s.id}`;
                  return (
                    <li key={s.id} className="flex min-h-11 items-center justify-between gap-3 px-3 py-2">
                      <span id={nomeId} className={s.nome ? 'text-sm' : 'text-sm text-muted-foreground'}>{rotulo}</span>
                      <span className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground" aria-hidden="true">
                          {marcados.has(s.id) ? 'Aparece no app' : 'Fora do app'}
                        </span>
                        <Switch
                          aria-labelledby={nomeId}
                          checked={marcados.has(s.id)}
                          onCheckedChange={(v) => alternar(s.id, v)}
                          disabled={salvando}
                          className="min-h-6"
                        />
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <label htmlFor={saudacaoId} className="text-sm font-medium">Saudação ao abrir a conversa</label>
              <span className="text-xs text-muted-foreground">{saudacao.length}/{SAUDACAO_MAX}</span>
            </div>
            <textarea
              id={saudacaoId}
              value={saudacao}
              maxLength={SAUDACAO_MAX}
              rows={4}
              required
              aria-invalid={!saudacaoValida}
              disabled={salvando}
              onChange={(e) => setSaudacao(e.target.value)}
              className="w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 aria-invalid:border-destructive dark:bg-input/30"
            />
            {!saudacaoValida && <p className="text-sm text-destructive">Escreva a saudação (de 1 a {SAUDACAO_MAX} caracteres).</p>}
            <div>
              <Button className="min-h-11 sm:min-h-8" disabled={!podeSalvar} onClick={() => void salvar()}>
                {salvando ? 'Salvando...' : 'Salvar'}
              </Button>
            </div>
          </section>

          <section aria-labelledby="titulo-saude" className="flex flex-col gap-3">
            <h2 id="titulo-saude" className="font-heading text-base font-semibold">Saúde da fila de contatos</h2>
            <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {CARTOES.map((c) => (
                <div key={c.rotulo} className="rounded-lg border p-3">
                  <dt className="text-sm text-muted-foreground">{c.rotulo}</dt>
                  <dd className="mt-1 text-lg font-semibold tabular-nums">{c.valor(dados.saude)}</dd>
                </div>
              ))}
            </dl>
          </section>
        </>
      )}
    </div>
  );
}
