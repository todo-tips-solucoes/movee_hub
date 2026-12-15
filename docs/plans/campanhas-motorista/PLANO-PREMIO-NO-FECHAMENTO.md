# Campanhas — app mostra só o Top 20 (Parte A) e prêmio lançado no repasse no fechamento (Parte B) — PLANO

Ordem: **A primeiro** (urgente: campanha nova começa em 2026-12-14), B depois, em PRs separados.

---

# PARTE A — App do motorista: Top 20, posição oculta do 21º em diante, sem nomes de turno

Pedido da operação (2026-12-14):
- **Ranking:** exibir só o Top 20. Do 21º em diante, só um aviso de que está fora dos 20 primeiros, **sem a posição
  exata**.
- **Turnos:** remover da tela os nomes dos turnos válidos da campanha (a regra vai na divulgação).

## A.1 Onde isso aparece hoje (medido)

| Dado | Origem | Tela do app |
|---|---|---|
| Ranking de terceiros (até 10) | `hub_motorista_campanha` (0133) → chave `top10` (`posicao <= 10`) | pódio + lista (`campanhas/[id]/page.tsx` e `components/campanha-extrato.tsx`); no encerramento, `top10.slice(0,5)` |
| Minha posição | `eu.posicao`, `eu.posicaoAnterior`, `eu.acima` (vizinho de cima), `eu.posicaoHipotetica` | cartão de posição, "Você · Nº" fora do top, "Você ficou em Nº lugar", bloco "se você cumprisse o corte ficaria em Nº" |
| Minha posição na lista | `hub_motorista_campanhas` (0132) → `minhaPosicao` | card da home (`components/card-campanha.tsx`): "Nº" grande, "Você ficou em Nº", "X pontos para subir ao (N-1)º" |
| Nomes dos turnos | `campanha.turnos` no payload do detalhe | resumo do topo da campanha, `resumoPublico()` ("JANTAR · SÃO PAULO · só moto · 10 a 30/11") |

A lista "Seus turnos" do extrato (cada turno do próprio motorista, com dia e turno) **não** é a regra da campanha e
fica — interpretação registrada; se a operação quiser tirar também, é uma linha.

## A.2 Desenho

- **Segurança — o corte é no BANCO, não na tela.** Do 21º em diante o payload não leva posição nenhuma:
  `posicao`, `posicaoAnterior`, `posicaoHipotetica` (quando > 20), `acima` e `minhaPosicao` saem `null`, e entra
  `foraDoTop: true`. Esconder só na tela deixaria a posição legível no DevTools/rede. O vizinho de cima (`acima`)
  também revela a posição e sai.
- **Deduplicação:** o 20 mora em **uma** função SQL (`hub_campanha_app_top_n()`); as duas RPCs a usam e o payload
  leva `topN` para o app escrever "fora dos 20 primeiros" sem redigitar o número. A chave `top10` mantém o nome
  (contrato com o app no ar durante o deploy; o conteúdo passa a ter até `topN` linhas) — renomear quebraria o
  app antigo nos minutos entre a migration e a imagem nova.
- **Turnos:** `turnos` sai do payload do app (detalhe) e de `resumoPublico`. O hub segue mostrando os turnos
  (é onde a campanha é configurada).
- **Prêmio:** quem está numa faixa premiada além do 20º (ex.: faixa 21–30) continua vendo o prêmio da faixa — é a
  faixa, não a posição exata.
- **Performance/escala:** a consulta do ranking só muda o limite (10 → 20) sobre o índice
  `idx_campanharanking_situacao_posicao`; payload cresce 10 linhas de nome abreviado.

## A.3 Mudanças

- **Migration 0141** (aditiva): `hub_campanha_app_top_n()`; `hub_motorista_campanha` (corpo vivo da 0133) e
  `hub_motorista_campanhas` (corpo vivo da 0132) recriados com o corte. Rollback = reaplicar os corpos de origem.
- **App:** cartão de posição, linha "Você", resultado do encerramento e card da home tratam `foraDoTop`
  ("Você está fora dos 20 primeiros"); `foraDoTop10()` some (o servidor já diz); `resumoPublico` sem turnos.
