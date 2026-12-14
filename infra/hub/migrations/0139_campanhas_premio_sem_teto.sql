-- 0139 — Prêmio em dinheiro de campanha SEM o teto de R$ 5.000,00.
--
-- Por quê: o teto do prêmio em dinheiro era o TETO_CENTAVOS do Lançamento externo (guard-rail de
-- digitação, dec-026), e a operação precisa lançar prêmios de R$ 22.500,00 / 8.000,00 / 6.000,00.
-- O prêmio é PAGO pelo Lançamento externo (tipo PREMIO_CAMPANHA), então tirar o teto só da campanha
-- deixaria a planilha de pagamento recusada linha a linha (VALOR_ACIMA_DO_TETO). As duas pontas mudam
-- juntas: PREMIO_CAMPANHA na planilha passa a R$ 100.000,00 por linha (teto alto, decisão do operador
-- 2026-12-14: a linha é digitada e nada a confere contra um vencedor); ADIANTAMENTO e AJUSTE_CREDITO
-- MANTÊM os R$ 5.000,00.
--
-- Teto que sobra: o físico da coluna "CampanhaPremio".valor_centavos (int4 = R$ 21.474.836,47). Não é
-- regra de negócio: é o maior valor que a coluna guarda; acima disso o cast já falha (-> VALIDACAO).
--
-- Aditiva e idempotente (DROP CONSTRAINT IF EXISTS + ADD; CREATE OR REPLACE preserva GRANTs).
-- Funções recriadas a partir da definição VIVA: hub_campanha_salvar <- 0133; hub_lancamento_externo_aplicar
-- <- 0117 (nenhuma migration posterior a redefine). Única diferença em cada uma: a linha do teto.
--
-- ROLLBACK: recriar o CHECK com `valor_centavos BETWEEN 1 AND 500000` (falha se já houver prêmio acima —
--           nesse caso decidir com o operador) e reaplicar os corpos da 0133 (hub_campanha_salvar) e da
--           0117 (hub_lancamento_externo_aplicar).

-- ═══════════════════════════════════════════════════════════════════════
-- 1. CHECK do prêmio
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE "CampanhaPremio" DROP CONSTRAINT IF EXISTS campanhapremio_valor_chk;
ALTER TABLE "CampanhaPremio" ADD CONSTRAINT campanhapremio_valor_chk CHECK (
    (tipo = 'dinheiro' AND valor_centavos >= 1)
    OR (tipo = 'objeto' AND (valor_centavos IS NULL OR valor_centavos >= 0))
);

-- ═══════════════════════════════════════════════════════════════════════
-- 2. hub_lancamento_externo_aplicar (0117): PREMIO_CAMPANHA com teto alto (R$ 100.000)
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_lancamento_externo_aplicar(p_tipo text, p_linhas jsonb)
RETURNS TABLE (idx int, situacao text, liquido numeric)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_sub      int := NULLIF(hub_jwt_claims() ->> 'sub', '')::int;
    v_escopo   int[] := hub_jwt_escopo_ids();
    v_config   "AdiantamentoConfiguracao";
    v_sinal    smallint;
    v_linha    jsonb;
    v_idx      int;
    v_cnpj     text;
    v_data     date;
    v_valor    numeric(12,2);
    v_bruto    numeric;
    v_ord      bigint;
    v_obs      text;
    v_entregador_id int;
    v_semana   date;
    v_existente numeric(12,2);
    v_liquido  numeric;
