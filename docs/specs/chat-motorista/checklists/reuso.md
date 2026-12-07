# Deduplicação de Código (Reuso) Checklist: Chat do motorista com os setores da operação

**Purpose**: qualidade dos requisitos do pilar pétreo "deduplicação de código" — ponto único, reuso explícito, ausência de caminhos paralelos
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md)

## Pontos únicos

- [x] CHK001 - A comunicação com o CMV está exigida por um único ponto (endereço, credencial, timeout, erro num só lugar)? [Completude, Spec §FR-035; Plan §Arquitetura `lib/cmv-client.js`] {auto}
- [x] CHK002 - A criação do canal no primeiro envio está proibida de ter caminho paralelo ao do worker? [Clareza, Spec §FR-034] {auto}
- [x] CHK003 - Os 7 caminhos de cadastro geram canal sem alteração individual (gatilho, não código por caminho)? [Completude, Spec §FR-026; research §Decision 4] {auto}
- [x] CHK004 - A situação de horário é calculada num lugar só (servidor), não reimplementada no app e no hub? [Consistência, Spec §FR-007; contracts (`situacao`, `horarioTexto` montados no servidor)] {auto}
- [x] CHK005 - O nome do setor é sempre derivado da lista atual (sem cópia do nome na conversa)? [Consistência, Spec §FR-002, §FR-017] {auto}

## Reuso declarado

- [x] CHK006 - Cada necessidade nova tem o reuso existente identificado com arquivo/linha (imagem, contexto de rota, grupo Movee, push, lease, permissão, auditoria, rate limit, clientes de API)? [Completude, Plan §Reaproveitamento] {auto}
- [x] CHK007 - As extrações (`lib/imagem.js`, `lib/hub-rota.js`) preservam o comportamento dos chamadores existentes de forma verificável? [Clareza, Plan §Reaproveitamento ("reexporta, comportamento igual"); tests `hub-imagem-unit`] {auto}
- [x] CHK008 - O push reusa a infra existente (`hub_notificacao_enfileirar` + worker) com mudança aditiva e DEFAULT que mantém chamadores? [Completude, Spec §FR-020; Plan §Mudança aditiva no push] {auto}
- [x] CHK009 - A sincronização conta↔contato reusa uma tabela única com lease (dec-020), em vez de fila + vínculo separados? [Consistência, research §Decision 4; dec-020] {auto}

## Dívida de duplicação declarada

- [x] CHK010 - A duplicação que permanece (chamadas antigas ao CMV no envio em massa; 11 cópias de `resolverContexto`) está declarada como fora desta entrega? [Rastreabilidade, Spec §Restrições, §Fora do escopo; Plan §Fora desta entrega] {auto}
- [x] CHK011 - A convivência de dois clientes do CMV (legado em `server.js` e a porta nova) é aceita pelo dono do produto como dívida, com critério de quando migrar? Não há gatilho de migração definido. [Risco, Plan §Fora desta entrega] {humano} — **fechado 2026-12-07: decisão 8 do PLANO (migração em frente separada, com testes próprios)** (plan.md §Adendo pós-checklist; tasks.md)
- [x] CHK012 - Os textos ao motorista por código de erro estão definidos num lugar único compartilhado pelo app, ou cada tela os replica? O contrato define a tabela, mas não o módulo dono no frontend. [Gap, contracts/motorista-chat.md §Textos do app por código; Plan §Project Structure `lib/chat-api.ts`] {auto} — **fechado 2026-12-07: T9** (plan.md §Adendo pós-checklist; tasks.md)

## Notes

- `[Gap]` CHK012 → tarefa de requisito no `create-tasks` (definir dono do mapa código→texto no app).
- CHK011 aguarda o dono do produto.
