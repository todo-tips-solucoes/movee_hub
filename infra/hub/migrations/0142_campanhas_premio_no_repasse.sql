-- 0142 — Prêmio em dinheiro da campanha entra sozinho no repasse quando a campanha fecha.
--
-- Plano: docs/plans/campanhas-motorista/PLANO-PREMIO-NO-FECHAMENTO.md (Parte B). Aditiva e idempotente.
-- Pedido do operador (2026-12-14): "para premiações apuradas diretamente na campanha e no sistema hub considerar o
-- valor cadastrado na campanha e puxar esse valor de lá, quando o fechamento ocorrer."
--
-- Hoje (0127/0133): fechar grava CampanhaVencedor; alguém baixa a planilha (carimba exportado_em/data_pagamento) e o
-- financeiro a importa no Lançamento externo (PREMIO_CAMPANHA). Sem as duas ações manuais o dinheiro nunca entra.
-- Agora: o fechamento (e a varredura de 60 s do push-worker) faz as duas numa transação, com o valor de
-- CampanhaPremio.valor_centavos, a MESMA regra de dia (dia livre) e o MESMO miolo de gravação da planilha.
--
-- Deduplicação: o miolo de hub_lancamento_externo_aplicar (entregador da 6, idempotência, semana fechada, semana
-- anterior à apuração, líquido, INSERT) vira hub_lancamento_externo_gravar, usado pela planilha E pelo lançamento
-- automático; a busca do dia livre sai de hub_campanha_marcar_exportado para hub_campanha_dia_livre, usada pelos dois.
--
-- Não paga em dobro:
--   * só lança vencedor com exportado_em NULL (quem foi para a planilha nunca é lançado aqui);
--   * vencedor de dinheiro ainda não exportado NA DATA DESTA MIGRATION fica pendencia='PLANILHA' (decisão do operador:
--     não dá para saber se já foi pago por fora) — só na 1ª aplicação;
--   * só conta como lançado o INSERT novo ('APLICADA'): um lançamento já existente na mesma chave vira pendência,
--     nunca "pago"; o dia livre já desvia de lançamento existente;
--   * reimportar a planilha de uma campanha lançada devolve JA_APLICADO (mesma chave e valor).
--
-- Funções recriadas do corpo VIVO: hub_lancamento_externo_aplicar <- 0139; hub_campanha_marcar_exportado <- 0133;
--   hub_campanha_fechar_interno <- 0132; hub_campanha_vencedor_trg <- 0133; hub_campanha_vencedores <- 0133.
-- ROLLBACK: reaplicar esses corpos (backup pg_get_functiondef no deploy), DROP das funções novas
--   (hub_lancamento_externo_gravar, hub_lancamento_externo_teto, hub_campanha_dia_livre, hub_campanha_lancar_premios_interno,
--   hub_campanhas_lancar_premios) e DROP TRIGGER trg_lancamentoexterno_vencedor ON "LancamentoExterno". As colunas novas podem ficar (nulas não mudam nada).

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Colunas do vencedor + gatilho (as duas novas são livres) + marcação das pendentes de antes
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_vencedor_trg()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_livres text[] := ARRAY['entregue_em', 'entregue_por', 'observacao', 'exportado_em',
                             'data_pagamento', 'lancamento_externo_id', 'pendencia'];
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'CAMPANHA_IMUTAVEL' USING ERRCODE = '55000';
    END IF;
    IF (to_jsonb(NEW) - v_livres) IS DISTINCT FROM (to_jsonb(OLD) - v_livres) THEN
        RAISE EXCEPTION 'CAMPANHA_IMUTAVEL' USING ERRCODE = '55000';
    END IF;
    RETURN NEW;
