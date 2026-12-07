# UX & Acessibilidade Checklist: Chat do motorista com os setores da operação

**Purpose**: qualidade dos requisitos de interface do app motorista (lista de setores, conversa) e da tela "Chat do app" do hub
**Created**: 2026-12-07
**Feature**: [spec.md](../spec.md) · Protótipo aprovado: PLANO.md

## Fluxos e estados

- [x] CHK001 - O caminho até a primeira mensagem está quantificado em toques? [Mensurabilidade, Spec §SC-001] {auto}
- [x] CHK002 - Os rótulos de situação de horário estão enumerados com formato fixo? [Clareza, Spec §FR-007, US1 cenário 1] {auto}
- [x] CHK003 - Os textos de erro/aviso ao motorista estão escritos literalmente (fora de horário, setor desligado, limite, foto inválida, CMV fora)? [Completude, Spec §Edge Cases, US1 cenário 5; contracts/motorista-chat.md §Textos] {auto}
- [x] CHK004 - O estado "atendimento encerrado" tem texto da conversa e do campo de escrita definidos? [Completude, Spec §FR-023] {auto}
- [x] CHK005 - A falha de envio preserva texto e foto e nunca mostra como enviada mensagem não confirmada? [Clareza, Spec §FR-024, §SC-010] {auto}
- [x] CHK006 - O ponto de entrada some quando nenhum setor está ligado, e o hub avisa isso ao salvar? [Consistência, Spec §FR-009, US2 cenário 5] {auto}
- [ ] CHK007 - Estão definidos o estado vazio da lista de conversas (motorista sem nenhuma conversa ainda) e os estados de carregamento da lista e da conversa? [Gap, Spec §FR-022; contracts/motorista-chat.md] {auto}
- [ ] CHK008 - Está definido o comportamento ao abrir pela notificação uma conversa cujo setor foi desligado/apagado (histórico visível, envio bloqueado com qual texto no campo)? Os casos existem separadamente, não a entrada pelo push. [Gap, Spec §Edge "Setor desligado"/"Setor apagado"; Plan §Mudança aditiva no push] {auto}

## Tela do hub

- [x] CHK009 - Estados da tela do hub estão definidos: selo Novo, resumo "N de M", Salvar N/Descartar, idade da lista com CMV fora? [Completude, Spec §FR-003, US2 cenários 1–3; contracts/hub-chat-app.md `atualizadoEm`/`cmvDisponivel`] {auto}
- [x] CHK010 - As contagens de canais e a frase explicativa estão definidas literalmente, sem CPF? [Clareza, Spec §FR-033, US3 cenário 7] {auto}
- [ ] CHK011 - O termo "tela Chat do app" é usado de forma inequívoca? Em FR-004/FR-033 ele designa a tela do **hub**, mas soa como a conversa do app motorista. [Ambiguity, Spec §FR-004, §FR-033] {auto}

## Consistência com o que já existe (regra CLAUDE.md "Propor UI nova")

- [ ] CHK012 - Os artefatos registram onde informações próximas já aparecem hoje (selo/contador de avisos no app, card de avisos da home, tela de avisos do hub) e por que o chat ganha contador próprio? research §Decision 11 justifica só para o selo de notificações. [Gap, research §Decision 11; CLAUDE.md "Propor UI nova"] {auto}
- [x] CHK013 - O texto do push está definido e sem conteúdo da conversa? [Completude, research §Decision 11 ("<Setor> respondeu")] {auto}

## Acessibilidade

- [ ] CHK014 - Há requisitos de acessibilidade para o app e o hub (área tocável mínima, rótulo acessível do botão de foto/enviar, anúncio de mensagem nova para leitor de tela, cor do setor não ser o único identificador)? Nenhum é citado em spec/plan. [Gap, Spec §Requirements] {auto}
- [ ] CHK015 - O nível de conformidade de acessibilidade exigido para a v1 (o mesmo gate impeccable dos demais PRs de UI ou mais) está decidido? [Risco, CLAUDE.md §Rito git etapa 1 (detector impeccable)] {humano}

## Notes

- `[Gap]` CHK007/CHK008/CHK012/CHK014 → tarefas de requisito no `create-tasks` (o protótipo aprovado é a referência visual).
- `[Ambiguity]` CHK011 → ajuste de redação (renomear para "tela Chat do app no hub").
- CHK015 aguarda o dono do produto.
