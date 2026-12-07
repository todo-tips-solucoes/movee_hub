/**
 * chat-externo.ts — URL do Chat Externo do CMV (chat-motorista, 6.1.1).
 * Só aceita https: o valor vem de NEXT_PUBLIC_CHAT_EXTERNO_URL, inlinada no build.
 */
export function urlChatExterno(valor: string | undefined | null): string | null {
  if (typeof valor !== 'string') return null;
  const v = valor.trim();
  if (!v.startsWith('https://')) return null;
  try {
    return new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
}
