# Evidencia — card "Fale com a Movee" (6.1, 2026-12-07)

- `components/card-fale-com-a-movee.tsx` + `lib/chat-externo.ts` (`urlChatExterno`: so `https://` valido) + icone `Chat` (Material `chat`).
- Posicao: na home (`app/(app)/movimento/page.tsx`), depois de `NotificacoesCard`, FORA do bloco do movimento aberto — nao existe um "card de resumo da semana" separado na home (o hero de valor so renderiza com movimento aberto), e o chat deve aparecer tambem sem movimento. Se o operador quiser abaixo do hero, e mover uma linha.
- Gates (M): `npm test` 160 pass / 0 fail; `tsc --noEmit` sem erro; lint indisponivel no M (baseline); `next build` ok (disco 22 G, swap ativa); detector impeccable sobre o card: 0 achados.
- Prova de bundle (build com `NEXT_PUBLIC_CHAT_EXTERNO_URL=https://exemplo.invalid/e?x=1`): a URL aparece em `.next/static/chunks/app/(app)/movimento/page-*.js`.

## Como a variavel chega ao build (linha da P3)

`NEXT_PUBLIC_*` e inlinada em build; o `Dockerfile` do M ganhou `ARG NEXT_PUBLIC_CHAT_EXTERNO_URL` + `ENV`. Linha do operador:

    docker build --memory=2g --build-arg NEXT_PUBLIC_CHAT_EXTERNO_URL='<link e= da conexao>' -t registry.todo-tips.com/<imagem-motorista>:<rotulo>-<sha7> app_homologacao/frontend_motorista

Sem o argumento (ou sem https) o card nao aparece. Prova de bundle pos-deploy: buscar o link `e=` no JS servido de `/movimento`.

## Tela "Chat do app" no hub (6.2, 2026-12-07)

- Antes de codar: nenhuma tela do hub mostra setores do CMV nem a saude da fila de contatos (modulos existentes: motoristas, avisos, adiantamentos, campanhas...). A saude (9 numeros) so existia na RPC `hub_cmv_saude`.
- `V/app/hub/dashboard/chat_app/page.tsx` + `V/lib/hub/chat-app-api.ts`; navegacao: o hub monta o menu pelos `modulos[]` do `GET /me` e a rota por convencao `/hub/dashboard/<codigo>` — so foram acrescentados icone, descricao e rotulo da permissao `chat_app.configurar` em `module-nav.ts`/`rotulo-permissao.ts`.
- Gates (V): vitest 117 arquivos / 1219 testes / 0 falhas; `tsc --noEmit` 0 erros; lint 29 problemas = baseline (5 erros + 24 avisos, 0 novo); `next build` ok (rota `/hub/dashboard/chat_app` gerada; disco 22 G, swap ativa); detector impeccable (`--json`) na pagina: `[]` (0 achados).

## Card e push pelo mesmo caminho /chat (2026-12-08)

- Por que: a doc do CMV (cmv-ajuda, `chat-externo.md`) diz que o chat "lembra a conversa no mesmo navegador" e que "cada entrada por um navegador novo abre um atendimento novo". O card abria o chat em janela nova (`target="_blank"`) e o toque no push ia a `/chat` dentro do app: dois caminhos, risco de dois contextos de armazenamento e de atendimentos duplicados (visto em Android com o PWA instalado).
- O que mudou: o card "Fale com a Movee" agora é um `next/link` para `/chat` na mesma janela (sem `target`, sem `rel`, sem aviso "abre em nova janela"); `/chat` segue sendo o único ponto que faz `window.location.replace` para o Chat Externo (inalterado). Continua escondido sem URL https (mesma `urlChatExterno`). Spec E2E `motorista-chat.spec.ts` ajustado (href `/chat`, sem `target`); não foi executado nesta etapa. A prova de bundle pós-deploy da URL do chat passa a procurar o chunk da rota `/chat`, não o de `/movimento`.
- Gates: `npm test` do app 162 testes / 162 ok / 0 falhas; `tsc --noEmit` 0 erros; `npm run build` ok (disco 23 G livres, swap ativa).
- Limite: isso REDUZ duplicatas, mas NÃO garante o mesmo atendimento (troca de aparelho, mais de 24 h, toque em "Começar nova"). A garantia depende da "entrada autenticada" no CMV (`docs/plans/chat-motorista/ENTRADA-AUTENTICADA-CMV.md`, em elaboração).