BEGIN
    IF NOT hub_adiantamento_tem_permissao('adiantamentos.pagamento_confirmar') THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA';
    END IF;

    -- FR-010/FR-011: o tipo vem da tela e vale para o arquivo todo. Tipo fora
    -- do domínio é erro de ARQUIVO (não de linha): aborta sem gravar nada.
    SELECT t.sinal INTO v_sinal FROM "LancamentoExternoTipo" t WHERE t.codigo = p_tipo;
    IF v_sinal IS NULL THEN RAISE EXCEPTION 'TIPO_INVALIDO'; END IF;

    -- ⚠️ GATE DE ESCOPO — achado do gate owasp-security (BOLA / API1 / ASI03).
    -- A apuração é SEMPRE da empresa 6 (`0098:142/145/179/190/306` fixam 6 na
    -- função), então tudo aqui grava 6. Sem esta checagem, um usuário de OUTRA
    -- empresa (escopo [9002], por exemplo) resolveria um `entregador_id` do
    -- PRÓPRIO escopo e a linha seria gravada como lançamento da empresa 6 —
    -- escrita cross-tenant, injetando dedução na apuração de outro tenant e
    -- apontando para um entregador que não é dela.
    -- Fail-closed: quem não alcança a 6 não escreve nada.
    IF NOT (6 = ANY (v_escopo)) THEN RAISE EXCEPTION 'FORA_DE_ESCOPO'; END IF;

    SELECT * INTO v_config FROM hub_adiantamento_config_vigente(6);
    IF v_config.id IS NULL OR v_config.apuracao_dia_inicio IS NULL THEN
        RAISE EXCEPTION 'APURACAO_NAO_CONFIGURADA';
    END IF;

    -- FR-041: MESMA trava do fechamento (0098:135). Sem ela, o fechamento
    -- poderia congelar o retrato entre a checagem "semana aberta" e o INSERT,
    -- gravando um lançamento que nunca teria efeito. O lock é de transação:
    -- some no COMMIT/ROLLBACK.
    PERFORM pg_advisory_xact_lock(6, hashtext('hub_adiantamento_repasse_fechar'));

    FOR v_linha, v_ord IN SELECT e.value, e.ordinality FROM jsonb_array_elements(p_linhas) WITH ORDINALITY e
    LOOP
        -- P8: o cast de `data`/`valor` ANTES da recusa abortava o LOTE inteiro com uma exceção
        -- de sintaxe ('2026-13-45', 'abc', 1e20 => numeric overflow). A RPC é chamável direto
        -- pelo PostgREST, então o promessa "recusa só a linha" tem de valer aqui também.
        v_idx  := CASE WHEN v_linha ->> 'i' ~ '^[0-9]{1,9}$' THEN (v_linha ->> 'i')::int ELSE (v_ord - 1)::int END;
        v_cnpj := v_linha ->> 'cnpj';
        v_obs  := NULLIF(v_linha ->> 'obs', '');
        v_data := NULL; v_bruto := NULL;
        BEGIN
            v_data := (v_linha ->> 'data')::date;
        EXCEPTION WHEN OTHERS THEN v_data := NULL;
        END;
        BEGIN
            v_bruto := (v_linha ->> 'valor')::numeric;
        EXCEPTION WHEN OTHERS THEN v_bruto := NULL;
        END;
        IF v_data IS NULL THEN
            RETURN QUERY SELECT v_idx, 'DATA_INVALIDA'::text, NULL::numeric;
            CONTINUE;
        END IF;
        IF v_bruto IS NULL THEN
            RETURN QUERY SELECT v_idx, 'VALOR_INVALIDO'::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- FR-048 / dec-026 (defesa em profundidade): a RPC é chamável direto pelo PostgREST por
        -- quem tem `pagamento_confirmar`, sem passar pelo leitor JS. As faixas valem aqui também,
        -- como RECUSA DE LINHA (mesmos tokens do JS) — nunca `CHECK`/exceção, que abortaria o lote.
        IF v_data < DATE '2024-01-01'
           OR v_data > (now() AT TIME ZONE v_config.timezone)::date + 1 THEN
            RETURN QUERY SELECT v_idx, 'DATA_FORA_DA_FAIXA'::text, NULL::numeric;
            CONTINUE;
        END IF;
        IF v_bruto <= 0 THEN
            RETURN QUERY SELECT v_idx, 'VALOR_INVALIDO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        -- 0139: PREMIO_CAMPANHA na planilha tem teto ALTO de R$ 100.000 (decisão do operador 2026-12-14); demais tipos 5.000.
        IF (p_tipo <> 'PREMIO_CAMPANHA' AND v_bruto > 5000.00) OR v_bruto > 100000.00 THEN
            RETURN QUERY SELECT v_idx, 'VALOR_ACIMA_DO_TETO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        -- o cast para numeric(12,2) arredonda calado (100.005 -> 100.01); aqui é recusa.
        IF v_bruto <> round(v_bruto, 2) THEN
            RETURN QUERY SELECT v_idx, 'VALOR_FRACAO_DE_CENTAVO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        v_valor := v_bruto::numeric(12,2);
        IF v_obs IS NOT NULL AND char_length(v_obs) > 500 THEN
            RETURN QUERY SELECT v_idx, 'OBSERVACAO_MUITO_LONGA'::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- FR-023/FR-024/FR-025: CNPJ alcança no máximo um motorista
        -- (ContaMotorista.cnpj_prestador UNIQUE em 0021:20 + vínculo único em
        -- 0021:57-58). Sem vínculo => recusa DA LINHA, nunca do arquivo.
        -- `e.id_empresa = 6`, NÃO `= ANY (v_escopo)`: a linha é gravada como
        -- lançamento da empresa 6, logo o entregador tem de ser DA 6. Resolver
        -- contra o escopo e gravar como 6 era a 2ª metade do achado de escopo
        -- misturado — um escopo [6, 9002] resolveria entregador da 9002 e o
        -- gravaria na apuração da 6. Os dois lados usam o MESMO número.
        SELECT e.id INTO v_entregador_id
        FROM "Entregador" e
        JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
        WHERE cm.cnpj_prestador = v_cnpj
          AND e.id_empresa = 6;

        IF v_entregador_id IS NULL THEN
            RETURN QUERY SELECT v_idx, 'CNPJ_SEM_MOTORISTA'::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- H5 (revisão rodada 2): a IDEMPOTÊNCIA vem ANTES da janela da semana. Na ordem inversa, o
        -- reenvio de uma linha JÁ APLICADA numa semana depois fechada voltava `SEMANA_JA_FECHADA`, byte a byte
        -- igual ao de uma linha NUNCA aplicada — o operador lia "perdi as 40", relançava na semana seguinte e
        -- o motorista era deduzido duas vezes. FR-027: mesma chave + mesmo valor é SEMPRE `JA_APLICADO`.
        -- FR-027/FR-028: mesma chave e mesmo valor => JA_APLICADO (nada muda);
        -- mesma chave e valor diferente => recusa, preservando o original.
        -- O sistema NUNCA sobrescreve um lançamento.
        SELECT l.valor INTO v_existente
        FROM "LancamentoExterno" l
        WHERE l.id_empresa = 6 AND l.cnpj_prestador = v_cnpj
          AND l.data_pagamento = v_data AND l.tipo = p_tipo;

        IF v_existente IS NOT NULL THEN
            RETURN QUERY SELECT v_idx,
                CASE WHEN v_existente = v_valor THEN 'JA_APLICADO' ELSE 'VALOR_DIVERGENTE' END::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- FR-014/FR-020: a semana é a que CONTÉM a data do pagamento. Já
        -- fechada => recusa só a linha.
        v_semana := hub_apuracao_semana_de(v_data, v_config.apuracao_dia_inicio);
        -- `OR` por contenção: se `apuracao_dia_inicio` mudou DEPOIS de uma apuração, a semana
        -- derivada hoje pode não coincidir com o `periodo_inicio` antigo — e a linha entraria
        -- numa semana já congelada, sem efeito e sem aviso. A contenção fecha esse furo.
        IF hub_lancamento_externo_semana_fechada(v_data, v_config.apuracao_dia_inicio) THEN
            RETURN QUERY SELECT v_idx, 'SEMANA_JA_FECHADA'::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- P3: semana ANTERIOR à primeira apuração passa piso e teto mas nunca pode ser fechada
        -- (`fechar` exige max+7, sem pular semana) => linha fantasma eterna numa tabela
        -- append-only. Com zero apuração, qualquer semana ainda é alcançável: não recusa.
        IF v_semana < (SELECT min(a.periodo_inicio) FROM "ApuracaoRepasse" a WHERE a.id_empresa = 6) THEN
            RETURN QUERY SELECT v_idx, 'SEMANA_ANTERIOR_A_APURACAO'::text, NULL::numeric;
            CONTINUE;
        END IF;

        -- ALTO 2 (rodada 3, decisão do operador 2026-10-23): a DEDUÇÃO que excede o líquido disponível é RECUSADA
        -- (a linha, nunca o arquivo), nomeando o líquido para o operador saber quanto cabe. Sem isto o excedente
        -- desaparece: remanescente negativo => valor_pago 0 e o negativo NÃO transporta. ORDEM DE APLICAÇÃO: o líquido
        -- é lido do banco NO MOMENTO da linha, logo já desconta as linhas ANTERIORES do mesmo arquivo (e de arquivos
        -- anteriores) que foram gravadas — duas deduções do mesmo motorista na mesma semana disputam o mesmo saldo,
        -- na ordem do arquivo. Um AJUSTE_CREDITO importado ANTES eleva o líquido; importado depois, não reabre
        -- linha já recusada. Só vale com a flag `desconto_adiantamentos` ligada (desligada, a dedução nem pesa
        -- no repasse e o aviso de FR-049 já cobre). Crédito (sinal > 0) nunca é recusado por isto.
        IF v_sinal < 0 AND v_config.desconto_adiantamentos THEN
            v_liquido := greatest(hub_lancamento_externo_liquido(v_entregador_id, v_semana, v_config), 0);
            IF v_valor > v_liquido THEN
                RETURN QUERY SELECT v_idx, 'VALOR_EXCEDE_LIQUIDO'::text, v_liquido;
                CONTINUE;
            END IF;
        END IF;

        INSERT INTO "LancamentoExterno"
            (id_empresa, entregador_id, cnpj_prestador, data_pagamento, tipo, valor, observacao, criado_por)
        VALUES (6, v_entregador_id, v_cnpj, v_data, p_tipo, v_valor, v_obs, v_sub);

        RETURN QUERY SELECT v_idx, 'APLICADA'::text, NULL::numeric;
    END LOOP;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. hub_campanha_salvar (0133): dinheiro de 1 até o int4 da coluna
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_campanha_salvar(p_id_empresa int, p_id int, p_dados jsonb)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_sub        int := NULLIF(hub_jwt_claims() ->> 'sub', '')::int;
    c            "Campanha";
    v_id         int;
    v_nome       text := btrim(p_dados ->> 'nome');
    v_desc       text := COALESCE(btrim(p_dados ->> 'descricao'), '');
    v_ini        date;
    v_fim        date;
    v_pracas     text[];
    v_turnos     text[];
    v_modais     text[];
    v_min        int;
    v_pa         int; v_pc int; v_pt int; v_pp int;
    v_ca         numeric(5,4); v_cc numeric(5,4); v_ct numeric(5,4);
    v_cp         int;
    v_avisar     boolean;
    v_visivel    boolean;
    v_desc_min   int;
    v_data_premio date;
    v_premios    jsonb := p_dados -> 'premios';
    v_tipo       text;
    v_cats       text[];
    v_base       text;
