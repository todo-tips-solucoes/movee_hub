# API Checklist: Chat do motorista com os setores da operação

**Purpose**: qualidade dos requisitos de contrato — rotas do app, do hub, porta do CMV e webhook
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md) · [contracts/](../contracts/)

## Contratos e erros

- [x] CHK001 - Cada rota nova tem request, response e tabela de erros com código estável? [Completude, contracts/motorista-chat.md, contracts/hub-chat-app.md, contracts/cmv-porta.md] {auto}
- [x] CHK002 - Erros do CMV estão separados entre regra de negócio (mensagem real) e indisponibilidade? [Clareza, Spec §FR-037; contracts `CMV_RECUSOU` 422 vs `CMV_INDISPONIVEL` 503] {auto}
- [x] CHK003 - Cada código de erro do app tem texto em português definido? [Completude, contracts/motorista-chat.md §Textos do app por código; Spec §Edge Cases] {auto}
- [x] CHK004 - O contrato real do CMV está isolado como "a confirmar", sem endpoints/campos inventados, e a doc oficial é pré-condição só do adaptador? [Rastreabilidade, Spec §FR-036, §Clarifications; dec-011] {auto}
- [x] CHK005 - Parâmetros de caminho e consulta têm validação explícita (regex de `setorId`, `desde`/`antes` exclusivos, `limite` 1..100)? [Clareza, contracts/motorista-chat.md] {auto}

## Idempotência e consistência

- [x] CHK006 - A idempotência do webhook está definida por chave estável e sem expiração? [Completude, Spec §FR-019, §FR-040-INFRA-IDEMP; data-model `cmv_mensagem_id UNIQUE`] {auto}
- [x] CHK007 - Está definido o que acontece quando o CMV confirma o envio mas a gravação local falha (mensagem entregue à equipe e ausente no app)? FR-024 cobre só o caso inverso. [Gap, Spec §FR-024; contracts/motorista-chat.md §Ordem] {auto} — **fechado 2026-12-07: T5 / FR-044** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK008 - Está definido como evitar mensagem duplicada no CMV quando o envio esgota o tempo mas o CMV recebeu, e o motorista reenvia? Não há chave de idempotência no envio do app. [Gap, Spec §FR-024, §FR-040-INFRA-IDEMP (cobre só webhook e canal)] {auto} — **fechado 2026-12-07: T4 / FR-043** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK009 - A reabertura de atendimento encerrado está definida (novo atendimento + aviso de sistema)? [Cobertura, Spec §FR-015, US1 cenário 6; contracts `novoAtendimento`] {auto}
- [x] CHK010 - O formato das respostas do webhook por situação (incl. falha de banco → 503 para reenvio) está definido? [Completude, contracts/cmv-porta.md §Rota webhook] {auto}

## Observabilidade e documentação

- [x] CHK011 - O README do backend é atualizado com as rotas novas na mesma entrega? [Completude, Plan §Constitution Check III] {auto}
- [x] CHK012 - Há requisito de observabilidade operacional do worker e do webhook além das contagens do hub (ex.: idade do pedido mais antigo na fila, taxa de 401 no webhook)? Hoje só FR-033 (contagens) e logs. [Gap, Spec §FR-033; contracts/cmv-porta.md] {humano} — **fechado 2026-12-07: decisão 9 do PLANO / FR-047** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK013 - O contrato com o frontend tem verificação de roundtrip contra payload capturado (sem schema compartilhado)? [Clareza, Plan §Convenções de Borda (cenário 9)] {auto}

## Notes

- `[Gap]` CHK007/CHK008 → tarefas de requisito (definir comportamento) no `create-tasks`.
- CHK012 depende do dono do produto (quanto de observabilidade é exigido na v1).
