# 9.4.1 Revisao adversarial independente (2026-12-07)

Revisor: agente separado, sem acesso a esta conversa, so o diff `main...HEAD`, spec e contratos. Zero bloqueantes. Cada achado medido
contra o codigo antes de aceitar.

| Achado | Medicao | Decisao |
|---|---|---|
| A1 alerta duplicado: `leaseToken` novo por tick, lease de 120 s nunca retomado | PROCEDE (`executarCiclo` default `crypto.randomUUID()`; `reivindicar` so retoma com o mesmo token) | CORRIGIDO: um token por processo (`TOKEN_PROCESSO`) |
| A2 ciclo encerra com lote parcial (RPC nao devolve as inelegiveis que varreu) | PROCEDE (`break` se `linhas.length < LOTE`) | CORRIGIDO: encerra so com lote vazio (teto `MAX_LOTES_POR_CICLO`); teste ajustado (3 chamadas) |
| A3 CMV fora >2 h manda contas a `erro` sem circuit breaker nem reprocessar | Plausivel (8 tentativas, backoff ~2 h) | DIVIDA declarada: politica de retry/erro de infra e decisao de produto/operacao. Mitigacao atual: alerta por e-mail e reabertura por gatilho/psql |
| A4 `contato_ref` obsoleto (404/4xx) nunca curado | Plausivel, depende do formato real das respostas (L5, nao documentado) | DIVIDA: tratar apos a P3 (conferencia real) |
| A5 troca de CNPJ/allowlist nao reenfileira `inelegivel` | Plausivel | DIVIDA baixa: caso raro; reabrir por psql ou ao editar nome/telefone |
| A6 linha unica `CmvSyncControle` no webhook | Baixa na escala (600/min/IP) | DIVIDA baixa |
| A7 replay apos 7 dias | Impacto: 1 push, limitado pelo cooldown | Aceito |
| A8 crescimento de Aviso/Notificacao | Cooldown 2 min/conta; expurgo geral fora do diff | DIVIDA: confirmar expurgo existente |
| A9 PUT grava no CMV antes do banco | Ordem escolhida e documentada | Risco aceito |

Pontos de produto sinalizados (nao decididos): CPF/nome ao CMV (LGPD, decisao 3 do operador), push so de resposta humana (`userId`),
`eventoId` ausente -> `ignorado`, telefone ambiguo sem push (D3), alerta de webhook mudo fora do horario, `setorIds: []` aceito.