- **Backend:** nenhuma mudança de código (o DTO repassa o payload); testes de contrato ajustados se precisarem.

## A.4 Verificação

- `hub-campanhas-db.sh`: 25 classificados → `top10` com 20 linhas; o 21º e o 25º recebem `foraDoTop` e **nenhum**
  campo de posição (varredura do JSON inteiro, não só das chaves conhecidas); o 20º vê a posição; lista do app
  idem; `turnos` ausente do payload do app; hub inalterado. Controle negativo: voltar o corte → checks falham.
- App: `npm test` (lib/campanhas.test.ts), tsc, lint, `next build`.
- Revisão adversarial independente (privacidade da posição + UI) antes do PR.

## A.5 Deploy e achados das revisões (2026-12-14)

- **Ordem: app do motorista PRIMEIRO, migration 0141 logo depois.** O app novo sobre o payload antigo funciona como
  antes (`topN` ausente → 10, num único fallback em `buscarCampanha`). A ordem inversa (0141 com o app antigo) faria o
  bundle antigo mostrar "Você ainda não rodou" para quem está do 21º em diante até o service worker trocar o bundle.
- Revisão de segurança (independente): nenhum caminho de código entrega a posição exata além do 20º. **Dependem do
  cadastro, não do código** (decisão do operador):
  1. faixa de prêmio de **uma posição só** além do 20º (ex.: 22º–22º) revela a posição a quem está nela — é a faixa
     que o operador cadastrou;
  2. a lista "Seus turnos" (só os turnos do próprio motorista) mostra o nome do turno de cada linha — por eliminação
     revela quais turnos contam;
  3. a **descrição** da campanha é texto livre: se citar os turnos, eles aparecem.
- Revisão de UI: aceitos — manchete "Ganhou prêmio!" para quem ficou fora do Top 20 com prêmio de faixa; travessão
  neutro no lugar do troféu; texto "fora dos N primeiros" em cor principal; fallback do `topN`. Não aceitos (com
  motivo): mover "Seus indicadores" para cima (ordem do protótipo aprovado), reescrever "fora dos 20 primeiros"
  (texto pedido pela operação), repetição do texto na linha da lista (cosmético).

---

# PARTE B — Prêmio em dinheiro lançado no repasse no fechamento

Pedido do operador (2026-12-14): *"para premiação apurada diretamente na campanha e no sistema hub, considerar o
valor cadastrado na campanha e puxar esse valor de lá quando o fechamento ocorrer."* A planilha do Lançamento
externo fica só para eventos de premiação avulsos (teto R$ 100.000/linha, no ar desde a 0139).

## 1. Como é hoje (medido no código vivo)

| Passo | Quem | Onde |
|---|---|---|
| Campanha fecha, grava `CampanhaVencedor` (posição → prêmio) | automático | `hub_campanha_fechar_interno` (0132), chamado por `hub_campanhas_recalcular_ativas` a cada importação e pelo botão "fechar" |
| Alguém clica **"Baixar planilha de prêmios em dinheiro"** | manual (hub) | `hub_campanha_marcar_exportado` (0133): carimba `exportado_em` e `data_pagamento = GREATEST(data_premio, hoje)`, desviando para o **próximo dia livre** se o CNPJ já tem prêmio exportado naquele dia (chave do Lançamento externo é `(empresa, cnpj, data, tipo)`) |
| Financeiro importa a planilha como "Prêmio de campanha" | manual | `hub_lancamento_externo_aplicar` (0117/0139): resolve CNPJ → entregador **da empresa 6**, idempotência, semana fechada, insere `LancamentoExterno` |
| Valor soma ao repasse da semana que contém `data_pagamento` | automático | fechamento do repasse |

Se ninguém baixar e importar, o vencedor fica premiado **e o dinheiro nunca entra**.

**Onde isso já aparece na tela** (regra do CLAUDE.md antes de propor UI): aba Vencedores de
`app/hub/dashboard/campanhas/[id]/page.tsx` — coluna de situação do dinheiro ("Aguardando a planilha" /
"Na planilha de dd/mm" / "Sem CNPJ: fora da planilha"), coluna da data de pagamento e o botão "Baixar planilha de
prêmios em dinheiro". O plano **reusa essas mesmas colunas** trocando o texto; não cria tela nem card.

