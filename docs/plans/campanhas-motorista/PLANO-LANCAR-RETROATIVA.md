# Plano: lançar campanha com data final no passado (0135)

Pedido do operador (03/12): hoje só dá para lançar campanha com fim em hoje ou depois. Ele quer conseguir lançar
campanha cuja data final já passou.

## Decisões do operador (03/12)

| # | Pergunta | Decisão |
|---|---|---|
| R1 | Limite para trás | Fim até **92 dias** atrás, inclusive (`data_fim >= hoje_sp - 92`), o mesmo teto da duração máxima |
| R2 | Depois de lançar | Fica em **apuração**: o ranking é calculado no lançamento, e os vencedores só congelam no botão "Fechar" ou sozinhos na próxima importação |
| R3 | Aviso "A campanha terminou" | **Igual às demais**: só sai se a campanha estiver visível no app e com aviso ligado. Ela nasce oculta |

## Diagnóstico: onde a regra mora hoje

- **Banco.** `hub_campanha_lancar` (corpo vivo na 0133, linha ~1115) recusa `c.data_fim < hub_hoje_sp()` com o token
  `FIM_NO_PASSADO`. O rascunho (`hub_campanha_salvar` / `validarCampanha`) **já aceita** fim no passado.
- **Hub.** `lib/hub/campanhas-form.ts:264` (`paraLancar && dataFim < hoje`) e a mensagem `FIM_NO_PASSADO` em
  `lib/hub/campanhas-api.ts:45`.
- **Backend.** Não valida data contra hoje. Só mapeia o token para 422, e o mapeamento continua igual.

### O ciclo de vida já comporta o caso, sem código novo

- **Situação.** `hub_campanha_situacao` devolve `apurando` para campanha lançada com `hoje > data_fim`.
- **Lançamento.** `hub_campanha_lancar` já recalcula o ranking na mesma transação quando
  `data_inicio <= hoje AND data_inicio <= max(mv_performance_dia)`.
- **Fechamento automático.** Quem fecha é `hub_campanhas_recalcular_ativas`, chamada a cada importação
  (`hub-import-processor.js`):
  - nota sem categorias: fecha com `v_max >= fim` e `hoje >= fim + 1`;
  - extrato e nota com categorias: exigem `fim + 3` e faturamento importado depois disso.
- **Fechamento manual.** `hub_campanha_fechar` aceita `apurando` a partir de `fim + 3`.
- **Desconsiderar turno.** O da 0134 vale em campanha lançada e ainda não fechada, o que inclui `apurando`. É a
  janela de conferência de R2.
- **Pagamento.** O do prêmio em dinheiro usa `GREATEST(data_premio, hoje SP)` na exportação, então uma data do
  prêmio no passado paga na próxima exportação, sem defeito.

### Onde o dado aparece hoje

O diálogo "Revisar e lançar" (`components/hub/campanha-lancar-dialog.tsx:99`) já mostra um aviso quando o
**início** já passou: "Esta campanha começou em …". O aviso novo, de fim no passado, entra **no mesmo lugar e no
mesmo formato** (`role="note"`, ícone `TriangleAlert`). Não ganha tela nem rótulo novo.

## Desenho

### Banco: migration `0135_campanhas_lancar_retroativa.sql` (aditiva e idempotente)

- A migration redefine **só** `hub_campanha_lancar(int)`. O corpo é **copiado do vivo (0133)**, sem nenhuma outra
  mudança, com uma troca: `IF c.data_fim < hub_hoje_sp() - 92 THEN RAISE EXCEPTION 'FIM_NO_PASSADO' …`.
  - O token **continua** `FIM_NO_PASSADO`, para não duplicar vocabulário nem mexer no mapeamento do backend e do
    hub. O significado passa a ser "o fim está antes do limite de 92 dias".
  - Comentário `-- 0135 (R1)` no ponto da troca.
  - `REVOKE`/`GRANT` iguais aos da 0133 para essa função (conferir no fim da 0133).
- O cabeçalho registra as decisões R1–R3 e o **rollback**: reaplicar o corpo da 0133. Isso é seguro mesmo com
  campanha retroativa já lançada, porque a regra só atua no lançamento.
- Sem tabela nova, sem dado novo e sem tocar em outra função.

### Backend

Nenhuma mudança de código. Conferir só que `validarCampanha` e `validarLancar`, se existirem, não comparam com hoje.

### Hub (frontend_v2)

- **`lib/hub/campanhas-form.ts`:** a regra de `paraLancar` passa a ser `f.dataFim < somaDias(ctx.hoje, -92)`, com a
  mensagem `Para lançar, o fim pode ser no máximo 92 dias atrás.` O 92 vira constante em `LIMITES`
  (ex.: `LIMITES.fimPassadoMaxDias = 92`). Reusar o helper de soma de dias que já existe no arquivo ou em
  `campanhas-dto.ts`, sem criar outro.
- **`lib/hub/campanhas-api.ts`:** a mensagem de `FIM_NO_PASSADO` passa a ser
  `A campanha terminou há mais de 92 dias. Para lançar, o fim pode ser no máximo 92 dias atrás.`
