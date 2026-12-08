# Evidencia — CSS do Chat Externo (7.1, 2026-12-07; corrigido 2026-12-08)

## Causa medida (DOM/CSSOM da pagina publica, 2026-12-08)
O CSS chegava a pagina (`<style id="custom-css-chat">`, 29 regras, sem erro) mas nao surtia efeito:
1. Todo seletor exigia `.custom-css-chat-app[data-canal-estado]`, atributo que SO existe na pagina da conversa (link `h=`). Na entrada (`e=`) a raiz `#app.custom-css-chat-app` nao o tem: nada casava.
2. O CSS base estiliza por ID (`#app`, `#screen.com-entrada`, `#header`, `#head-title`, `#head-sub`, `#avatar`, `#banner`, `#composer`, `#input-wrap`, `#send`, `#lista`, `#canal-encerrado`, `#canal-bloqueada`, `#nova-conversa`, `#carregando`). Seletor so de classes perde para id, mesmo vindo depois.
3. Entrada e baloes sao estilizados so por classes no CSS base (`.entrada-cartao`, `.entrada-botao`, `.entrada-campo input`, `.row.out .bubble`, `.carregando-trilho`): ali a regra nossa vence sem `!important`.

## O que mudou (so `infra/cmv/chat-externo-app-motorista.css`)
- Entrada: removido o prefixo `[data-canal-estado]` de todas as regras `.custom-css-chat-entrada*` (a ancora ja e exclusiva do link `e=`). Sem `!important`.
- Nova regra `.custom-css-chat-screen:has(.custom-css-chat-entrada) { background: #f9f2e8 !important }` (fundo da tela de entrada, que e por id).
- Conversa (`h=`): mantido o prefixo; `!important` em cada declaracao de raiz, topo, titulo/subtitulo, avatar, faixas (encerrado/bloqueada/banner), barra de digitacao, campo, enviar, anexar/emoji, sidebar e nova conversa. Sem `!important` em baloes, hora, divisor de data e list-item/badge/unread.
- Removidas as regras de `.custom-css-chat-loading` e `-loading-bar`: nao ha ancora documentada que as limite ao canal sem atingir o Modo Alternativo.
- Cabecalho do arquivo reescrito (o comentario nao chega a pagina; o CMV o descarta — esperado).

## Conferencia
`python3 conferir_seletores.py infra/cmv/chat-externo-app-motorista.css`:
```
Catalogo WS-30.388.0: 33 nome(s) conferido(s) e encontrado(s).
Resultado: 0 problema(s), 0 aviso(s).
exit=0
```
Chaves balanceadas: 28/28.

## Pendente
Validacao final: colar no painel e conferir no celular a entrada (`e=`) e uma conversa `h=` real. Nada disso foi testado no painel.