## 2. Como fica

Um passo novo, **"lançar prêmios pendentes"**, faz numa transação o que hoje são os passos 2 e 3 para cada vencedor
de dinheiro ainda não exportado:

1. escolhe a data com a **mesma regra** do `marcar_exportado` (data do prêmio ou hoje, próximo dia livre);
2. carimba `exportado_em` / `data_pagamento` no vencedor;
3. insere o `LancamentoExterno` tipo `PREMIO_CAMPANHA` com o valor **lido de `CampanhaPremio.valor_centavos`**
   (sem teto de planilha), `criado_por = Campanha.lancada_por`, observação `Campanha <nome> — <n>º lugar`;
4. grava no vencedor o `lancamento_externo_id` (ou o motivo da pendência).

**Quando roda:** no fim do `hub_campanha_fechar_interno` (o fechamento) **e** na varredura de 60 s que já existe
(`hub-push-worker` → `hub_campanhas_avisar_inicio`). A varredura cobre o prêmio com data futura (espera a data) e a
pendência resolvida depois (ex.: motorista ganhou CNPJ).

**Por que isso não paga em dobro:** a chave do lançamento e a data são as mesmas que a planilha produziria. Se
alguém ainda baixar e importar a planilha de uma campanha já lançada, cada linha volta `JA_APLICADO` (mesma chave,
mesmo valor) — comportamento que já existe e já é testado (C10/idempotência da 0117). Vencedor **já exportado**
antes do deploy nunca é lançado pelo passo novo (pode ter sido importado à mão).

**Deduplicação (pilar):** o miolo do `hub_lancamento_externo_aplicar` (resolver entregador da 6, idempotência,
semana fechada, semana anterior à apuração, INSERT) vira **uma** função interna usada pela planilha **e** pelo
lançamento automático. A escolha do dia livre sai do `marcar_exportado` para uma função interna usada pelos dois.
Nenhuma regra é redigitada.

## 3. Pendências visíveis (nunca somem)

| Motivo | Texto na coluna de situação |
|---|---|
| data do prêmio no futuro | `Entra no repasse em dd/mm` |
| CNPJ sem motorista na empresa 6 / sem CNPJ | `Sem motorista no repasse: corrigir o cadastro` (retenta sozinho) |
| semana da data já fechada | `Semana já fechada: lançar pela planilha` |
| lançado | `No repasse de dd/mm` |

## 4. Mudanças

- **Migration 0142** (aditiva): `CampanhaVencedor.lancamento_externo_id bigint NULL REFERENCES "LancamentoExterno"`
  + `pendencia text NULL`; funções internas extraídas; `hub_lancamento_externo_aplicar` passa a chamar o miolo
  (comportamento idêntico, provado pelo driver de 155 checks); `hub_campanha_fechar_interno` chama o passo novo;
  RPC da varredura; `hub_campanha_vencedores` devolve `lancamentoExternoId`/`pendencia`.
- **Backend:** worker de 60 s chama a RPC nova; DTO dos vencedores.
- **Hub:** textos da coluna de situação; botão da planilha **sai** para campanhas novas (fica só enquanto houver
  vencedor exportado antes do deploy, para quem ainda precisa importar).
- **Segurança:** funções internas `SECURITY DEFINER` sem `EXECUTE` para `authenticated`; nada de valor vem do
  cliente; RLS inalterada.
- **Escalabilidade/performance:** um laço por vencedor de dinheiro (≤ 500 por campanha), índice parcial
  `WHERE exportado_em IS NULL` para a varredura não ler vencedores antigos.

## 5. Verificação

- Driver `hub-campanhas-db.sh`: fechar campanha com 3 prêmios em dinheiro → 3 `LancamentoExterno` com os valores da
  campanha (inclusive R$ 22.500); 2 campanhas com o mesmo vencedor no mesmo dia → dias diferentes, ninguém some;
  reimportar a planilha → `JA_APLICADO`; vencedor exportado antes → não lança; data futura → espera e lança na
  varredura; CNPJ sem motorista → pendência e lança depois de corrigir; semana fechada → pendência.
