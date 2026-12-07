# Contrato: porta interna do CMV (`lib/cmv-client.js`) e webhook

**[PROPOSTA — a validar na implementação]** — contrato **interno** do sistema (operações e DTOs
próprios). O mapeamento de cada operação para a API real do Chat Master Veloz é
**[a confirmar — doc oficial do CMV, canal API/WebChat]** (FR-036, dec-011): nenhum endpoint, campo de
payload, cabeçalho ou formato de evento do CMV é afirmado aqui. Quando a doc chegar, só o
transporte real dentro de `lib/cmv-client.js` muda — banco, fila, hub, app e rotas internas não.

## Configuração (somente servidor — FR-035/FR-042-INFRA-REFRESH)

| Variável | Obrigatória | Uso |
|---|---|---|
| `CMV_CHAT_MODO` | não | `simulador` → `lib/cmv-simulador.js`; ausente/outro → transporte real |
| `CMV_CHAT_BASE_URL` | modo real | URL base da API do CMV |
| `CMV_CHAT_TOKEN` | modo real | credencial estática; nunca em log, erro, resposta ou commit |
| `CMV_CHAT_TIMEOUT_MS` | não | padrão 10000 |
| `CMV_WEBHOOK_SEGREDO` | sim (rota ativa) | segredo atual do webhook |
| `CMV_WEBHOOK_SEGREDO_ANTERIOR` | não | aceito durante a troca (FR-041-INFRA-KEY) |
| `CMV_SIMULADOR_EVIDENCIA` | não | arquivo JSONL de evidência do simulador (testes/E2E) |
| `CMV_WEBHOOK_MIDIA_TIMEOUT_MS` | não | padrão 4000 — tempo limite de `baixarMidia` no webhook |
| `CMV_CHAT_MIDIA_TETO_BYTES` | não | padrão 2147483648 (2 GB) — FR-048 |
| `CMV_ALERTA_EMAIL` | não | destinatário dos alertas do FR-047; ausente = só log |

Sem `CMV_WEBHOOK_SEGREDO` a rota do webhook responde 503 e loga uma vez no boot. Modo `simulador`
com `NODE_ENV=production` → integração desligada (todas as operações = indisponível) e log de alerta.

### Regras de segurança da porta (gate owasp)

- **HTTPS obrigatório** no modo real: `CMV_CHAT_BASE_URL` que não comece com `https://` → integração
  desligada no boot, com log (M2).
- **Log de erro**: nunca o objeto de erro do cliente HTTP, a requisição, o corpo enviado (o nome do
  contato carrega CPF) nem cabeçalhos; só `operacao`, `tipo`, `codigo`, `status` HTTP e `conta_id`
  quando houver (M3).
- **Mídia da equipe** (`baixarMidia`): só URL/ref do **mesmo host** de `CMV_CHAT_BASE_URL`,
  `redirect: 'error'`, teto de 5 MB lido em streaming (aborta ao passar), tipo conferido por
  `detectarImagem` (M4 — SSRF).
- **Webhook**: se a doc do CMV oferecer assinatura HMAC do corpo com carimbo de tempo, o adaptador a
  usa (janela de 5 min) em vez de segredo estático; com segredo estático, ele tem ≥ 32 bytes aleatórios
  e viaja só em HTTPS (M6). Falha de autenticação é logada com IP e contagem, nunca com o valor
  recebido (L4).

## Erro único: `CmvErro`

| Campo | Tipo | Notas |
|---|---|---|
| `tipo` | `'negocio' \| 'indisponivel'` | FR-037: timeout, 5xx, sem resposta, credencial recusada, contrato a confirmar → `indisponivel`; 4xx com motivo → `negocio` |
| `codigo` | enum | `CMV_INDISPONIVEL`, `CMV_RECUSOU`, `CREDENCIAL_RECUSADA`, `CONTRATO_A_CONFIRMAR`, `DADOS_INVALIDOS` (mesmo enum de `ContaMotoristaCmv.erro_codigo`) |
| `mensagem` | string \| null | só `negocio`; saneada (padrão de CPF/CNPJ/e-mail removido) e truncada a 200 caracteres |

Nunca carrega corpo de requisição, URL com credencial nem o token.

## Operações

