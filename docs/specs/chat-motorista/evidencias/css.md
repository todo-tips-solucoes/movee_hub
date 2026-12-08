# Evidencia — CSS do Chat Externo (7.1, 2026-12-07)

`python3 conferir_seletores.py infra/cmv/chat-externo-app-motorista.css`:
```
Catálogo WS-30.388.0: 34 nome(s) conferido(s) e encontrado(s).
Resultado: 0 problema(s), 0 aviso(s).
Os nomes usados existem no catálogo. Não foi conferido, e continua por conta de quem escreve: se cada seletor está no elemento certo, se o valor vale naquele elemento e qual é o efeito visual.
exit=0
```

Prefixo (toda linha de seletor comeca por `.custom-css-chat-app[data-canal-estado]`): contagem de linhas sem prefixo = 0 (o grep da task 7.1.3 so olha linhas com `{`; conferidas tambem as terminadas em virgula). Chaves balanceadas: 29/29. Nada testado no painel real (parada P4).
