# Chat do motorista com a operação — plano

Status: protótipo aprovado em 2026-12-07; **escopo redesenhado no mesmo dia para Chat Externo nativo + CSS (decisões 13–17)**.
Protótipo interativo (app + tela do hub): https://claude.ai/artifact/77cbaDwKGD8NNiY7ebasDe

## Objetivo

O motorista conversa com as equipes da Movee **por dentro do app**, escolhendo **com qual setor** quer
falar, e a equipe responde **pelo Chat Master Veloz (CMV)**. Os setores vêm do CMV, sem lista fixa no
código: setor novo aparece no app, setor renomeado muda de nome no app. Todo motorista cadastrado ganha
o seu canal no CMV na hora do cadastro, com **nome completo e CPF**.

## Pilares pétreos (operador, 2026-12-07)

**Deduplicação de código, segurança, escalabilidade e performance.** Toda escolha de desenho, toda
tarefa e a revisão adversarial são julgadas por esses quatro; um achado que fira um deles bloqueia o PR.

## O que foi medido (MCP `atendimento` e repositório, 2026-12-07)

| Fato | Consequência |
|---|---|
| O **chat interno** do CMV só tem conversas entre funcionários. | A conversa do motorista entra como **atendimento (ticket)** num setor; a equipe responde na tela de atendimentos. |
| Módulos ligados: `useExternalApi`, `useWEBCHAT`, `useCHATEXTERNO`, `usePUSH`. Conexões: 3 de 5. | Cabe uma conexão dedicada ao app. |
| Cada setor do CMV tem `id`, `nome`, `cor` e `horario` por dia; cada conexão tem a lista dos seus setores. Hoje: Cadastro, Envio_XML, Financeiro, Operacional, Super Entregador. | O app pode mostrar nome, cor e "atende agora / abre às…" sem nada fixo no código. "Envio_XML" e "Super Entregador" parecem setores internos: mostrar **todos** os setores vazaria setores que não são para o motorista. |
| `ContaMotorista` nasce por **7 caminhos**: 2 em JS (`routes/hub-motoristas.js`, `lib/hub-motorista-vinculo-automatico.js`) e 5 em SQL (0093, 0095, 0102, 0121, 0122, inclusive gatilhos). | Criar o canal no CMV "no código do cadastro" exigiria repetir a chamada em 7 lugares, e os caminhos SQL nem passam pelo JS. |
| O CPF mora em `EntregadorDocumento` (0085), por `Entregador`, com RLS sem política e sem GRANT. A 0085 registra a regra **"o CPF NUNCA sai por API"** (decisão de 2026-09-18). Nem todo motorista tem CPF gravado. | Mandar o CPF ao CMV muda essa regra. Precisa de decisão explícita sua e de um caminho estreito (abaixo). |
| O backend já chama a API do CMV (`server.js`: `sendTextPRO`, `sendOfficial`, `internal/send`, token no header). | Há precedente de autenticação por token. |

## Desenho

```
                       ┌──────────── cache 60 s, single-flight ────────────┐
App ──cookie──▶ backend│ GET  /motorista/chat/setores    ─────────────────▶│ API do CMV
                       │ GET  /motorista/chat/mensagens?desde=<id>          │  (token só no servidor)
                       │ POST /motorista/chat/mensagens  ──────────────────▶│
                       │ POST /integracoes/cmv/webhook  ◀── segredo ────────│ (resposta da equipe)
                       └────────────────────────────────────────────────────┘
banco do hub: ContaMotorista ──gatilho──▶ fila CmvContatoFila ──worker único──▶ contato no CMV
```

### 1. Setores dinâmicos

- **Quais setores aparecem (decisão 2026-12-07):** uma tela nova no hub, **Chat do app**, lista todos
  os setores do CMV ao vivo e tem uma chave "aparece no app" por setor. O hub guarda só o `id` do setor
  e a chave (tabela `ChatSetorApp`); nome, cor e horário continuam vindo do CMV. Setor criado no CMV
  aparece na tela do hub marcado como **Novo** e começa **oculto**, para nenhum setor interno vazar
  sozinho para o app. Permissão própria (`chat_app.configurar`), com auditoria de quem ligou o quê.
- **Um módulo só** (`lib/cmv-setores.js`) busca no CMV e devolve `id`, `nome`, `cor` e o estado do
  horário ("atende agora" / "abre seg., 8h"), calculado no servidor no fuso de São Paulo.
