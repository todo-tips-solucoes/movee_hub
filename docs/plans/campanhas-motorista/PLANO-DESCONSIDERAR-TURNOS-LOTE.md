# Plano — Desconsiderar VÁRIOS turnos de uma vez (lote)

Pedido do operador (21/12/2026, print do diálogo): no "Desconsiderar turno" da campanha, poder marcar
**vários turnos (ou todos)** de um dia, em vez de um só. Base: frente 0134
(`PLANO-DESCONSIDERAR-TURNO.md`). Worktree `.claude/worktrees/campanhas-turnos-lote`, branch
`feat/campanhas-desconsiderar-turnos-lote`, a partir da main `7a99cb9`.

Pilares: deduplicação · segurança · escalabilidade · performance.

## Fluxo hoje (lido, não suposto)

Diálogo (`components/hub/campanha-desconsiderar-turno-dialog.tsx`, `SelectFiltro` de 1 valor) →
`desconsiderarTurno()` (`lib/hub/campanhas-api.ts`) → `POST /api/v1/hub/campanhas/:id/turnos-desconsiderados`
(`routes/hub-campanhas.js`, DTO `validarTurnoDesconsiderado` em `lib/campanha-dto.js`) → RPC
`hub_campanha_desconsiderar_turno(int,int,date,text,text)` (0134, definição viva — nenhuma migration
posterior a redefine) que trava a campanha (`FOR UPDATE`), grava e **recalcula o ranking inteiro**.

Por que não chamar a rota N vezes do front: N recálculos completos do ranking, N locks, N auditorias e
estado parcial se a 3ª falhar. Viola performance e atomicidade.

## Decisões (fechadas — não se decide nada na execução)

| # | Decisão |
|---|---------|
| D1 | **Um dia, vários turnos, um motivo.** Multi-dia fica de fora (não foi pedido). |
| D2 | **Atômico:** um turno inválido recusa o lote inteiro (nada é gravado). |
| D3 | **Idempotente:** turno já desconsiderado naquele dia é ignorado sem erro. `alterada=false` só se nenhum era novo. |
| D4 | **Um recálculo por lote**, na mesma transação, sob o lock da campanha. |
| D5 | **Teto de 100 turnos por chamada** (banco e DTO) — limita custo por requisição. |
| D6 | **Dedup no banco:** a RPC antiga vira *wrapper* fino da nova (uma implementação só) e continua existindo com a mesma assinatura e o mesmo retorno — o backend antigo (imagem de rollback) segue funcionando. |
| D7 | **Dedup no front:** `GrupoSelecao` (multiseleção com "Todos", hoje privada de `campanha-formulario.tsx`) é extraída para `components/hub/grupo-selecao.tsx` (junto com `Erro`, que ela usa) e reusada no diálogo. Nada de componente novo de multiseleção. |
| D8 | No diálogo, "Todos" = todos os turnos listados **menos os já desconsiderados naquele dia**; esses somem da lista (com nota dizendo quais já estão fora). Se nenhum sobrar: mensagem e botão desabilitado. Default: **nenhum marcado** (nunca "Todos" pré-marcado). |
| D9 | Contrato HTTP: corpo aceita `periodos: string[]` (novo) **ou** `periodo: string` (legado). Resposta: com `periodos` → `{ turnos: TurnoDesconsiderado[] }`; com `periodo` → o objeto único de antes (o front antigo segue funcionando entre o deploy do backend e o do frontend). |
| D10 | Auditoria: **uma** entrada `campanha.turno_desconsiderado` por lote com `{ data, periodos: <só os novos>, motivo }`. Nenhuma se nada mudou. |
| D11 | Erros reaproveitam os tokens existentes (`TURNO_FORA_DA_CAMPANHA`, `MOTIVO_INVALIDO`, `CAMPANHA_SITUACAO_INVALIDA`, …). Nenhum token novo. |

## Entregáveis

