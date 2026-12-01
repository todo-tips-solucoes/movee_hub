# Campanhas — desconsiderar o turno de um dia com a campanha em andamento (2026-11-30)

Pedido do operador em 2026-11-30: "alterar em tempo de campanha, enquanto ela estiver rolando, a possibilidade de
desconsiderar um turno de um determinado dia apenas". Pilares: deduplicação, performance, segurança, escalabilidade.
Migration única: **0134**. Decisões de produto tomadas pelo operador **antes** da execução (memória `modelo-por-etapa-dev`).

## Decisões do operador (2026-11-30)

| # | Pergunta | Resposta |
|---|---|---|
| O1 | Para quem vale | **Todos da campanha** — o par (dia, turno) sai do ranking de todos os motoristas (evento geral: chuva, pane do app) |
| O2 | Reversível | **Sim, com auditoria**, enquanto a campanha não fechou. Fechada/cancelada: nada muda |
| O3 | Motivo | **Obrigatório** ao desconsiderar |
| O4 | App do motorista | **Não mostra**. O ranking e a lista de turnos do extrato no app apenas refletem (o turno some, sem aviso) |

## Onde isso aparece hoje (regra "mostrar antes onde a informação já aparece")

Não existe hoje exclusão por dia/turno. O mais próximo é **"Turnos curtos"** (descarte automático da 0133/D2), exibido
no cartão **"Regras travadas"** do detalhe da campanha (`app/hub/dashboard/campanhas/[id]/page.tsx:440-445`). O único
campo mutável após lançar, **"Data do prêmio"**, mora no mesmo cartão com o botão "Alterar data" (`:446-455`) — é o
precedente de UI seguido aqui. Vocabulário: "Turno desconsiderado" / "Desconsiderar turno" / "Reativar".

## Estado medido (definições vivas — 0133)

| Ponto | Onde |
|---|---|
| Ranking da **nota**: CTE `base` filtra turnos (descarte D2, praça, categorias) | `hub_campanha_recalcular_interno` 0133:473-656 |
| **Extrato** (ranking E lista de turnos do app/hub): filtro único | `hub_campanha_turnos_extrato_q` 0133:244-313 (14 args), chamado por `hub_campanha_turnos_extrato` 0133:316-347 e `hub_campanha_recalcular_extrato` 0133:352-467 |
| Lock/escopo para RPC de escrita | `hub_campanha_autoriza` + `hub_campanha_carregar(id, perm, true)` (FOR UPDATE, 0127:578) — modelo: `hub_campanha_alterar_data_premio` 0133:1370-1407 |
| Recalcular na mesma transação | `hub_campanha_lancar` (D4) chama `hub_campanha_recalcular_interno` |
| Rotas + auditoria | `routes/hub-campanhas.js` (`rota(...)`, `auditar(ctx, acao, id, detalhes)`, modelo `PATCH /:id/data-premio` :202-220) |
| Detalhe do hub | `hub_campanha_item_json` 0133:1176 (usado também na lista) e o detalhe montado pela rota `GET /:id` |

## Desenho

### Banco (0134, aditiva e idempotente)

1. Tabela `"CampanhaTurnoDesconsiderado"`:
   `id bigserial PK, campanha_id int NOT NULL REFERENCES "Campanha"(id) ON DELETE CASCADE, id_empresa int NOT NULL,
   data date NOT NULL, periodo text NOT NULL CHECK (periodo = upper(btrim(periodo)) AND periodo <> '' AND length(periodo) <= 60),
   motivo text NOT NULL CHECK (length(btrim(motivo)) BETWEEN 3 AND 200), criado_por int NULL (= `NULLIF(hub_jwt_claims() ->> 'sub','')::int`,
   mesmo padrão de `cancelada_por` 0127:996), criado_em timestamptz NOT NULL DEFAULT now(),
   UNIQUE (campanha_id, data, periodo)`.
   O UNIQUE serve de índice para o anti-join. **Segurança**: `ENABLE` + `FORCE ROW LEVEL SECURITY`, **nenhum** GRANT a
   `authenticated`/`anon` (acesso só pelas RPCs SECURITY DEFINER). Nenhuma view sobre ela (lição da 0133: view sobre
   tabela com RLS vazou).
   Reativar = `DELETE` da linha (o histórico vive na Auditoria, gravada pelo backend com antes/depois — padrão D5).