END;
$$;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                   WHERE table_name = 'CampanhaVencedor' AND column_name = 'pendencia') THEN
        ALTER TABLE "CampanhaVencedor"
            ADD COLUMN lancamento_externo_id bigint NULL REFERENCES "LancamentoExterno"(id),
            ADD COLUMN pendencia text NULL CONSTRAINT campanhavencedor_pendencia_chk CHECK (char_length(pendencia) <= 40);
        -- só na 1ª aplicação: o que já estava esperando a planilha continua na planilha
        UPDATE "CampanhaVencedor" v SET pendencia = 'PLANILHA'
        FROM "CampanhaPremio" p
        WHERE p.id = v.premio_id AND p.tipo = 'dinheiro' AND v.exportado_em IS NULL;
    END IF;
END
$$;

-- a varredura de 60 s só lê quem ainda não foi exportado/lançado
CREATE INDEX IF NOT EXISTS idx_campanhavencedor_nao_exportado
    ON "CampanhaVencedor" (campanha_id) WHERE exportado_em IS NULL;

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Miolo único de gravação do Lançamento externo (planilha E automático)
-- ═══════════════════════════════════════════════════════════════════════
-- Pré-condição (de quem chama): já validou tipo/data/valor/observação e segura o
-- pg_advisory_xact_lock(6, hashtext('hub_adiantamento_repasse_fechar')).
CREATE OR REPLACE FUNCTION hub_lancamento_externo_gravar(
    p_tipo text, p_sinal smallint, p_cnpj text, p_data date, p_valor numeric(12,2), p_obs text,
    p_criado_por int, p_config "AdiantamentoConfiguracao")
RETURNS TABLE (situacao text, liquido numeric, lancamento_id bigint)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_entregador_id int;
    v_existente     numeric(12,2);
    v_semana        date;
    v_liquido       numeric;
    v_id            bigint;
BEGIN
    -- FR-023/FR-024/FR-025: CNPJ alcança no máximo um motorista. `e.id_empresa = 6`, NÃO o escopo: a linha é gravada
    -- como lançamento da empresa 6, logo o entregador tem de ser DA 6 (achado de escopo misturado da 0117).
    SELECT e.id INTO v_entregador_id
    FROM "Entregador" e
    JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
    WHERE cm.cnpj_prestador = p_cnpj
      AND e.id_empresa = 6;
    IF v_entregador_id IS NULL THEN
        RETURN QUERY SELECT 'CNPJ_SEM_MOTORISTA'::text, NULL::numeric, NULL::bigint; RETURN;
    END IF;

    -- H5: a IDEMPOTÊNCIA vem ANTES da janela da semana (reenvio de linha já aplicada nunca vira SEMANA_JA_FECHADA).
    -- FR-027/FR-028: mesma chave e valor => JA_APLICADO; valor diferente => recusa. Nunca sobrescreve.
    SELECT l.valor INTO v_existente
    FROM "LancamentoExterno" l
    WHERE l.id_empresa = 6 AND l.cnpj_prestador = p_cnpj
      AND l.data_pagamento = p_data AND l.tipo = p_tipo;
    IF v_existente IS NOT NULL THEN
        RETURN QUERY SELECT CASE WHEN v_existente = p_valor THEN 'JA_APLICADO' ELSE 'VALOR_DIVERGENTE' END::text,
                            NULL::numeric, NULL::bigint;
        RETURN;
    END IF;

    -- FR-014/FR-020: a semana é a que CONTÉM a data; fechada (por contenção) => recusa.
    v_semana := hub_apuracao_semana_de(p_data, p_config.apuracao_dia_inicio);
    IF hub_lancamento_externo_semana_fechada(p_data, p_config.apuracao_dia_inicio) THEN
        RETURN QUERY SELECT 'SEMANA_JA_FECHADA'::text, NULL::numeric, NULL::bigint; RETURN;
    END IF;

    -- P3: semana ANTERIOR à primeira apuração nunca pode ser fechada => linha fantasma. Sem apuração, não recusa.
    IF v_semana < (SELECT min(a.periodo_inicio) FROM "ApuracaoRepasse" a WHERE a.id_empresa = 6) THEN
        RETURN QUERY SELECT 'SEMANA_ANTERIOR_A_APURACAO'::text, NULL::numeric, NULL::bigint; RETURN;
    END IF;

    -- ALTO 2: DEDUÇÃO acima do líquido disponível é recusada (crédito nunca é).
    IF p_sinal < 0 AND p_config.desconto_adiantamentos THEN
        v_liquido := greatest(hub_lancamento_externo_liquido(v_entregador_id, v_semana, p_config), 0);
        IF p_valor > v_liquido THEN
            RETURN QUERY SELECT 'VALOR_EXCEDE_LIQUIDO'::text, v_liquido, NULL::bigint; RETURN;
        END IF;
    END IF;

    INSERT INTO "LancamentoExterno"
        (id_empresa, entregador_id, cnpj_prestador, data_pagamento, tipo, valor, observacao, criado_por)
    VALUES (6, v_entregador_id, p_cnpj, p_data, p_tipo, p_valor, p_obs, p_criado_por)
    RETURNING id INTO v_id;

    RETURN QUERY SELECT 'APLICADA'::text, NULL::numeric, v_id;
