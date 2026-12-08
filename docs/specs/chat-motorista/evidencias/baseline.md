# Baseline de gates - chat-motorista

Commit base: ca5e4fa (branch feature/chat-motorista). Medido em 2026-12-07.

## frontend_v2 (V)
- lint: 29 problemas = 5 erros + 24 avisos. Por regra: erro no-explicit-any 4; erro react-hooks/set-state-in-effect 1; aviso no-unused-vars 10; aviso no-img-element 5; aviso sem regra 9.
- tsc --noEmit: 0 erros.
- npm test (vitest): 116 arquivos, 1209 testes, 0 falhas.

## frontend_motorista (M)
- lint: `npm run lint` nao executa (eslint sem config compativel: aponta guia de migracao); baseline = indisponivel.
- tsc --noEmit: 0 erros.
- npm test: 156 testes, 156 pass, 0 falhas.

## backend (B)
- npm test: 2406 testes, 553 suites, 2406 pass, 0 falhas (pretest de orfaos verde).

## Recursos do host
- df -h /: 22 GB livres (86%); acima do piso de 20 GB, mas sem folga para build pesado repetido.
- swap: /swapfile 8 GB ativa (4,4 GB em uso); RAM 15,6 GB total, ~6,4 GB disponiveis.
