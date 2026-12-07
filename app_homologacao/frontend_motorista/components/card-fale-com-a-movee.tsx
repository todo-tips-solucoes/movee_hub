/**
 * Card "Fale com a Movee" da home (chat-motorista 6.1.2): abre o Chat Externo do CMV em nova janela.
 * Sem NEXT_PUBLIC_CHAT_EXTERNO_URL valida (https), não renderiza — a home segue como sempre.
 * A variável é inlinada no build (a prova de bundle do rito procura essa URL).
 */
import { ArrowUpRight, Chat } from '@/components/ui/icons';
import { urlChatExterno } from '@/lib/chat-externo';

export function CardFaleComAMovee() {
  const url = urlChatExterno(process.env.NEXT_PUBLIC_CHAT_EXTERNO_URL);
  if (!url) return null;

  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="animate-fade-up mb-4 flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-card p-4 text-card-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
        <Chat className="h-6 w-6" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-base font-extrabold leading-tight">Fale com a Movee</span>
        <span className="block text-sm text-muted-foreground">Converse com as equipes da Movee</span>
      </span>
      <ArrowUpRight className="h-5 w-5 shrink-0 text-muted-foreground" />
      <span className="sr-only">(abre em nova janela)</span>
    </a>
  );
}