END;
$$;

-- Teto por linha, ÚNICO lugar (planilha E automático): PREMIO_CAMPANHA R$ 100.000 (0139 + decisão do operador de
-- 2026-12-15 para o automático); demais tipos R$ 5.000.
CREATE OR REPLACE FUNCTION hub_lancamento_externo_teto(p_tipo text)
RETURNS numeric
LANGUAGE sql IMMUTABLE
AS $$ SELECT CASE WHEN p_tipo = 'PREMIO_CAMPANHA' THEN 100000.00 ELSE 5000.00 END $$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. hub_lancamento_externo_aplicar (corpo da 0139): validação de linha igual; o resto é o miolo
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
    g          RECORD;
BEGIN
    IF NOT hub_adiantamento_tem_permissao('adiantamentos.pagamento_confirmar') THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA';
    END IF;

    -- FR-010/FR-011: tipo fora do domínio é erro de ARQUIVO: aborta sem gravar nada.
    SELECT t.sinal INTO v_sinal FROM "LancamentoExternoTipo" t WHERE t.codigo = p_tipo;
    IF v_sinal IS NULL THEN RAISE EXCEPTION 'TIPO_INVALIDO'; END IF;

    -- ⚠️ GATE DE ESCOPO (owasp, BOLA/API1/ASI03): tudo aqui grava 6; quem não alcança a 6 não escreve nada.
    IF NOT (6 = ANY (v_escopo)) THEN RAISE EXCEPTION 'FORA_DE_ESCOPO'; END IF;

    SELECT * INTO v_config FROM hub_adiantamento_config_vigente(6);
    IF v_config.id IS NULL OR v_config.apuracao_dia_inicio IS NULL THEN
        RAISE EXCEPTION 'APURACAO_NAO_CONFIGURADA';
    END IF;

    -- FR-041: MESMA trava do fechamento do repasse (de transação).
    PERFORM pg_advisory_xact_lock(6, hashtext('hub_adiantamento_repasse_fechar'));

    FOR v_linha, v_ord IN SELECT e.value, e.ordinality FROM jsonb_array_elements(p_linhas) WITH ORDINALITY e
    LOOP
        -- P8: cast tolerante — uma linha ruim recusa só a linha, nunca o lote.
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

        -- FR-048 / dec-026: as faixas valem aqui também, como RECUSA DE LINHA (mesmos tokens do JS).
        IF v_data < DATE '2024-01-01'
           OR v_data > (now() AT TIME ZONE v_config.timezone)::date + 1 THEN
            RETURN QUERY SELECT v_idx, 'DATA_FORA_DA_FAIXA'::text, NULL::numeric;
            CONTINUE;
        END IF;
        IF v_bruto <= 0 THEN
            RETURN QUERY SELECT v_idx, 'VALOR_INVALIDO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        -- 0139: PREMIO_CAMPANHA tem teto ALTO de R$ 100.000; demais tipos 5.000 (0142: função única).
        IF v_bruto > hub_lancamento_externo_teto(p_tipo) THEN
            RETURN QUERY SELECT v_idx, 'VALOR_ACIMA_DO_TETO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        IF v_bruto <> round(v_bruto, 2) THEN
            RETURN QUERY SELECT v_idx, 'VALOR_FRACAO_DE_CENTAVO'::text, NULL::numeric;
            CONTINUE;
        END IF;
        v_valor := v_bruto::numeric(12,2);
        IF v_obs IS NOT NULL AND char_length(v_obs) > 500 THEN
            RETURN QUERY SELECT v_idx, 'OBSERVACAO_MUITO_LONGA'::text, NULL::numeric;
            CONTINUE;
        END IF;

        SELECT * INTO g FROM hub_lancamento_externo_gravar(p_tipo, v_sinal, v_cnpj, v_data, v_valor, v_obs, v_sub, v_config);
        RETURN QUERY SELECT v_idx, g.situacao, g.liquido;
    END LOOP;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Dia livre único (planilha E automático): data ou o próximo dia sem prêmio do mesmo CNPJ (até +31)
