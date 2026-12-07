# Performance & Escalabilidade Checklist: Chat do motorista com os setores da operação

**Purpose**: qualidade dos requisitos dos pilares pétreos "escalabilidade" e "performance" — metas, carga, degradação, capacidade
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md)

## Metas mensuráveis

- [x] CHK001 - A latência de resposta visível e de push está quantificada com percentil e limite? [Mensurabilidade, Spec §SC-002 (95% ≤ 15 s; push ≤ 1 min)] {auto}
- [x] CHK002 - A carga no CMV sob pico de leitura está quantificada (1.000 motoristas/min → ≤ 1 consulta por instância)? [Mensurabilidade, Spec §SC-007, §FR-008] {auto}
- [x] CHK003 - A propagação de configuração/nome/horário tem limite único e consistente (60 s) entre FR e SC? [Consistência, Spec §FR-006, §SC-003; research §Decision 2] {auto}
- [x] CHK004 - A meta "99% das contas novas com canal em ≤ 5 min" vale também para cadastro em lote? O worker processa ≤ 50 pedidos/30 s (100/min): um lote de 1.000 contas leva ~10 min. [Ambiguity, Spec §SC-005 vs §FR-038-INFRA-SCHED] {auto} — **fechado 2026-12-07: T2 / SC-005** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK005 - Existe meta de latência para o envio quando o canal ainda não existe (garantir canal + abrir atendimento + enviar, em série, cada um com timeout de 10 s)? [Gap, Spec §FR-034; contracts/motorista-chat.md §Ordem] {auto} — **fechado 2026-12-07: T3** (plan.md §Adendo pós-checklist; tasks.md)

## Carga e eficiência

- [x] CHK006 - O polling está especificado como incremental, com intervalo e parada quando a tela não está visível? [Completude, Spec §FR-021] {auto}
- [x] CHK007 - Os caminhos quentes (cursor `?desde`, não lidas, fila do worker) têm índice definido? [Completude, data-model §ChatMensagem, §ContaMotoristaCmv] {auto}
- [x] CHK008 - Paginação do histórico tem teto (`limite` ≤ 100) e cursor monotônico? [Clareza, contracts/motorista-chat.md; data-model `id bigserial`] {auto}
- [x] CHK009 - O ritmo da carga inicial está limitado e o disparo em produção é ato do operador? [Completude, Spec §FR-032; Plan §Paradas do operador] {auto}
- [x] CHK010 - O payload de push tem teto de tamanho definido? [Clareza, Plan §Mudança aditiva no push (≤ 1024 bytes)] {auto}

## Concorrência e múltiplas instâncias

- [x] CHK011 - Exclusão mútua do worker entre instâncias está definida (lease no banco, demais pulam)? [Completude, Spec §FR-039-INFRA-LOCK; research §Decision 5] {auto}
- [x] CHK012 - Requisições simultâneas compartilham a consulta em andamento ao CMV (single-flight)? [Completude, Spec §FR-008, Edge "Muitos motoristas"] {auto}
- [x] CHK013 - O pico de memória com uploads simultâneos tem teto por processo e comportamento do excedente? [Cobertura, Plan §Segurança M7 (5 em voo → 503)] {auto}
- [x] CHK014 - Está definido que o setor desligado no hub é recusado no envio em *todas* as instâncias imediatamente, ou só em até 60 s? FR-011 diz "no momento do envio"; o design só invalida o snapshot da instância que salvou. [Ambiguity, Spec §FR-011 vs §FR-006; research §Decision 2] {auto} — **fechado 2026-12-07: T1 / FR-011** (plan.md §Adendo pós-checklist; tasks.md)

## Degradação e capacidade

- [x] CHK015 - O comportamento com CMV indisponível está definido para listar (última lista válida) e enviar (falha visível, nada exibido como enviado)? [Cobertura, Spec §SC-010, §FR-024, Edge "CMV fora do ar"] {auto}
- [x] CHK016 - Falhas repetidas no canal têm backoff, limite (8) e não bloqueiam a fila? [Completude, Spec §FR-031] {auto}
- [x] CHK017 - Há requisito de capacidade para o armazenamento das fotos no volume compartilhado `envio_massa_hub_uploads` (crescimento esperado, teto, alerta)? O host já teve incidente de disco cheio que derrubou o banco. [Gap, Plan §Paradas do operador item 3; CLAUDE.md "disco cheio 2026-08-30"] {humano} — **fechado 2026-12-07: decisão 6 do PLANO / FR-048** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK018 - O tempo de processamento do webhook (inclui baixar mídia da equipe) está limitado frente ao timeout de reentrega do CMV? Depende do contrato [a confirmar]. [Assumption, contracts/cmv-porta.md §Rota webhook] {auto} — **fechado 2026-12-07: T6** (plan.md §Adendo pós-checklist; tasks.md)

## Notes

- `[Ambiguity]` CHK004 e CHK014 → `/clarify` ou decisão registrada no `create-tasks`.
- `[Gap]` CHK005 → tarefa de requisito; CHK017 depende do dono do produto (teto de disco).
- CHK018 fica como premissa até a doc oficial do CMV (dec-011).
