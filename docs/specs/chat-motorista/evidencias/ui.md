# Evidencia — card "Fale com a Movee" (6.1, 2026-12-07)

- `components/card-fale-com-a-movee.tsx` + `lib/chat-externo.ts` (`urlChatExterno`: so `https://` valido) + icone `Chat` (Material `chat`).
- Posicao: na home (`app/(app)/movimento/page.tsx`), depois de `NotificacoesCard`, FORA do bloco do movimento aberto — nao existe um "card de resumo da semana" separado na home (o hero de valor so renderiza com movimento aberto), e o chat deve aparecer tambem sem movimento. Se o operador quiser abaixo do hero, e mover uma linha.
- Gates (M): `npm test` 160 pass / 0 fail; `tsc --noEmit` sem erro; lint indisponivel no M (baseline); `next build` ok (disco 22 G, swap ativa); detector impeccable sobre o card: 0 achados.
- Prova de bundle (build com `NEXT_PUBLIC_CHAT_EXTERNO_URL=https://exemplo.invalid/e?x=1`): a URL aparece em `.next/static/chunks/app/(app)/movimento/page-*.js`.

## Como a variavel chega ao build (linha da P3)

`NEXT_PUBLIC_*` e inlinada em build; o `Dockerfile` do M ganhou `ARG NEXT_PUBLIC_CHAT_EXTERNO_URL` + `ENV`. Linha do operador:

    docker build --memory=2g --build-arg NEXT_PUBLIC_CHAT_EXTERNO_URL='<link e= da conexao>' -t registry.todo-tips.com/<imagem-motorista>:<rotulo>-<sha7> app_homologacao/frontend_motorista

Sem o argumento (ou sem https) o card nao aparece. Prova de bundle pos-deploy: buscar o link `e=` no JS servido de `/movimento`.