-- ═══════════════════════════════════════════════════════════════════════
-- "Ocupado" = vencedor de dinheiro já exportado/lançado naquele dia (chave da 0133) OU Lançamento externo
-- PREMIO_CAMPANHA já gravado naquele dia (ex.: prêmio avulso da planilha), que colidiria na chave do lançamento.
CREATE OR REPLACE FUNCTION hub_campanha_dia_livre(p_cnpj text, p_data date)
RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT d::date
    FROM generate_series(p_data, p_data + 31, interval '1 day') d
    WHERE NOT EXISTS (
            SELECT 1 FROM "CampanhaVencedor" x
            JOIN "CampanhaPremio" xp ON xp.id = x.premio_id AND xp.tipo = 'dinheiro'
            JOIN "Entregador" xe ON xe.id = x.entregador_id
            JOIN "ContaMotorista" xc ON xc.id = xe.motorista_id
            WHERE xc.cnpj_prestador = p_cnpj   -- toda empresa: a chave do lançamento é (6, cnpj, dia, tipo)
              AND x.exportado_em IS NOT NULL
              AND COALESCE(x.data_pagamento, (x.exportado_em AT TIME ZONE 'America/Sao_Paulo')::date) = d::date)
      AND NOT EXISTS (
            SELECT 1 FROM "LancamentoExterno" l
            WHERE l.id_empresa = 6 AND l.cnpj_prestador = p_cnpj
              AND l.data_pagamento = d::date AND l.tipo = 'PREMIO_CAMPANHA')
    ORDER BY d
    LIMIT 1
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 5. hub_campanha_marcar_exportado (corpo da 0133): o laço do dia livre vira a função única
-- ═══════════════════════════════════════════════════════════════════════
-- 0142: a PLANILHA só trata o que o lançamento automático não trata — pendência NULL (campanha de antes / sem
-- registro), 'PLANILHA' (pendente antes da 0142) ou 'FORA_DO_GRUPO_MOVEE'. O resto (AGUARDANDO_DATA, CNPJ sem
-- motorista, semana fechada, ERRO...) o automático retenta: carimbar aqui o tiraria da automação para sempre.
-- Já lançado no repasse (lancamento_externo_id) não volta na planilha. Mesma regra no hub: precisaPlanilha().
CREATE OR REPLACE FUNCTION hub_campanha_marcar_exportado(p_id int)
RETURNS TABLE (cnpj text, nome text, valor_centavos int, posicao int, data_pagamento date, adiado boolean)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c          "Campanha";
    r          RECORD;
    v_hoje     date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
    v_data     date;
    v_em       timestamptz;
    v_dpg      date;
    v_dia      date;