- **`components/hub/campanha-lancar-dialog.tsx`:** quando `form.dataFim < hojeSP()`, mostra **em vez do** aviso de
  início, no mesmo formato: `Esta campanha já terminou em {dd/mm}. O ranking é calculado agora e ela fica em
  apuração: os vencedores só são definidos ao fechar.` Os dois avisos nunca aparecem juntos (fim no passado
  implica início no passado).

### Testes

- **`infra/hub/testes/hub-campanhas-db.sh`:**
  - Ajustar os dois checks que hoje esperam `FIM_NO_PASSADO` para fim recente (linhas ~345 e ~1133). Passam a usar
    fim antes de `hoje - 92`.
  - Adicionar a seção `(0135)`:
    - `fim = hoje - 1` lança, a situação vira `apurando` e o ranking é gravado na mesma transação (quando há dado);
    - `fim = hoje - 92` lança (limite inclusivo);
    - `fim = hoje - 93` devolve `FIM_NO_PASSADO`;
    - a campanha retroativa **não** é fechada no lançamento (`fechada_em IS NULL`, sem `CampanhaVencedor`);
    - `hub_campanha_fechar` dela funciona em `fim + 3` e gera os vencedores;
    - o desconsiderar turno (0134) funciona em `apurando`;
    - o check de corpo vivo da linha ~1319 é atualizado para a 0135.
  - Controle negativo `CAMP_NEG=retroativa`: reaplica o corpo da 0133 e confere que só os checks da 0135 caem, com
    guarda anti-oco (conferir que o corpo revertido tem `data_fim < hub_hoje_sp()` sem o `- 92`).
- **Unit do hub:**
  - `campanhas-form.test.ts`: os limites 92 e 93 e o rascunho sem trava;
  - `campanha-lancar-dialog.test.tsx`: o aviso de fim no passado aparece e substitui o de início;
  - `campanhas-api.test.ts`, se testar o texto.
- **E2E:** `11-hub-premio-exportar.spec.ts`, teste `d)`. Hoje ele prova a recusa (`fim = T`, com "hoje" em T+1).
  Passa a provar o caminho novo, com o mesmo cenário:
  - o diálogo mostra o aviso "já terminou";
  - lança;
  - a página mostra a situação "Apurando" e o ranking.

  Ajustar o comentário do driver `hub-campanhas-e2e-browser.sh:23`.

## Pilares

- **Deduplicação:** um token só (`FIM_NO_PASSADO`), um corpo de função, a constante 92 num lugar só em cada camada
  (banco e `LIMITES`), e o aviso reusa o componente e o formato do aviso de início.
- **Desempenho:** sem custo novo. O recálculo do lançamento já roda hoje para campanha em andamento com início até
  92 dias atrás, e a duração continua limitada a 92 dias.
- **Segurança:** a mesma `hub_campanha_carregar(p_id, 'campanhas.gerir', true)`, o mesmo teto de campanhas ativas e
  os mesmos grants. Nada de escopo vem do corpo da requisição.
- **Escalabilidade:** o teto A11 (10 ativas por entidade) continua valendo, e a campanha retroativa conta como ativa
  até fechar.

## Dívida declarada (fora do escopo)

`hub_campanha_opcoes` olha só os últimos 60 dias para praças e turnos e os últimos 30 para a cobertura de pedidos.
Numa campanha retroativa, uma praça ou turno que só existiu no período antigo devolve `OPCAO_DESCONHECIDA`, e a
cobertura de pedidos é medida no período recente, não no da campanha. Isso é raro, porque praças e turnos são
estáveis, e é a mesma dívida já declarada na 0134.

## O que a verificação mudou (03/12)

- **Revisão adversarial.** Não houve achado bloqueante nem alto. Três achados foram aplicados:
  - O aviso do diálogo prometia "vencedores só ao fechar", mas a retroativa **fecha sozinha na próxima importação**.
    O texto passou a dizer isso e pede para ligar a visibilidade no app antes de lançar. Fechada oculta, o aviso de
    resultado não sai depois.
  - O detalhe mostrava "fecha sozinha em {fim+3}" com data já passada. Agora mostra "na próxima importação".
  - Faltava teste do fechamento automático da retroativa. Entrou um check com `hub_campanhas_recalcular_ativas`
    fechando e gerando os vencedores.
- **Dívida declarada a mais.**
  - Cobertura de pedidos: é medida nos últimos 30 dias. Numa retroativa com peso de pedidos e sem pedidos no
    período, o ranking sai com pedidos zerados.
  - App do motorista: o card "Resultado final" da Início só aparece até 7 dias depois do **fim**, então uma
    retroativa antiga aparece só na lista. Corrigir exige deploy do app.
- **E2E.** O spec 15 (0134) estava flaky: havia um `expect` dentro do `expect.poll`. Corrigido para o poll repetir.

## Execução

W1 (banco, backend e hub em uma onda, porque a mudança é pequena) → gates → revisão adversarial independente →
E2E → PR. O ciclo para no merge.
