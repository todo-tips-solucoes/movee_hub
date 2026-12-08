'use client';

/**
 * chat-motorista (D1) — destino do toque na notificação "Nova resposta no chat" (link '/chat').
 * Redireciona para o Chat Externo do CMV (mesma fonte do card "Fale com a Movee"); sem URL
 * https configurada, estado vazio com caminho de volta. A URL é inlinada no build.
 */

import { useEffect } from 'react';
import Link from 'next/link';
import { urlChatExterno } from '@/lib/chat-externo';
import { AlertCircle } from '@/components/ui/icons';

export default function ChatPage() {
  const url = urlChatExterno(process.env.NEXT_PUBLIC_CHAT_EXTERNO_URL);

  useEffect(() => {
    if (url) window.location.replace(url);
  }, [url]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-muted/40 px-6 text-center">
      <AlertCircle className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
      {url ? (
        <p className="text-sm text-muted-foreground" role="status">
          Abrindo o chat…
        </p>
      ) : (
        <>
          <p className="font-display text-lg font-bold">Chat indisponível</p>
          <p className="max-w-xs text-sm text-muted-foreground">O chat com a Movee não está disponível agora.</p>
          <Link href="/movimento" className="text-sm font-semibold text-primary underline">
            Voltar ao início
          </Link>
        </>
      )}
    </main>
  );
}