- Driver `hub-lancamento-externo-integration.sh` inteiro verde após a extração do miolo (regressão da planilha).
- Controles negativos com guarda anti-oco (remover o passo do fechamento; remover o filtro de já-exportado).
- Unit + vitest + tsc + build + E2E campanhas; revisão adversarial independente antes do PR.
- **Semana inteira até a seguinte** (lição de `repasse-gera-movimento`): fechar campanha → lançar → fechar repasse
  → conferir o valor no repasse e que nada trava a semana seguinte.

## 6. Decisões do operador (pendentes; sem resposta, vale a recomendação)

1. **Campanhas já encerradas com prêmio em dinheiro ainda não exportado:** lançar sozinho no deploy, ou deixar na
   planilha? Recomendação: **deixar na planilha** — não dá para saber se alguém já pagou por fora.
2. **Data:** respeitar a "data do prêmio" da campanha (entra no repasse da semana dessa data). Recomendação: **sim**.

## 7. Fora do escopo

Prêmio de objeto (segue a entrega manual); campanha de empresa fora do grupo Movee (fica como pendência visível).

## 8. Implementação e revisões (2026-12-15, migration 0142)

Mudanças em relação ao desenho acima, todas medidas:

- **Pendência registrada para tudo:** não existe a coluna `premio_no_repasse` em `Campanha`. Vencedor de dinheiro não
  exportado no momento da 0142 fica `pendencia='PLANILHA'` (só na 1ª aplicação); o resto é decidido pelo vencedor.
- **A planilha só trata o que o automático não trata** (`hub_campanha_marcar_exportado` e `precisaPlanilha()` no hub,
  mesma regra): pendência nula, `PLANILHA` ou `FORA_DO_GRUPO_MOVEE`. As outras pendências o sistema retenta sozinho
  na varredura (o "hoje" avança, a configuração aparece, o vínculo do motorista chega); carimbar pela planilha as
  tiraria da automação. Já lançado no repasse não volta na planilha. Textos da coluna: `No repasse`,
  `Entra no repasse em dd/mm`, `CNPJ sem motorista cadastrado` (rótulo do Lançamento externo),
  `Ainda não entrou no repasse: o sistema tenta de novo`, `Lançamento excluído do repasse`.
- **Excluir o lançamento automático** no Lançamento externo (auditado) é permitido: o vencedor fica `EXCLUIDO` e o
  automático não relança (não desfaz a decisão do financeiro); a planilha volta para relançar à mão.
- **Travas:** repasse(6) antes da exportação da campanha, ordem única (a varredura passa por várias empresas numa
  transação; a ordem inversa dava deadlock com o fechamento de outra empresa). O lançamento no fechamento roda dentro
  da importação e segura a trava do repasse até o fim dela — aceito: acontece uma vez por campanha.
- **Dia livre por CNPJ** (sem filtro de empresa): a chave do lançamento é `(6, cnpj, dia, tipo)`.
- **Vencedor tem de ser entregador da 6:** uma conta tem um só entregador (`idx_entregador_motorista_id_unico`) e o
  lançamento é da 6. Campanha de filial cai em `CNPJ_SEM_MOTORISTA` — igual à planilha hoje.
- **Teto de R$ 100.000 por prêmio também no automático** (decisão do operador de 2026-12-15, depois de a revisão
  apontar que um prêmio digitado errado entraria no repasse sem conferência humana). O teto por tipo virou função
  única, `hub_lancamento_externo_teto()`, usada pela planilha e pelo automático. Acima dele o prêmio fica pendente
  (`VALOR_ACIMA_DO_TETO`, "Acima do teto de R$ 100.000,00: conferir o valor do prêmio") e também não vai para a
  planilha, que recusaria igual.
- **Ordem do deploy:** migration 0142 → backend → frontend_v2. Frontend novo sem a migration esconderia o botão da
  planilha sem que nada fosse lançado.
- Revisões recusadas com motivo: `criado_por = lancada_por` (não há usuário de sistema; a observação diz a campanha);
  índice parcial guarda vencedores de objeto para sempre (custo desprezível); teto de data por fuso da configuração
  (a 6 é São Paulo).
