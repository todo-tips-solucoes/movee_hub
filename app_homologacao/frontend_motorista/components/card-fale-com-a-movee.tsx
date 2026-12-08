/** Card "Fale com a Movee" da home (chat-motorista): leva à lista de setores em /chat. Quem não tem o chat vê o estado "indisponível" lá (403). */
import Link from 'next/link';
import { ArrowUpRight, Chat } from '@/components/ui/icons';

export function CardFaleComAMovee() {
  return (
    <Link
      href="/chat"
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
    </Link>
  );
}
