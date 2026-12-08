'use strict';
/**
 * Allowlist ÚNICA do `link` de NotificacaoMotorista no backend (2ª barreira, depois do CHECK
 * `notificacaomotorista_link_chk` — migration 0138 — e antes do app, que valida de novo em
 * frontend_motorista/lib/notificacao-link.ts). Mesmo conjunto nas três camadas: mudou uma, mude as outras.
 * Link fora da lista (dado antigo, RPC futura com bug) sai `null`.
 */
const FIXOS = new Set(['/adiantamento', '/conta-bancaria', '/repasse', '/chat']);
const REGEX = [/^\/adiantamento\/\d+$/, /^\/avisos\/\d+$/, /^\/campanhas\/\d+$/, /^\/chat\?setor=\d{1,9}$/];

function linkPermitidoOuNulo(link) {
  if (typeof link !== 'string' || !link) return null;
  return FIXOS.has(link) || REGEX.some((re) => re.test(link)) ? link : null;
}

module.exports = { linkPermitidoOuNulo };