- **Atualização:** cache em memória de 60 s com *single-flight* (mil motoristas abrindo a tela ao mesmo
  tempo geram **uma** chamada ao CMV por réplica por minuto) e *stale-if-error* (CMV fora do ar → o app
  continua com a última lista boa). Renomear ou criar setor aparece no app em até 60 s. Se o CMV tiver
  evento de alteração de setor, ele invalida o cache na hora (a confirmar na API).
- **A conversa guarda o `id` do setor, nunca o nome:** o nome exibido vem sempre do cache, então a
  renomeação vale também para conversas antigas.
- **Segurança:** o backend recusa envio para setor que não está na lista atual — o motorista não
  consegue escrever para um setor interno forjando o `id`.

### 2. Canal criado no cadastro (sem duplicar código)

- **Padrão outbox no banco:** um gatilho `AFTER INSERT` em `ContaMotorista`, e `AFTER INSERT/UPDATE`
  de `nome` e do CPF em `EntregadorDocumento`, grava uma linha em `CmvContatoFila`
  (uma por conta, deduplicada). Os 7 caminhos de cadastro passam a criar o canal **sem que nenhum
  deles seja alterado**, inclusive os que só existem em SQL.
- **Um worker só** (`lib/cmv-contato-sync.js`) consome a fila em lotes de 50, com
  `pg_try_advisory_lock`: com várias réplicas do backend, uma processa e as outras pulam, sem contato
  duplicado. Erro → nova tentativa com espera crescente; após N falhas a linha fica marcada e visível.
- **Idempotente:** antes de criar, procura o contato pela chave externa da conta; o id do contato no
  CMV fica em tabela própria (`ContaMotoristaCmv`, RLS sem GRANT).
- **Nome no CMV:** `Nome Completo — CPF 123.456.789-00`. Sem CPF gravado: `Nome Completo — CPF
  pendente`, e o gatilho do `EntregadorDocumento` corrige quando o CPF chegar.
- **Carga inicial:** as contas que já existem entram na fila uma vez, em ritmo limitado para não
  sobrecarregar o CMV.
- **CPF por caminho estreito:** uma função `SECURITY DEFINER` devolve o CPF **só** ao papel de serviço
  do worker; `authenticated` continua sem acesso, e o CPF nunca vai ao app nem aos logs.

### 3. Conversa

- Envio: o backend resolve o motorista pelo token (constitution §III), valida setor, tamanho do texto e
  limite por motorista, e cria/continua o ticket no CMV no setor escolhido.
- Resposta: o webhook do CMV (com segredo, e idempotente pelo id da mensagem) grava a mensagem e dispara
  push (infra de avisos já em produção). Com a tela aberta, o app consulta `?desde=<último id>` a cada
  ~10 s (consulta por índice, barata; sem websocket).
- Histórico no banco do hub (migration `0136+`): conversa por motorista e setor, mensagens, leitura.

### 4. Sem duplicação

- **Um cliente HTTP do CMV** (`lib/cmv-client.js`: URL base, token, tempo limite, tratamento de erro)
  usado pelos módulos de setores, contatos e mensagens. As chamadas antigas do `server.js` (envio em
  massa) ficam como estão nesta entrega; migrá-las para o cliente é uma frente separada.
- Regras puras (horário do setor, montagem do nome do contato, validação) em `lib/`, testadas por
  unitário, como o resto do hub.

## Decisões (2026-12-07)

1. **Protótipo:** aprovado (app + tela do hub, no link acima).
2. **Setores:** escolhidos numa tela do hub (acima), sem lista no código.
3. **CPF no CMV:** aprovado, revogando para este uso a regra "o CPF nunca sai por API" da 0085. Sem
   CPF gravado: "CPF pendente", corrigido quando o CPF chegar.
4. **Foto:** entra na v1 (só imagem; limite de tamanho e tipo conferidos no servidor).
5. **Conexão no CMV:** autorizada. Achado: a ferramenta `conexao_criar` do MCP só cria conexão de
   WhatsApp por QR Code, que não serve para o app. A conexão de API/WebChat sai pela tela do CMV ou
   pela API dele; a documentação dessa API segue necessária para a implementação.

### Decisões do checklist (2026-12-07, antes da execução)

6. **Fotos:** o app comprime no celular (até 1600 px, ~300 KB) por re-codificação no próprio navegador,
   o que também apaga a localização (EXIF) sem biblioteca nova. Servidor: limite de 5 MB por foto e
   teto total de 2 GB no diretório do chat, com alerta e recusa amigável ao atingir. Disco do host em
   2026-12-07: 22 GB livres (86%).
