'use client';

/**
 * chat-motorista V2 — lista de setores do chat. Os nomes vêm do backend (os mesmos do menu de saudação
 * do CMV e da tela "Chat do app" do hub). Tocar num setor pede a conversa dele e navega para o link
 * devolvido (validado em lib/chat-externo.ts). `?setor=<id>` (push) abre direto aquele setor.
 * Contato único: a conversa é uma só. Se ela está com outra equipe, o backend não muda o setor; aqui o motorista
 * vê com qual equipe está e segue por um link (navegar direto esconderia o aviso).
 */

import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ApiError } from '@/lib/api-client';
import { abrirConversaChat, avisoConversa, erroAberturaChat, listarSetoresChat, type SetorChat } from '@/lib/chat-externo';
import { AlertCircle, Chat, RefreshCw } from '@/components/ui/icons';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';

function Setores() {
  const setorParam = Number(useSearchParams().get('setor'));
  const [setores, setSetores] = useState<SetorChat[] | null>(null);
  const [indisponivel, setIndisponivel] = useState(false);
  const [falhaLista, setFalhaLista] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [abrindo, setAbrindo] = useState<number | null>(null);
  const [atual, setAtual] = useState<number | null>(null); // setor em que a conversa está (vem do POST)
  const [aviso, setAviso] = useState<{ texto: string; url: string } | null>(null);
  const setoresRef = useRef<SetorChat[] | null>(null); // `abrir` lê o nome do setor atual sem depender da lista
  const emCurso = useRef(false); // trava síncrona: dois toques no mesmo tick não disparam dois POSTs
  const autoAberto = useRef(false);
  const espera = useRef<{ ate: number; erro: unknown }>({ ate: 0, erro: null }); // segura novos toques até a espera passar

  const carregar = useCallback(async () => {
    setSetores(null);
    setFalhaLista(false);
    setIndisponivel(false);
    try {
      const lista = await listarSetoresChat();
      setoresRef.current = lista;
      setSetores(lista);
    } catch (e) {
      if (e instanceof ApiError && e.status === 403) setIndisponivel(true);
      else setFalhaLista(true);
    }
  }, []);

  useEffect(() => {
    void carregar();
  }, [carregar]);

  const abrir = useCallback(async (id: number) => {
    if (emCurso.current) return;
    const falta = Math.ceil((espera.current.ate - Date.now()) / 1000);
    if (falta > 0) {
      setErro(erroAberturaChat(espera.current.erro, falta).texto);
      return;
    }
    emCurso.current = true;
    setAbrindo(id);
    setErro(null);
    setAviso(null);
    try {
      const { url, situacao, setorAtualId } = await abrirConversaChat(id);
      if (!url) throw new Error('url fora do contrato');
      setAtual(setorAtualId ?? id);
      const texto = avisoConversa(situacao, setoresRef.current?.find((s) => s.id === setorAtualId)?.nome);
      if (texto) {
        setAviso({ texto, url });
        setAbrindo(null);
        emCurso.current = false;
        return;
      }
      // Voltar do chat cai na lista, não reabre o setor do push.
      window.history.replaceState(null, '', '/chat');
      window.location.assign(url);
    } catch (e) {
      const { texto, esperaSeg } = erroAberturaChat(e);
      espera.current = { ate: Date.now() + esperaSeg * 1000, erro: e };
      setErro(texto);
      setAbrindo(null);
      emCurso.current = false;
    }
  }, []);

  // Voltar do CMV pelo bfcache restaura esta página como estava (travada em "Abrindo…"): destrava e atualiza o selo.
  useEffect(() => {
    const aoVoltar = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      emCurso.current = false;
      setAbrindo(null);
      void carregar();
    };
    window.addEventListener('pageshow', aoVoltar);
    return () => window.removeEventListener('pageshow', aoVoltar);
  }, [carregar]);

  useEffect(() => {
    // Sem checar a lista: conversa viva de setor retirado da config ainda abre (o backend decide e recusa o resto).
    if (autoAberto.current || !setores || !Number.isInteger(setorParam) || setorParam <= 0) return;
    autoAberto.current = true;
    void abrir(setorParam);
  }, [setores, setorParam, abrir]);

  if (indisponivel || falhaLista) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <AlertCircle className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
        <p className="font-display text-lg font-bold">{indisponivel ? 'Chat indisponível' : 'Não foi possível carregar os setores.'}</p>
        {indisponivel && <p className="max-w-xs text-sm text-muted-foreground">O chat com a Movee não está disponível agora.</p>}
        {!indisponivel && (
          <button
            type="button"
            onClick={() => void carregar()}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" /> Tentar de novo
          </button>
        )}
        <Link href="/movimento" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary underline">
          Voltar ao início
        </Link>
      </div>
    );
  }

  if (!setores) {
    return (
      <div className="space-y-3" role="status" aria-label="Carregando setores">
        <Skeleton className="h-16 rounded-2xl" />
        <Skeleton className="h-16 rounded-2xl" />
      </div>
    );
  }

  if (setores.length === 0) {
    return <p className="py-16 text-center text-sm text-muted-foreground">Nenhum setor disponível.</p>;
  }

  return (
    <>
      {aviso && (
        <div role="status" className="mb-3 flex flex-col gap-3 rounded-xl bg-primary/10 p-3 text-sm text-foreground">
          <p>{aviso.texto}</p>
          <a
            href={aviso.url}
            onClick={() => window.history.replaceState(null, '', '/chat')}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Chat className="h-4 w-4" aria-hidden="true" /> Continuar conversa
          </a>
        </div>
      )}
      {erro && (
        <p role="alert" className="mb-3 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {erro}
        </p>
      )}
      <ul className="space-y-3">
        {setores.map((s) => (
          <li key={s.id}>
            <button
              type="button"
              onClick={() => void abrir(s.id)}
              disabled={abrindo !== null}
              aria-busy={abrindo === s.id}
              className="flex min-h-16 w-full items-center gap-3 rounded-2xl border border-border bg-card p-4 text-left text-card-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
                <Chat className="h-6 w-6" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-extrabold leading-tight">{s.nome}</span>
                {atual === s.id && <span className="block text-sm text-muted-foreground">Conversa aberta aqui</span>}
              </span>
              {abrindo === s.id ? (
                <span className="text-sm text-muted-foreground">Abrindo…</span>
              ) : (
                s.naoLidas > 0 && (
                  <Badge variant="info" aria-label={`${s.naoLidas} ${s.naoLidas === 1 ? 'não lida' : 'não lidas'}`}>
                    {s.naoLidas}
                  </Badge>
                )
              )}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function ChatPage() {
  return (
    <main className="mx-auto min-h-dvh max-w-md bg-muted/40 px-4 py-6">
      <h1 className="mb-1 font-display text-xl font-bold">Fale com a Movee</h1>
      <p className="mb-4 text-sm text-muted-foreground">Escolha com qual equipe quer falar.</p>
      <Suspense fallback={null}>
        <Setores />
      </Suspense>
    </main>
  );
}