BEGIN
    c := hub_campanha_carregar(p_id, 'campanhas.entregar', true);
    IF c.cancelada_em IS NOT NULL THEN
        RAISE EXCEPTION 'CAMPANHA_SITUACAO_INVALIDA' USING ERRCODE = '55000';
    END IF;
    PERFORM pg_advisory_xact_lock(c.id_empresa, hashtext('hub_campanha_exportar'));
    -- data efetiva de quem for carimbado agora: data do premio no futuro = espera; no passado (ou sem data) = hoje
    v_data := GREATEST(COALESCE(c.data_premio, v_hoje), v_hoje);

    FOR r IN
        SELECT v.posicao AS pos, cm.cnpj_prestador AS cnpj, e.nome AS nome, p.valor_centavos AS valor,
               v.exportado_em AS em, v.data_pagamento AS dpg
        FROM "CampanhaVencedor" v
        JOIN "CampanhaPremio" p ON p.id = v.premio_id AND p.tipo = 'dinheiro'
        JOIN "Entregador" e ON e.id = v.entregador_id
        JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
        WHERE v.campanha_id = c.id AND v.lancamento_externo_id IS NULL
          AND (v.exportado_em IS NOT NULL OR v.pendencia IS NULL OR v.pendencia IN ('PLANILHA', 'FORA_DO_GRUPO_MOVEE'))
        ORDER BY v.posicao
    LOOP
        v_em := r.em;
        v_dpg := r.dpg;
        IF v_em IS NULL THEN
            -- colisao de CNPJ na data efetiva: PROXIMO DIA LIVRE (ate +31); esgotado => adiado
            v_dia := hub_campanha_dia_livre(r.cnpj, v_data);
            IF v_dia IS NULL THEN
                RETURN QUERY SELECT r.cnpj, r.nome, r.valor, r.pos, NULL::date, true;
                CONTINUE;
            END IF;
            UPDATE "CampanhaVencedor" SET exportado_em = now(), data_pagamento = v_dia
            WHERE campanha_id = c.id AND posicao = r.pos
            RETURNING exportado_em, data_pagamento INTO v_em, v_dpg;
        END IF;
        v_dpg := COALESCE(v_dpg, (v_em AT TIME ZONE 'America/Sao_Paulo')::date);
        RETURN QUERY SELECT r.cnpj, r.nome, r.valor, r.pos, v_dpg, false;
    END LOOP;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 6. Lançar os prêmios em dinheiro pendentes de UMA campanha (fechamento e varredura)
-- ═══════════════════════════════════════════════════════════════════════
-- Pendência (coluna `pendencia`, só texto de situação; nunca some, retenta na varredura):
--   AGUARDANDO_DATA      data do prêmio (ou dia livre) ainda depois de amanhã
--   CNPJ_SEM_MOTORISTA   vencedor sem conta/CNPJ, ou CNPJ sem entregador na empresa 6
--   FORA_DO_GRUPO_MOVEE  campanha de empresa fora do grupo Movee (o repasse é o da 6)
--   SEM_DIA_LIVRE / SEM_USUARIO / APURACAO_NAO_CONFIGURADA / ERRO / tokens do miolo (SEMANA_JA_FECHADA, ...)
--   EXCLUIDO             o financeiro excluiu o lançamento automático (gatilho 9b); não relança sozinho
--   VALOR_ACIMA_DO_TETO  prêmio acima de R$ 100.000 (mesmo teto da planilha): não entra sozinho, fica para conferir
-- Retorna quantos foram lançados agora.
CREATE OR REPLACE FUNCTION hub_campanha_lancar_premios_interno(p_id int)
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c        "Campanha";
    r        RECORD;
    g        RECORD;
    v_config "AdiantamentoConfiguracao";
    v_hoje   date := hub_hoje_sp();
    v_data   date;
    v_dia    date;
    v_pend   text;
    v_n      int := 0;