2. **Predicado único** (deduplicação): `hub_campanha_turnos_desconsiderados(p_campanha_id int) RETURNS TABLE (data date, periodo text)`,
   `LANGUAGE sql STABLE`, inlinável, sem EXECUTE público. Usado **só** assim, nos dois pontos:
   `AND (mv.data_periodo, upper(btrim(mv.periodo))) NOT IN (SELECT d.data, d.periodo FROM hub_campanha_turnos_desconsiderados(<id>) d)`
   (colunas NOT NULL ⇒ NOT IN é seguro e vira hashed subplan; conjunto minúsculo por campanha).
   - `hub_campanha_recalcular_interno`: na CTE `base`, ao lado do descarte D2.
   - `hub_campanha_turnos_extrato_q`: ganha o argumento `v_cid int` (**DROP** da assinatura de 14 args, CREATE com 15,
     REVOKE/GRANT iguais aos de hoje); `hub_campanha_turnos_extrato` e `hub_campanha_recalcular_extrato` passam `p_c.id`.
   Corpo de cada função = cópia do corpo VIVO da 0133 + a linha nova. Nada mais muda nelas.
3. RPCs (SECURITY DEFINER, `SET search_path = public, pg_temp`, `#variable_conflict use_column`, GRANT só a `authenticated`):
   - `hub_campanha_desconsiderar_turno(p_id_empresa int, p_campanha_id int, p_data date, p_periodo text, p_motivo text) RETURNS jsonb`
   - `hub_campanha_reativar_turno(p_id_empresa int, p_campanha_id int, p_turno_id bigint) RETURNS jsonb`
   Ambas: `hub_campanha_autoriza(p_id_empresa,'campanhas.gerir')`; `hub_campanha_carregar(id,'campanhas.gerir',true)` (lock
   da linha — serializa com fechamento e recálculo); empresa diferente ⇒ `CAMPANHA_NAO_ENCONTRADA` (P0002).
   Situação: só **lançada, não cancelada, não fechada** ⇒ senão `CAMPANHA_SITUACAO_INVALIDA` (55000). Rascunho também recusa.
   Desconsiderar valida: `p_data BETWEEN data_inicio AND data_fim` (dia futuro dentro da faixa é permitido) ⇒ senão
   `TURNO_FORA_DA_CAMPANHA` (22023); período normalizado `upper(btrim())`, não vazio, ≤ 60; se `c.turnos IS NOT NULL` precisa
   estar em `c.turnos` ⇒ senão `TURNO_FORA_DA_CAMPANHA`; motivo `btrim` 3..200 ⇒ senão `MOTIVO_INVALIDO` (22023).
   Idempotente: já existe ⇒ não duplica, devolve `{ alterada:false }`. `criado_por` = `sub` do JWT (como `cancelada_por`). Reativar: linha precisa pertencer à campanha ⇒ senão `TURNO_NAO_ENCONTRADO` (P0002).
   Após mudar: `PERFORM hub_campanha_recalcular_interno(c.id)` **na mesma transação** (ranking reflete na hora; `dados_ate`
   igual ⇒ `posicao_anterior` preservada, comportamento já existente). Retorno:
   `{campanhaId, nome, turno:{id,data,periodo,motivo,criadoPor,criadoEm}, alterada}` — a auditoria é do backend.
4. Leitura: o **detalhe do hub** ganha `turnosDesconsiderados: [{id,data,periodo,motivo,criadoPor,criadoEm}]` ordenado por
   `data, periodo`. **Não** entra em `hub_campanha_item_json` se ele servir à lista (custo por linha) nem em
   `hub_motorista_campanha` (O4). O detalhe é `hub_campanha_detalhe(p_id)` (rota `GET /:id`): redefinir a partir da **última** redefinição da série
   (grep em todas as migrations, nunca a 1ª — 0127:1408 é a primeira) e acrescentar só a chave nova; `criadoPor` exibido
   como nome, resolvido do mesmo jeito que `lancadaPor` é resolvido nesse detalhe.

### Backend (`routes/hub-campanhas.js` + `lib/campanha-dto.js`)

- `POST /:id/turnos-desconsiderados` `{data:'YYYY-MM-DD', periodo, motivo}` → RPC; `rota(..., 'campanhas.gerir', ..., { escrita: true })`;
  validação de forma no DTO (data ISO, strings, limites iguais aos do banco — o banco continua sendo a guarda final).
  Auditoria `campanha.turno_desconsiderado` `{data, periodo, motivo}` só quando `alterada`. 201 com o turno.
- `DELETE /:id/turnos-desconsiderados/:turnoId` → RPC; auditoria `campanha.turno_reativado` `{data, periodo, motivoOriginal}`. 200.
- Mapear os códigos novos (`TURNO_FORA_DA_CAMPANHA`, `MOTIVO_INVALIDO`, `TURNO_NAO_ENCONTRADO`) no mapa de erros existente,
  com mensagem em português. Reusar o mapa e `validacao()` existentes — nada de tratamento paralelo.
- DTO do detalhe repassa `turnosDesconsiderados` (camelCase já vem do banco).

### Hub (frontend_v2)

