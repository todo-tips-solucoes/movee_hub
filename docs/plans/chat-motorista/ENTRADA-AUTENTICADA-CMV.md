# Pedido de recurso ao Chat Master Veloz: entrada autenticada no Chat Externo

Status: **especificação para a equipe de desenvolvimento do Chat Master Veloz** (decisão do operador,
2026-12-08). Nada disto existe hoje. É o que garante **um atendimento por motorista**: o mesmo
`ticketId` sempre, com protocolos novos a cada retomada, para manter o histórico num lugar só.

## O problema medido (2026-12-08)

- Conexão 161 "App Motoristas" (Chat Externo). O mesmo número 5511967296849 ficou com **dois
  atendimentos abertos ao mesmo tempo**: 175815 (10:41) e 175821 (10:47), ambos no Financeiro. O
  menu de saudação reapareceu do zero no segundo.
- A documentação oficial explica o comportamento:
  - "Cada entrada por um navegador novo abre um atendimento novo, com protocolo próprio, mesmo que o
    telefone seja o mesmo" (Central de Ajuda, artigo **Chat Externo**).
  - A página "lembra a conversa no mesmo navegador", por até 24 horas, e depende do toque em
    "Continuar a conversa anterior" (artigo **Chat Externo**; catálogo de CSS, `data-etapa="pergunta"`).
  - Criar ticket por API numa conexão de Chat Externo é recusado:
    `400 ERR_CHAT_EXTERNO_SO_PELA_PAGINA` (artigo **API Criar Ticket**).
- No código da página, a memória da conversa fica no `localStorage` da origem, com chave derivada
  de um token. Ou seja, todo o estado é local ao navegador.

Conclusão: hoje o mesmo atendimento só se mantém no mesmo aparelho e no mesmo navegador, em menos
de 24 h e com o toque em "Continuar". Trocar de celular, reinstalar o app ou passar de 24 h sempre
abre um atendimento novo, por desenho.

**Por que não juntar pelo telefone na entrada pública:** o telefone digitado não é verificado
("Qualquer pessoa pode digitar o número de outra", artigo **Chat Externo**). Além disso, a lista
lateral da página mostra "os protocolos dele com a empresa, de qualquer conexão". Juntar por telefone
exporia o histórico de um motorista a quem digitasse o número dele. A identidade precisa vir de quem
já autenticou o motorista: o backend do hub.

## O que se pede

Convenções iguais às da API atual: base da instância (`https://api.chatmasterveloz.com/api/...`),
`Authorization: Bearer <Token da Conexão>` da conexão de Chat Externo. A chamada é **servidor a
servidor**: o token nunca vai ao celular.

### 1. Gerar link de entrada autenticada

`POST /api/chat-externo/entrada-autenticada` (JSON)

```json
{
  "contato": {
    "externalId": "conta-motorista-1846",
    "number": "5511967296849",
    "name": "Nome Completo — CPF 123.456.789-00",
    "cpfcnpj": "12345678900"
  }
}
```

- **`contato.externalId`** (obrigatório): identificador estável do cliente no sistema integrado. A
  plataforma acha o contato por ele (e, na primeira vez, pelo `number`) e grava o vínculo.
- **Atendimento:** a plataforma usa **o atendimento deste contato nesta conexão**.
  - aberto ou aguardando: retoma o mesmo;
  - encerrado: reabre o mesmo `ticketId` com protocolo novo, como "Novo ticket ao reabrir" desligado;
  - inexistente: cria em Aguardando, no fluxo normal do Setor.
- **Resposta `200`:** `{ "url": "https://app.chatmasterveloz.com/chat/index.html?...", "expiraEm": "<ISO>" }`.
  A `url` leva um **passe de uso único e vida curta**, sugerido em 120 s, ligado à conexão e ao
  contato. A página troca o passe pela sessão normal do canal (a mesma do link `h=`) e segue como
  hoje: lembra no navegador, mostra o histórico e permite responder.
- **O passe nunca dá acesso a outro contato:** o passe usado, expirado ou de outra conexão é recusado
  com uma página "link expirado, volte ao app".
- **O atendimento entra marcado:** em vez de "Telefone informado, não verificado", aparece
  "Identidade informada pelo sistema integrado".
- **Erros nomeados** no padrão `ERR_*`:
  - contato na Blacklist;
  - conversa bloqueada (aí a página mostra "pausada", como hoje);
  - limite de taxa (`429`).

### 2. (Opcional) Saber o atendimento sem abrir a página

O aviso do Webhook da Conexão passa a trazer `contato.externalId`, além do `chamadoId`, para
rotear o push sem depender de telefone.

## Do lado da Movee (implementado quando o recurso existir)

- **Backend:** rota autenticada do motorista, `GET /api/v1/motorista/chat/link`. A identidade sai
  do cookie de sessão, resolvida no servidor e nunca do corpo (constitution §I–III). A rota chama o
  item 1 com a conta do motorista e devolve só a `url`.
- **App:** a página `/chat` (hoje o único caminho para o chat, desde a correção de 2026-12-08) busca
  a `url` nessa rota e redireciona. Sem o recurso, ou com erro, cai no link de entrada atual.
- O cliente único do CMV (`lib/cmv-client.js`) ganha uma operação; nada é duplicado.

## Critério de aceite

O mesmo motorista abrindo o chat pelo app em dois celulares diferentes, e de novo depois de 24 h,
cai **no mesmo `ticketId`**. Com o atendimento encerrado, ele reabre com protocolo novo. Um passe
reutilizado ou expirado é recusado.