BEGIN
    SELECT * INTO c FROM "Campanha" WHERE id = p_id;
    IF NOT FOUND OR c.fechada_em IS NULL OR c.cancelada_em IS NOT NULL THEN RETURN 0; END IF;

    -- ORDEM DAS TRAVAS: repasse(6) ANTES da exportação da campanha. A varredura passa por campanhas de várias
    -- empresas na MESMA transação; com a ordem inversa, varredura (exportar E1, repasse 6, quer exportar E2) e
    -- fechamento da E2 (exportar E2, quer repasse 6) fariam deadlock. Planilha e aplicar pegam uma trava só cada.
    PERFORM pg_advisory_xact_lock(6, hashtext('hub_adiantamento_repasse_fechar'));
    PERFORM pg_advisory_xact_lock(c.id_empresa, hashtext('hub_campanha_exportar'));
    SELECT * INTO v_config FROM hub_adiantamento_config_vigente(6);
    v_data := GREATEST(COALESCE(c.data_premio, v_hoje), v_hoje);

    FOR r IN
        SELECT v.posicao AS pos, cm.cnpj_prestador AS cnpj, p.valor_centavos AS valor, v.pendencia AS pend
        FROM "CampanhaVencedor" v
        JOIN "CampanhaPremio" p ON p.id = v.premio_id AND p.tipo = 'dinheiro'
        JOIN "Entregador" e ON e.id = v.entregador_id
        LEFT JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
        WHERE v.campanha_id = c.id AND v.exportado_em IS NULL
          AND v.pendencia IS DISTINCT FROM 'PLANILHA'
        ORDER BY v.posicao
    LOOP
        v_pend := NULL;
        BEGIN
            IF c.id_empresa NOT IN (SELECT hub_empresas_grupo_movee()) THEN
                v_pend := 'FORA_DO_GRUPO_MOVEE';
            ELSIF r.cnpj IS NULL THEN
                v_pend := 'CNPJ_SEM_MOTORISTA';
            ELSIF c.lancada_por IS NULL THEN
                v_pend := 'SEM_USUARIO';
            ELSIF v_config.id IS NULL OR v_config.apuracao_dia_inicio IS NULL THEN
                v_pend := 'APURACAO_NAO_CONFIGURADA';
            ELSIF r.valor / 100.0 > hub_lancamento_externo_teto('PREMIO_CAMPANHA') THEN
                -- decisão do operador (2026-12-15): acima do teto não entra sozinho; fica visível para conferir
                v_pend := 'VALOR_ACIMA_DO_TETO';
            ELSE
                v_dia := hub_campanha_dia_livre(r.cnpj, v_data);
                IF v_dia IS NULL THEN
                    v_pend := 'SEM_DIA_LIVRE';
                ELSIF v_dia > v_hoje + 1 THEN
                    -- mesma faixa da planilha (DATA_FORA_DA_FAIXA): espera a data; a varredura lança
                    v_pend := 'AGUARDANDO_DATA';
                ELSE
                    SELECT * INTO g FROM hub_lancamento_externo_gravar(
                        'PREMIO_CAMPANHA', 1::smallint, r.cnpj, v_dia, (r.valor / 100.0)::numeric(12,2),
                        left('Campanha ' || c.nome || ' — ' || r.pos || 'º lugar', 500), c.lancada_por, v_config);
                    IF g.situacao = 'APLICADA' THEN
                        UPDATE "CampanhaVencedor"
                        SET exportado_em = now(), data_pagamento = v_dia,
                            lancamento_externo_id = g.lancamento_id, pendencia = NULL
                        WHERE campanha_id = c.id AND posicao = r.pos;
                        v_n := v_n + 1;
                        CONTINUE;
                    END IF;
                    v_pend := g.situacao;   -- só o INSERT novo conta como pago; o resto é pendência visível
                END IF;
            END IF;
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'hub_campanha_lancar_premios_interno(%, %): %', c.id, r.pos, SQLERRM;
            v_pend := 'ERRO';
        END;
        IF v_pend IS DISTINCT FROM r.pend THEN   -- não reescreve a mesma pendência a cada 60 s
            UPDATE "CampanhaVencedor" SET pendencia = v_pend WHERE campanha_id = c.id AND posicao = r.pos;
        END IF;
    END LOOP;
    RETURN v_n;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 7. Varredura (push-worker, 60 s): campanhas fechadas com prêmio de dinheiro ainda não lançado
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanhas_lancar_premios()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id int;
    v_n  int := 0;