### Banco — `infra/hub/migrations/0145_campanhas_desconsiderar_turnos_lote.sql`
Aditiva/idempotente, cabeçalho no molde da 0134 (o que muda, atenções, ROLLBACK), `SET LOCAL lock_timeout = '10s'`.
- `hub_campanha_desconsiderar_turnos(p_id_empresa int, p_campanha_id int, p_data date, p_periodos text[], p_motivo text) RETURNS jsonb`, SECURITY DEFINER, `search_path = public, pg_temp`, `#variable_conflict use_column`.
  Mesma ordem de guardas da 0134: autoriza → carrega com lock → empresa → situação → data/turnos → motivo.
  Turnos: `upper(btrim())`, `DISTINCT`; cardinalidade 1..100; qualquer nulo/vazio/>60 ou fora de `c.turnos` (quando não nulo) → `TURNO_FORA_DA_CAMPANHA`.
  `INSERT … SELECT unnest … ON CONFLICT (campanha_id, data, periodo) DO NOTHING RETURNING periodo` → novos; se houver novos, **um** `hub_campanha_recalcular_interno(c.id)`.
  Retorno: `{campanhaId, nome, turnos: [hub_campanha_turno_desc_json(t) de TODOS os pedidos, ordenados por periodo], novos: [periodos inseridos], alterada: <houve novo>}`.
- `hub_campanha_desconsiderar_turno(...)` (5 args) redefinida por `CREATE OR REPLACE` como wrapper: chama a nova com `ARRAY[p_periodo]` e devolve `{campanhaId, nome, turno: turnos->0, alterada}` (mesmo shape da 0134).
- `REVOKE ALL … FROM PUBLIC` + `GRANT EXECUTE … TO authenticated` só na nova.
- ROLLBACK: reaplicar o corpo da 0134 de `hub_campanha_desconsiderar_turno` e `DROP FUNCTION hub_campanha_desconsiderar_turnos(int,int,date,text[],text)`.

### Backend
- `lib/campanha-dto.js` → `validarTurnoDesconsiderado`: aceita `periodos` (array 1..100 de strings, cada uma canonizada 1..60, sem repetição) ou `periodo` legado; falha com campo `periodo`. `dados = { data, periodos, motivo, legado: boolean }`.
- `routes/hub-campanhas.js` → POST chama `hub_campanha_desconsiderar_turnos`; auditoria D10; status 201 se `alterada`, 200 se não; corpo D9.
- `tests/hub-campanhas-rotas-unit.test.js` (já registrado) + teste do DTO onde já houver.

### Frontend
- `components/hub/grupo-selecao.tsx` (D7) com 2 props novas opcionais: `permiteVazio` (desmarcar o último dá `[]`, não `null`) e `disabled`.
- `campanha-formulario.tsx` importa de lá (sem mudança de comportamento).
- Diálogo: "Turnos" com `GrupoSelecao`; prop nova `jaDesconsiderados: {data, periodo}[]`; envia `{ data, periodos, motivo }`; botão vira "Desconsiderar turnos" quando >1 selecionado (mantém "Desconsiderar turno" com 1).
- `campanhas-api.ts` → `desconsiderarTurnos(id, {data, periodos, motivo}): Promise<TurnoDesconsiderado[]>` (substitui `desconsiderarTurno`, sem chamador restante).
- Página: passa `jaDesconsiderados={c.turnosDesconsiderados}`; toast "N turno(s) desconsiderado(s). O ranking foi recalculado."
- Testes: unit do diálogo, do `GrupoSelecao` se houver, E2E `15-hub-desconsiderar-turno.spec.ts` (seleção por checkbox).

### Testes de banco — `infra/hub/testes/hub-campanhas-db.sh`
Bloco 0145: aplicada 2× sem erro; ACL (nova sem EXECUTE público, authenticated com); lote de 2 turnos grava 2 e recalcula uma vez; repetir = `alterada:false`; lote com 1 turno inválido não grava nada; >100 recusa; wrapper antigo devolve o shape da 0134; permissão/escopo iguais à 0134.

## Fora de escopo
Multi-dia; reativar em lote; agrupar a lista de desconsiderados por motivo.