7. **Webhook:** assinatura por mensagem (HMAC) se o CMV oferecer; se não oferecer, segredo fixo com
   troca sem indisponibilidade, e o risco fica aceito por escrito no PR.
   *Atualização 2026-12-07:* a documentação oferece — `X-Assinatura-Conexao` (HMAC-SHA256 do corpo com o
   Token da Empresa, artigo "API Listar Entregas do Webhook da Conexão"). Vale o ramo HMAC.
8. **Dois clientes do CMV:** o chat usa o cliente novo; o envio em massa (produção) continua como está e
   migra numa entrega separada, com testes próprios.
9. **Monitoração:** painel no hub (contas na fila, com erro, CPF pendente), registros sem dados pessoais
   e alerta por e-mail quando contas ficam com erro ou o webhook para de chegar (SMTP 587 já existe).
10. **Acessibilidade:** WCAG 2.1 AA, o nível já medido nas rodadas de qualidade do hub.
11. **Tipo de conexão no CMV (decidido 2026-12-07, com a documentação oficial — skill `cmv-api`):**
    **Chat Externo**, conexão "App Motorista". A documentação mostra que o Chat Externo e o WebChat
    são telas da própria plataforma: a API deles só envia para o cliente, e criar ticket por API no
    Chat Externo é recusado (`ERR_CHAT_EXTERNO_SO_PELA_PAGINA`).
12. ~~API do lado do cliente~~ **substituída pela decisão 13** (o contrato proposto em
    [`CONTRATO-API-CMV-CLIENTE.md`](CONTRATO-API-CMV-CLIENTE.md) fica como referência, sem dependência).
13. **Só Chat Externo, como a plataforma é hoje (decisão do operador, 2026-12-07).** O app abre o link
    da página de entrada da conexão Chat Externo "App Motorista"; a conversa usa a página da
    plataforma. A tela própria de conversa do protótipo sai do escopo; o card "Fale com a Movee" e a
    tela do hub ficam.
14. **Visual por CSS, só na página do canal.** O operador cola o CSS no campo "CSS do Chat Externo"
    (Configurações › Empresas › editar a empresa › aba Configurações), separado do "CSS desta empresa"
    (que segue com a regra de esconder o transferir). Todo seletor começa por
    `.custom-css-chat-app[data-canal-estado]`, atributo que só existe na página do canal Chat Externo
    (não na do Modo Alternativo). Só CSS: a doc não tem JS para essa página. Entregável: arquivo CSS
    comentado no repo, reproduzindo o protótipo aprovado.
15. **Telefone não verificado:** risco aceito e declarado no PR; a equipe confirma a identidade antes de
    dado sensível. O contato com nome e CPF é pré-criado no cadastro pelo telefone do motorista no
    hub; sem telefone, não há pré-criação e o painel do hub mostra quantos são.
16. **Push da resposta:** webhook da conexão, assinado com `X-Assinatura-Conexao` (HMAC-SHA256 com o
    Token da Empresa). O operador aceitou a custódia do Token da Empresa só na configuração do
    serviço, nunca em código nem log, usado só para conferir a assinatura.
17. **Setores pelo hub:** a tela "Chat do app" lista os setores (`GET /api/company/queues`) e grava os
    escolhidos na conexão Chat Externo com a API Atualizar Conexão (`queueIds` substitui a lista;
    com 2 ou mais setores a saudação é obrigatória). A pergunta "com qual equipe" é a da plataforma.

18. **Decisões de produto do replanejamento (2026-12-07):** D1 o toque no push abre direto a página do
    Chat Externo (ajuste no service worker); D2 subtítulo do card "Converse com as equipes da Movee";
    D3 telefone de mais de uma conta → sem push, contado no painel; D4 o cartão de entrada é estilizado
    só por `.custom-css-chat-entrada*` (classe que a doc diz existir só no link de entrada do canal).

## Execução agêntica (depois do sim)

Pipeline `/feature-00c` com especialistas: specify → clarify → plan → checklist → tasks → ondas
(cliente do CMV, setores, tela do hub, fila e worker, migration, rotas, app, testes) → converge → revisão
adversarial independente (rito 1b) → E2E do app → PR → merge.

**Paradas que continuam obrigatórias** (rito de produção):
- criar conexão e webhook no CMV (autorizado; depende do tipo de canal, decisão 5);
- guardar token do CMV e segredo do webhook na configuração do serviço;
- migration no banco do hub de produção e `docker service update` (5 gates, com rollback anotado);
- disparar a carga inicial dos contatos existentes.

## Fora do escopo da v1 (proposta)

Áudio, vídeo, documentos (PDF), editar ou apagar mensagem, "digitando", pesquisa de satisfação do CMV no app,
migrar as chamadas antigas do `server.js` para o cliente novo.