BEGIN
    PERFORM hub_campanha_autoriza(p_id_empresa, 'campanhas.gerir');

    IF p_id IS NOT NULL THEN
        c := hub_campanha_carregar(p_id, 'campanhas.gerir', true);
        IF c.id_empresa <> p_id_empresa THEN
            RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002';
        END IF;
        IF c.lancada_em IS NOT NULL THEN
            RAISE EXCEPTION 'CAMPANHA_IMUTAVEL' USING ERRCODE = '55000';
        END IF;
    END IF;

    IF v_nome IS NULL OR char_length(v_nome) NOT BETWEEN 3 AND 120 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'nome';
    END IF;
    IF char_length(v_desc) > 1000 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'descricao';
    END IF;

    BEGIN
        v_ini := (p_dados ->> 'dataInicio')::date;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataInicio';
    END;
    BEGIN
        v_fim := (p_dados ->> 'dataFim')::date;
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataFim';
    END;
    IF v_ini IS NULL THEN RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataInicio'; END IF;
    IF v_fim IS NULL OR v_fim < v_ini OR v_fim - v_ini > 91 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataFim';
    END IF;

    v_pracas := hub_campanha_lista_json(p_dados -> 'pracas', 'pracas');
    v_turnos := hub_campanha_lista_json(p_dados -> 'turnos', 'turnos');
    v_modais := hub_campanha_lista_json(p_dados -> 'modais', 'modais');

    v_min := hub_campanha_num(p_dados -> 'minTurnos', 'minTurnos', 1, 200, true, true);

    -- 0129: tipo / categorias (nomes EXATOS ou tokens de familia: sem upper/btrim) / base do minimo
    v_tipo := COALESCE(p_dados ->> 'tipo', 'nota');
    IF (p_dados -> 'tipo' IS NOT NULL AND jsonb_typeof(p_dados -> 'tipo') NOT IN ('string', 'null'))
       OR v_tipo NOT IN ('nota', 'extrato') THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'tipo';
    END IF;
    v_base := COALESCE(p_dados ->> 'minTurnosBase', 'trabalhados');
    IF (p_dados -> 'minTurnosBase' IS NOT NULL AND jsonb_typeof(p_dados -> 'minTurnosBase') NOT IN ('string', 'null'))
       OR v_base NOT IN ('trabalhados', 'validos') THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'minTurnosBase';
    END IF;
    IF p_dados -> 'categorias' IS NOT NULL AND jsonb_typeof(p_dados -> 'categorias') <> 'null' THEN
        IF jsonb_typeof(p_dados -> 'categorias') <> 'array'
           OR jsonb_array_length(p_dados -> 'categorias') > 60
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_dados -> 'categorias') e WHERE jsonb_typeof(e) <> 'string') THEN
            RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'categorias';
        END IF;
        SELECT array_agg(DISTINCT x ORDER BY x) INTO v_cats FROM jsonb_array_elements_text(p_dados -> 'categorias') x;
        IF v_cats IS NOT NULL AND NOT hub_campanha_categorias_ok(v_cats) THEN
            RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'categorias';
        END IF;
    END IF;
    -- 0133 (D3): a nota aceita categorias (NULL = todos os turnos); a validacao acima e a mesma do extrato
    IF v_tipo = 'nota' AND v_base <> 'trabalhados' THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'minTurnosBase';
    END IF;
    IF v_tipo = 'extrato' AND v_cats IS NULL THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'categorias';
    END IF;

    -- pesos: ausente = 0; fora de 0..100 ou soma ≠ 100 -> PESOS_INVALIDOS
    v_pa := COALESCE(hub_campanha_num(p_dados #> '{pesos,aceitacao}', 'pesos.aceitacao', -1000, 1000, true, false), 0);
    v_pc := COALESCE(hub_campanha_num(p_dados #> '{pesos,conclusao}', 'pesos.conclusao', -1000, 1000, true, false), 0);
    v_pt := COALESCE(hub_campanha_num(p_dados #> '{pesos,tempo}',     'pesos.tempo',     -1000, 1000, true, false), 0);
    v_pp := COALESCE(hub_campanha_num(p_dados #> '{pesos,pedidos}',   'pesos.pedidos',   -1000, 1000, true, false), 0);
    IF LEAST(v_pa, v_pc, v_pt, v_pp) < 0 OR GREATEST(v_pa, v_pc, v_pt, v_pp) > 100 OR v_pa + v_pc + v_pt + v_pp <> 100 * (v_tipo = 'nota')::int THEN
        RAISE EXCEPTION 'PESOS_INVALIDOS' USING ERRCODE = '22023';
    END IF;

    v_ca := round(hub_campanha_num(p_dados #> '{cortes,aceitacao}', 'cortes.aceitacao', 0, 1, false, false), 4);
    v_cc := round(hub_campanha_num(p_dados #> '{cortes,conclusao}', 'cortes.conclusao', 0, 1, false, false), 4);
    v_ct := round(hub_campanha_num(p_dados #> '{cortes,tempo}',     'cortes.tempo',     0, 1, false, false), 4);
    v_cp := hub_campanha_num(p_dados #> '{cortes,pedidos}', 'cortes.pedidos', 1, 100000, true, false);
    IF v_tipo = 'nota' AND ((v_ca IS NOT NULL AND v_pa = 0) OR (v_cc IS NOT NULL AND v_pc = 0)
       OR (v_ct IS NOT NULL AND v_pt = 0) OR (v_cp IS NOT NULL AND v_pp = 0)) THEN
        RAISE EXCEPTION 'CORTE_SEM_PESO' USING ERRCODE = '22023';
    END IF;
    -- extrato: o criterio do turno e o proprio corte; sem nenhum, todo turno valeria
    IF v_tipo = 'extrato' AND num_nonnulls(v_ca, v_cc, v_ct, v_cp) = 0 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'cortes';
    END IF;

    IF jsonb_typeof(p_dados -> 'avisar') = 'boolean' THEN v_avisar := (p_dados ->> 'avisar')::boolean;
    ELSIF p_dados -> 'avisar' IS NULL THEN v_avisar := true;
    ELSE RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'avisar';
    END IF;

    -- 0132: visivelApp (ausente: INSERT = false, UPDATE = mantem o valor atual; nao-boolean = VALIDACAO)
    IF jsonb_typeof(p_dados -> 'visivelApp') = 'boolean' THEN v_visivel := (p_dados ->> 'visivelApp')::boolean;
    ELSIF p_dados -> 'visivelApp' IS NULL OR jsonb_typeof(p_dados -> 'visivelApp') = 'null' THEN
        v_visivel := CASE WHEN p_id IS NULL THEN false ELSE c.visivel_app END;   -- ausente: nasce oculta; edicao mantem
    ELSE RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'visivelApp';
    END IF;

    -- 0133 (D2): descarte do turno curto zerado, em minutos (0 = desliga). Ausente: INSERT = 5, edicao = mantem.
    v_desc_min := hub_campanha_num(p_dados -> 'descarteTurnoMin', 'descarteTurnoMin', 0, 60, true, false);
    IF v_desc_min IS NULL THEN v_desc_min := CASE WHEN p_id IS NULL THEN 5 ELSE c.descarte_turno_min END; END IF;

    -- 0133 (D5): data do premio (opcional). Chave ausente: INSERT = sem data, edicao = mantem; null = sem data.
    IF p_dados ? 'dataPremio' THEN
        IF jsonb_typeof(p_dados -> 'dataPremio') = 'null' THEN
            v_data_premio := NULL;
        ELSIF jsonb_typeof(p_dados -> 'dataPremio') <> 'string' THEN
            RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataPremio';
        ELSE
            BEGIN
                v_data_premio := (p_dados ->> 'dataPremio')::date;
            EXCEPTION WHEN OTHERS THEN
                RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'dataPremio';
            END;
        END IF;
    ELSE
        v_data_premio := CASE WHEN p_id IS NULL THEN NULL ELSE c.data_premio END;
    END IF;

    -- prêmios: 1..20 faixas
    IF v_premios IS NULL OR jsonb_typeof(v_premios) <> 'array' OR jsonb_array_length(v_premios) NOT BETWEEN 1 AND 20 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'premios';
    END IF;
    BEGIN
        PERFORM 1 FROM hub_campanha_premios_in(v_premios);
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'premios';
    END;
    IF EXISTS (
        SELECT 1 FROM hub_campanha_premios_in(v_premios)
        WHERE de IS NULL OR ate IS NULL OR de < 1 OR de > ate OR ate > 500
           OR tipo IS NULL OR tipo NOT IN ('objeto', 'dinheiro')
           OR descricao IS NULL OR char_length(descricao) NOT BETWEEN 1 AND 200
           OR (tipo = 'dinheiro' AND (valor IS NULL OR valor < 1))   -- 0139: sem teto (o int4 já limita)
           OR (tipo = 'objeto' AND valor IS NOT NULL AND valor < 0)
    ) THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'premios';
    END IF;
    IF EXISTS (SELECT 1 FROM hub_campanha_premios_in(v_premios) i WHERE i.id IS NOT NULL GROUP BY i.id HAVING count(*) > 1) THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'premios';   -- B6: id de prêmio repetido
    END IF;
    IF EXISTS (
        SELECT 1 FROM hub_campanha_premios_in(v_premios) a JOIN hub_campanha_premios_in(v_premios) b
          ON a.n < b.n AND a.de <= b.ate AND b.de <= a.ate
    ) THEN
        RAISE EXCEPTION 'FAIXAS_SOBREPOSTAS' USING ERRCODE = '22023';
    END IF;

    IF p_id IS NULL THEN
        INSERT INTO "Campanha" (
            id_empresa, nome, descricao, data_inicio, data_fim, pracas, turnos, modais, min_turnos,
            peso_aceitacao, peso_conclusao, peso_tempo, peso_pedidos,
            corte_aceitacao, corte_conclusao, corte_tempo, corte_pedidos, avisar, criada_por,
            tipo, categorias, min_turnos_base, visivel_app, descarte_turno_min, data_premio)
        VALUES (
            p_id_empresa, v_nome, v_desc, v_ini, v_fim, v_pracas, v_turnos, v_modais, v_min,
            v_pa, v_pc, v_pt, v_pp, v_ca, v_cc, v_ct, v_cp, v_avisar, v_sub,
            v_tipo, v_cats, v_base, v_visivel, v_desc_min, v_data_premio)
        RETURNING id INTO v_id;
        IF v_visivel THEN PERFORM hub_campanha_auditar_visibilidade(v_id, false, true); END IF;
    ELSE
        v_id := p_id;
        UPDATE "Campanha" SET
            nome = v_nome, descricao = v_desc, data_inicio = v_ini, data_fim = v_fim,
            pracas = v_pracas, turnos = v_turnos, modais = v_modais, min_turnos = v_min,
            peso_aceitacao = v_pa, peso_conclusao = v_pc, peso_tempo = v_pt, peso_pedidos = v_pp,
            corte_aceitacao = v_ca, corte_conclusao = v_cc, corte_tempo = v_ct, corte_pedidos = v_cp,
            avisar = v_avisar, tipo = v_tipo, categorias = v_cats, min_turnos_base = v_base,
            visivel_app = v_visivel, descarte_turno_min = v_desc_min, data_premio = v_data_premio
        WHERE id = v_id;
        IF v_visivel IS DISTINCT FROM c.visivel_app THEN
            PERFORM hub_campanha_auditar_visibilidade(v_id, c.visivel_app, v_visivel);
        END IF;
    END IF;

    -- Prêmios: o que veio com `id` desta campanha é ATUALIZADO (a foto sobrevive); o resto é criado;
    -- o que ficou de fora é apagado. Rascunho apenas (o gatilho recusa qualquer escrita após lançar).
    DELETE FROM "CampanhaPremio" pr
    WHERE pr.campanha_id = v_id AND pr.id NOT IN (SELECT i.id FROM hub_campanha_premios_in(v_premios) i WHERE i.id IS NOT NULL);
    UPDATE "CampanhaPremio" pr SET posicao_de = i.de, posicao_ate = i.ate, tipo = i.tipo,
           descricao = i.descricao, valor_centavos = i.valor
    FROM hub_campanha_premios_in(v_premios) i
    WHERE pr.campanha_id = v_id AND pr.id = i.id;
    INSERT INTO "CampanhaPremio" (campanha_id, id_empresa, posicao_de, posicao_ate, tipo, descricao, valor_centavos)
    SELECT v_id, p_id_empresa, i.de, i.ate, i.tipo, i.descricao, i.valor
    FROM hub_campanha_premios_in(v_premios) i
    WHERE i.id IS NULL OR NOT EXISTS (SELECT 1 FROM "CampanhaPremio" pr WHERE pr.id = i.id AND pr.campanha_id = v_id);

    RETURN v_id;
END;
$$;
