# Security Checklist: Chat do motorista com os setores da operação

**Purpose**: qualidade dos requisitos de segurança (pilar pétreo "segurança") — identidade, autorização, webhook, CPF, upload, segredos
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md) · [plan.md](../plan.md)

## Autenticação e autorização

- [x] CHK001 - A origem da identidade do motorista está restrita à sessão, com rejeição explícita de ids vindos do cliente? [Completude, Spec §FR-010; contracts/motorista-chat.md §Auth] {auto}
- [x] CHK002 - O envio a setor não habilitado/inexistente está especificado como recusa no servidor, com critério mensurável de 100%? [Mensurabilidade, Spec §FR-011, §SC-004, Edge "Setor forjado"] {auto}
- [x] CHK003 - Está definido que toda leitura por `conversa`/`mensagem`/mídia confere posse e responde igual a "não existe" (anti-BOLA)? [Cobertura, Plan §Segurança M1; data-model §hub_chat_midia] {auto}
- [x] CHK004 - Leitura e gravação da tela do hub exigem a mesma permissão própria, negada no servidor e reconferida no banco? [Completude, Spec §FR-004; contracts/hub-chat-app.md] {auto}
- [x] CHK005 - O corte "só grupo Movee" está definido tanto na tela do hub quanto na elegibilidade do canal? [Consistência, contracts/hub-chat-app.md (`FORA_DO_GRUPO_MOVEE`); research §Decision 7; dec-019] {auto}
- [x] CHK006 - Está especificado se uma conta desativada continua recebendo respostas/push de atendimentos já abertos? A spec cobre só o envio ("sessão do app já recusa"). [Gap, Spec §Edge "Conta desativada"] {auto} — **fechado 2026-12-07: T8 / FR-049** (plan.md §Adendo pós-checklist; tasks.md)

## Webhook (exceção ao Princípio II)

- [x] CHK007 - A autenticação do webhook (segredo compartilhado, tempo constante, rotação atual+anterior) está definida? [Completude, Spec §FR-018, §FR-041-INFRA-KEY; contracts/cmv-porta.md] {auto}
- [x] CHK008 - As respostas do webhook evitam oráculo (401/400 sem corpo) e eventos desconhecidos não provocam reenvio infinito? [Clareza, Spec §Edge "Webhook sem segredo"/"desconhecido"; contracts/cmv-porta.md tabela de status] {auto}
- [x] CHK009 - Está definido que o evento só é aplicado se o `contatoRef` bate com a conversa (resposta ao motorista errado)? [Cobertura, Plan §Segurança M5] {auto}
- [x] CHK010 - A exceção ao Princípio II está documentada com gatilho de revisão (doc do CMV dizer se há HMAC)? [Rastreabilidade, Plan §Complexity Tracking; dec-021] {auto}
- [x] CHK011 - Com segredo estático (sem HMAC+timestamp), o risco de replay de eventos *diferentes* com segredo vazado é aceito explicitamente por quem decide? Hoje só há mitigação condicional à doc do CMV. [Risco, Plan §Segurança M6] {humano} — **fechado 2026-12-07: decisão 7 do PLANO / FR-050** (plan.md §Adendo pós-checklist; tasks.md)

## Proteção do CPF e de dados pessoais

- [x] CHK012 - Os destinos proibidos para o CPF estão enumerados (app, hub, API, erro, auditoria, log) e o critério é verificável por varredura? [Mensurabilidade, Spec §FR-030, §SC-008] {auto}
- [x] CHK013 - A revogação pontual da regra da migration 0085 está registrada com escopo restrito a este uso? [Rastreabilidade, Spec §Restrições decididas pelo operador] {auto}
- [x] CHK014 - Está definido que push e `Aviso` não carregam conteúdo da conversa e que a listagem do hub exclui a categoria `chat`? [Completude, research §Decision 11; Plan §Mudança aditiva no push] {auto}
- [x] CHK015 - O registro de erro do CMV está restrito a campos sem PII/credencial (nunca o objeto de erro HTTP)? [Clareza, Plan §Segurança M3; contracts/cmv-porta.md] {auto}

## Upload e mídia

- [x] CHK016 - Tipos, tamanho e verificação por conteúdo (não extensão) da imagem estão definidos, com recusa de áudio/vídeo/documento? [Completude, Spec §FR-013, Edge "Foto fora do padrão"] {auto}
- [x] CHK017 - Path traversal e nome de arquivo estão cobertos (chave gerada no servidor + CHECK + conferência de prefixo)? [Cobertura, Plan §Segurança L3; data-model `midia_chave`] {auto}
- [x] CHK018 - Está definido o tratamento de mídia vinda do CMV (host fixo, teto de bytes, magic bytes — anti-SSRF)? [Cobertura, Plan §Segurança "SSRF"; contracts/cmv-porta.md `baixarMidia`] {auto}
- [x] CHK019 - A aceitação de metadados EXIF (incl. geolocalização) nas fotos enviadas é um risco aceito pelo dono do produto? O plan aceita por conta própria (L5). [Risco, Plan §Segurança L5] {humano} — **fechado 2026-12-07: decisão 6 do PLANO (EXIF descartado pela re-codificação no app)** (plan.md §Adendo pós-checklist; tasks.md)

## Segredos e superfície de abuso

- [x] CHK020 - Credencial e segredos existem só no servidor, com modo real exigindo `https://` e guarda contra simulador em produção? [Completude, Spec §FR-035, §FR-042; Plan §Segurança M2 e "Simulador em produção"] {auto}
- [x] CHK021 - Todas as rotas novas têm limite de taxa definido? Envio (20/min), leitura (120/min), webhook (600/min/IP) e hub (60/15 min) estão definidos; a rota `GET /motorista/chat/midia/:id` não cita limite. [Gap, contracts/motorista-chat.md; research §Decision 14] {auto} — **fechado 2026-12-07: T7** (plan.md §Adendo pós-checklist; tasks.md)

## Notes

- `{auto}` resolvidos pelo agente com citação; `[Gap]` abertos viram tarefa em `/create-tasks`.
- `{humano}` (CHK011, CHK019) aguardam o dono do produto antes de `/execute-task` das tarefas afetadas.
- Retenção de mensagens/fotos (LGPD) deliberadamente não incluída: preferência registrada do operador (ele avisa quando for tratar).