| Operação | Entrada | Saída | Usada por |
|---|---|---|---|
| `listarSetores()` | — | `Setor[]` | `lib/cmv-setores.js` |
| `localizarContato({chaveExterna})` | `chaveExterna = 'conta-motorista:<id>'` | `{contatoRef} \| null` | worker (FR-029) |
| `criarContato({chaveExterna, nome})` | `nome` = `montarNomeContato()` | `{contatoRef}` | worker |
| `atualizarContato({contatoRef, nome})` | | `void` | worker |
| `abrirAtendimento({contatoRef, setorId})` | | `{atendimentoRef}` | rota de envio (FR-015) |
| `enviarTexto({atendimentoRef, texto, chaveIdempotencia})` | texto 1..2000; `chaveIdempotencia` uuid repassada ao CMV se a API aceitar **[a confirmar]** | `{cmvMensagemId, enviadaEm}` | rota de envio |
| `enviarImagem({atendimentoRef, buffer, mime, texto?, chaveIdempotencia})` | mime ∈ jpeg/png/webp | `{cmvMensagemId, enviadaEm}` | rota de envio |
| `baixarMidia({midiaRef})` | ref vinda de um evento | `{buffer, mime}` (≤ 5 MB; tipo conferido por `detectarImagem`) | webhook |
| `autenticarWebhook(req)` | requisição crua | `boolean` (tempo constante, segredo atual ou anterior) | webhook |
| `normalizarEvento(req)` | requisição crua | `EventoCmv` | webhook |

Se a API real não aceitar imagem por upload direto, `enviarImagem` usa URL assinada de curta duração
servida pelo backend **[a confirmar]**; a assinatura da operação não muda.

### DTO `Setor`

| Campo | Tipo | Notas |
|---|---|---|
| `id` | string | opaco, `^[A-Za-z0-9_-]{1,64}$` (outro formato → setor descartado e logado) |
| `nome` | string | |
| `cor` | string | `#RRGGBB`; fora do formato → cor neutra padrão |
| `horario` | `{dia: 0..6, inicio: 'HH:MM', fim: 'HH:MM'}[]` | normalizado pelo adaptador (research Decision 3) |
| `atendentes` | number \| null | null se o CMV não informar |

### DTO `EventoCmv`

| Campo | Tipo | Notas |
|---|---|---|
| `tipo` | `'mensagem' \| 'encerramento' \| 'setor_alterado' \| 'ignorado'` | `ignorado` = evento que não interessa (ex.: mensagem enviada pela própria API) |
| `atendimentoRef` | string \| null | |
| `contatoRef` | string \| null | contato do evento, quando o CMV informar (conferido contra a conversa) |
| `cmvMensagemId` | string \| null | obrigatório em `mensagem` |
| `autorNome` | string \| null | nome exibível do atendente, truncado a 80 |
| `texto` | string \| null | truncado a 4000 |
| `midiaRef` | string \| null | anexo da equipe; não-imagem → mensagem gravada com o texto "A equipe enviou um anexo que o app ainda não abre." |
| `ocorridoEm` | ISO-8601 \| null | |

## Simulador (`lib/cmv-simulador.js`)

Implementa as mesmas operações em memória (setores configuráveis, contatos por `chaveExterna`,
atendimentos por `(contatoRef, setorId)`, falhas injetáveis por operação). Formato do evento aceito
pelo `normalizarEvento` do simulador é **próprio do simulador** (documentado no arquivo), não do CMV.
Cada chamada grava uma linha em `CMV_SIMULADOR_EVIDENCIA` (sem CPF: o nome do contato é registrado com
o CPF mascarado). A fronteira de segurança do webhook (segredo, tempo constante) é a mesma nos dois
modos.

---

## Rota: `POST /integracoes/cmv/webhook`

**Auth**: segredo compartilhado via `cmv.autenticarWebhook` (transporte do segredo **[a confirmar]**).
Pública no sentido de não usar sessão de usuário — exceção documentada ao Princípio II (plan.md
§Complexity Tracking). Montada em `server.js` **antes** do `express.json()` global, com
`express.raw({ type: '*/*', limit: '256kb' })` só nela. Rate limit 600/min por IP.

| Situação | Status | Corpo |
|---|---|---|
| segredo ausente/inválido | 401 | vazio |
| `CMV_WEBHOOK_SEGREDO` não configurado | 503 | vazio |
| corpo malformado / evento inválido | 400 | vazio |
| `mensagem` nova | 200 | `{"ok":true}` — grava, enfileira push e dispara `processarAviso` (fire-and-forget) |
| `mensagem` repetida (mesmo `cmvMensagemId`) | 200 | `{"ok":true}` — nada gravado, nenhum push (FR-019) |
| `encerramento` | 200 | `{"ok":true}` |
| `setor_alterado` | 200 | `{"ok":true}` — invalida o cache de setores da instância |
| atendimento/contato desconhecido, `ignorado` | 200 | `{"ok":true}` — log `[cmv-webhook] evento descartado: <motivo>` sem PII |
| falha do banco | 503 | vazio — o CMV reenvia; idempotência evita duplicata |