BEGIN
    IF NOT hub_jwt_push_worker() THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    FOR v_id IN
        SELECT DISTINCT v.campanha_id
        FROM "CampanhaVencedor" v
        JOIN "CampanhaPremio" p ON p.id = v.premio_id AND p.tipo = 'dinheiro'
        WHERE v.exportado_em IS NULL AND v.pendencia IS DISTINCT FROM 'PLANILHA'
          AND v.pendencia IS DISTINCT FROM 'FORA_DO_GRUPO_MOVEE'   -- nao se resolve sozinho: segue a planilha
        ORDER BY v.campanha_id
    LOOP
        v_n := v_n + hub_campanha_lancar_premios_interno(v_id);
    END LOOP;
    RETURN v_n;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 8. hub_campanha_fechar_interno (corpo da 0132) + lançamento no fim
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_fechar_interno(p_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c       "Campanha";
    v_cnpjs text[];
BEGIN
    SELECT * INTO c FROM "Campanha" WHERE id = p_id FOR UPDATE;
    IF NOT FOUND OR c.fechada_em IS NOT NULL OR c.cancelada_em IS NOT NULL OR c.lancada_em IS NULL THEN RETURN; END IF;

    PERFORM hub_campanha_recalcular_interno(p_id);

    INSERT INTO "CampanhaVencedor" (campanha_id, posicao, id_empresa, entregador_id, premio_id)
    SELECT r.campanha_id, r.posicao, r.id_empresa, r.entregador_id, p.id
    FROM "CampanhaRanking" r
    JOIN "CampanhaPremio" p ON p.campanha_id = r.campanha_id AND r.posicao BETWEEN p.posicao_de AND p.posicao_ate
    WHERE r.campanha_id = p_id AND r.situacao = 'classificado'
    ON CONFLICT (campanha_id, posicao) DO NOTHING;

    UPDATE "Campanha" SET fechada_em = now() WHERE id = p_id;

    -- 0142: prêmio em dinheiro direto no repasse. O fechamento NUNCA falha por causa do lançamento: o que não entrar
    -- fica como pendência e a varredura de 60 s retenta.
    BEGIN
        PERFORM hub_campanha_lancar_premios_interno(p_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'hub_campanha_fechar_interno(%): lançamento dos prêmios adiado para a varredura: %', p_id, SQLERRM;
    END;

    IF c.avisar AND c.aviso_fim_em IS NULL THEN
        SELECT COALESCE(array_agg(DISTINCT cm.cnpj_prestador), '{}') INTO v_cnpjs
        FROM "CampanhaRanking" r
        JOIN "Entregador" e ON e.id = r.entregador_id
        JOIN "ContaMotorista" cm ON cm.id = e.motorista_id AND cm.ativo
        WHERE r.campanha_id = p_id;
        -- 0132: oculta no fechamento = sem push; aviso_fim_em e marcado abaixo do mesmo jeito (nao sai depois)
        IF c.visivel_app AND cardinality(v_cnpjs) > 0 THEN
            PERFORM hub_notificacao_enfileirar(
                c.id_empresa, 'empresa', ARRAY[c.id_empresa], v_cnpjs, 'sistema',
                'Resultado da campanha',
                left('A campanha ' || c.nome, 120) || ' terminou. Veja sua posição.',
                '/campanhas/' || c.id::text);
        END IF;
        UPDATE "Campanha" SET aviso_fim_em = now() WHERE id = p_id;
    END IF;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 9. hub_campanha_vencedores (corpo da 0133) + lancamento_externo_id e pendencia
-- ═══════════════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS hub_campanha_vencedores(int);
CREATE FUNCTION hub_campanha_vencedores(p_id int)
RETURNS TABLE (
    posicao int, entregador_id int, nome text, cnpj text, nota numeric, premio_id int, premio_tipo text,
    premio_descricao text, valor_centavos int, entregue_em timestamptz, entregue_por_nome text,
    observacao text, exportado_em timestamptz, data_pagamento date, lancamento_externo_id bigint, pendencia text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c "Campanha";
BEGIN
    c := hub_campanha_carregar(p_id, 'campanhas.consultar', false);
    RETURN QUERY
    SELECT v.posicao, v.entregador_id, e.nome, cm.cnpj_prestador, r.nota, p.id, p.tipo, p.descricao,
           p.valor_centavos, v.entregue_em, u.nome, v.observacao, v.exportado_em,
           -- 0133: data gravada na 1a exportacao; linha exportada antes da 0133 cai no dia SP do carimbo
           COALESCE(v.data_pagamento, (v.exportado_em AT TIME ZONE 'America/Sao_Paulo')::date),
           v.lancamento_externo_id, v.pendencia
    FROM "CampanhaVencedor" v
    JOIN "CampanhaPremio" p ON p.id = v.premio_id
    JOIN "Entregador" e ON e.id = v.entregador_id
    LEFT JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
    LEFT JOIN "CampanhaRanking" r ON r.campanha_id = v.campanha_id AND r.entregador_id = v.entregador_id
    LEFT JOIN "Usuario" u ON u.id = v.entregue_por
    WHERE v.campanha_id = c.id
    ORDER BY v.posicao;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 9b. Excluir no Lançamento externo um prêmio lançado sozinho (hub_lancamento_externo_excluir, auditado)
-- ═══════════════════════════════════════════════════════════════════════
-- Sem isto o FK recusaria a exclusão (erro genérico). Com ela, o vencedor perde o vínculo e fica EXCLUIDO:
-- exportado_em segue preenchido, então o automático NÃO relança (não desfaz a decisão do financeiro); a tela
-- mostra a situação e o botão da planilha volta para quem quiser relançar à mão.
CREATE OR REPLACE FUNCTION hub_campanha_vencedor_lancamento_excluido_trg()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE "CampanhaVencedor" SET lancamento_externo_id = NULL, pendencia = 'EXCLUIDO'
    WHERE lancamento_externo_id = OLD.id;
    RETURN OLD;
END;
$$;
DROP TRIGGER IF EXISTS trg_lancamentoexterno_vencedor ON "LancamentoExterno";
CREATE TRIGGER trg_lancamentoexterno_vencedor
    BEFORE DELETE ON "LancamentoExterno"
    FOR EACH ROW EXECUTE FUNCTION hub_campanha_vencedor_lancamento_excluido_trg();

-- ═══════════════════════════════════════════════════════════════════════
-- 10. EXECUTE: internas sem acesso; só as de borda (com guarda própria) para authenticated
-- ═══════════════════════════════════════════════════════════════════════
REVOKE ALL ON FUNCTION hub_lancamento_externo_gravar(text, smallint, text, date, numeric, text, int, "AdiantamentoConfiguracao") FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_campanha_dia_livre(text, date) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_campanha_lancar_premios_interno(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_campanhas_lancar_premios() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanhas_lancar_premios() TO authenticated;
REVOKE ALL ON FUNCTION hub_campanha_vencedores(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanha_vencedores(int) TO authenticated;