- `RegrasTravadas`: nova linha **"Turnos desconsiderados"** logo abaixo de "Turnos curtos": lista `DD/MM · PERÍODO — motivo`
  (com `criadoPor` em texto secundário), cada item com botão "Reativar" (com confirmação curta inline ou diálogo de confirmação);
  vazio ⇒ "Nenhum". Botão "Desconsiderar turno" visível só com `podeGerir` e situação ativa (lançada, não cancelada, não
  encerrada) — mesma regra de visibilidade derivada do `onAlterarData`.
- `components/hub/campanha-desconsiderar-turno-dialog.tsx`, no molde de `campanha-data-premio-dialog.tsx` (Dialog do Base UI,
  `emVoo` contra duplo clique, `CampanhaApiError` para mensagem): campos Data (`type=date`, min/max = início/fim), Turno
  (`Select` do Base UI **com `items` no Root** — gotcha conhecido; opções = `c.turnos` quando não nulo, senão os turnos de
  `GET /opcoes` já existente) e Motivo (obrigatório, 3–200, contador). Texto: "O turno sai do ranking de todos os
  participantes e o ranking é recalculado agora. Dá para reativar até a campanha encerrar."
- `lib/hub/campanhas-api.ts`: `desconsiderarTurno(id, body)` e `reativarTurno(id, turnoId)` no padrão do arquivo; tipos em
  `campanhas-dto.ts`. Após sucesso, recarregar o detalhe (mesmo fluxo do "Alterar data").
- Área tocável `min-h-11 sm:min-h-8` como os botões vizinhos.

### App do motorista
Nenhuma mudança (O4).

## Desvios aceitos na execução (W1, medidos)

- **RLS sem FORCE**: `ENABLE` + `REVOKE ALL` (tabela e sequência) e zero policies. Com FORCE e sem policy, as funções
  SECURITY DEFINER do dono (não superuser em produção) veriam zero linhas; nenhuma tabela da série usa FORCE (0006).
  O driver prova `permission denied` para `authenticated` em SELECT/INSERT/UPDATE/DELETE e no predicado.
- **Predicado como chave textual em InitPlan**: o `NOT IN (SELECT … função)` do plano derrubou a estimativa para ~1 linha
  e levou o extrato com praça a 586 s (nested loop reexecutando o agregado do faturamento). Forma final:
  `NOT ((data::text || '|' || upper(btrim(periodo))) = ANY (((SELECT hub_campanha_turnos_desconsiderados_chaves(id))::text[])))`
  — avaliada uma vez por consulta; `hub_campanha_turnos_desconsiderados` continua a fonte única. `date::text` dos dois
  lados na mesma sessão ⇒ consistente com qualquer DateStyle. Perf (melhor de 5, ms): recálculo V1 295→551,
  RPC do hub 312→518, extrato X3 3732→4046 — dentro do orçamento de 2000/5000 da série.

## Fora do escopo
- Desconsiderar para um motorista só (operador escolheu "todos").
- Desconsiderar em rascunho ou campanha fechada (ranking fechado é congelado).
- Mostrar no app.

## Ondas (execução em Sonnet; plano fechado)

| Onda | Entrega | Gate |
|---|---|---|
| W1 banco | 0134 conforme §Banco | `infra/hub/testes/hub-campanhas-db.sh` com seção nova **(0134)**: nota e extrato perdem exatamente o par (dia,turno) — contagem de turnos, indicadores e ranking calculados à mão; outro turno do mesmo dia e o mesmo turno de outro dia continuam; reativar devolve o ranking original; idempotência; recusas (rascunho, fechada, cancelada, data fora, turno fora de `c.turnos`, motivo curto, empresa de outro escopo, `authenticated` lendo/escrevendo a tabela direto ⇒ negado); a lista do extrato por entregador (`hub_campanha_turnos_extrato(c, ent)`) também perde o turno. Controle negativo `CAMP_NEG=desconsiderar` (predicado sempre vazio) com guarda anti-oco ⇒ os checks 0134 devem FALHAR. Driver inteiro verde (sem regressão das seções antigas). `hub-campanhas-perf.sh`: recálculo dentro do orçamento atual. Migration reaplicada 2× sem erro. |
| W2 backend + hub | §Backend + §Hub | `npm test` (backend) com casos novos de rota (permissão, validação, auditoria só quando altera, mapa de erros); `tsc --noEmit`; `vitest` com teste do diálogo; lint = baseline; `next build` (`df -h /` ≥ 20 GB e swap antes); detector impeccable 0 achados |
| W3 E2E | cenário no `tests/e2e-hub-campanhas` (desconsiderar → item aparece → reativar → some) pelo driver `hub-campanhas-e2e-browser.sh` | E2E verde; `package-lock.json` revertido |
| Revisão | revisor independente sobre o diff inteiro | achados medidos antes de aceitar |
| PR | rito git (add explícito, commit com porquê, PR com números) | **para no merge** |
