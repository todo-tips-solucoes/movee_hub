-- 0134 — Campanhas: desconsiderar o turno de um dia (todos os participantes) com a campanha em andamento.
--
-- Plano aprovado (30/11/2026): docs/plans/campanhas-motorista/PLANO-DESCONSIDERAR-TURNO.md.
-- Aditiva e idempotente. NAO edita migration aplicada: toda funcao e redefinida por CREATE OR REPLACE (ou DROP + CREATE
-- quando a assinatura muda) a partir do corpo VIVO — a ULTIMA redefinicao da serie, nunca a primeira:
--   hub_campanha_recalcular_interno / _turnos_extrato(_q) / _recalcular_extrato   <- 0133
--   hub_campanha_detalhe                                                          <- 0127 (unica definicao)
-- O registro em "SchemaMigration" e feito pelo migrate.sh.
--
-- O QUE MUDA
--  * Tabela "CampanhaTurnoDesconsiderado" (campanha, dia, turno, motivo, quem, quando; UNIQUE por par). Escrita so pelas
--    RPCs SECURITY DEFINER; nenhum GRANT a authenticated/anon (nem leitura direta). Reativar = DELETE da linha (o
--    historico vive na Auditoria, gravada pelo backend).
--  * hub_campanha_turnos_desconsiderados(campanha) = predicado UNICO, usado pela nota (recalcular_interno) e pelo extrato
--    (turnos_extrato_q => ranking E lista de turnos do app/hub): o par (dia, turno) sai de TODOS os motoristas.
--  * hub_campanha_desconsiderar_turno / hub_campanha_reativar_turno: so campanha lancada, nao cancelada, nao fechada;
--    recalculam o ranking NA MESMA transacao, sob o lock da campanha (FOR UPDATE).
--  * hub_campanha_detalhe ganha `turnosDesconsiderados` (so o detalhe do hub; nem a lista nem o app mostram — O4).
--
-- ATENCOES
--  * hub_campanha_turnos_extrato_q GANHA um argumento (v_cid): a assinatura de 14 argumentos e DROPada.
--  * RLS: ENABLE sem FORCE, como TODAS as tabelas da serie (0006: o dono precisa contornar a RLS — as funcoes SECURITY
--    DEFINER gravam em tabelas sem policy de escrita). A barreira e a ausencia de GRANT + zero policies.
--  * Reaplicar uma migration ANTERIOR (0133) por cima desta traz de volta os corpos antigos (sem o predicado): reaplicar
--    a 0134 depois.
--
-- ROLLBACK (so apos nenhuma campanha usar o recurso): reaplicar os corpos da 0133 para recalcular_interno /
-- turnos_extrato / recalcular_extrato / turnos_extrato_q (DROP da de 15 args antes) e da 0127 para hub_campanha_detalhe;
-- depois DROP das funcoes hub_campanha_desconsiderar_turno, hub_campanha_reativar_turno, hub_campanha_turno_desc_json,
-- hub_campanha_turnos_desconsiderados e da tabela "CampanhaTurnoDesconsiderado". Os turnos voltam a contar no proximo recalculo.

SET LOCAL lock_timeout = '10s';

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Tabela (RLS sem policy e sem GRANT: so as RPCs SECURITY DEFINER enxergam)
-- ═══════════════════════════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS "CampanhaTurnoDesconsiderado" (
    id          bigserial PRIMARY KEY,
    campanha_id int  NOT NULL REFERENCES "Campanha"(id) ON DELETE CASCADE,
    id_empresa  int  NOT NULL,
    data        date NOT NULL,
    periodo     text NOT NULL,
    motivo      text NOT NULL,
    criado_por  int  NULL,
    criado_em   timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT campanhaturnodesc_periodo_chk CHECK (periodo = upper(btrim(periodo)) AND periodo <> '' AND length(periodo) <= 60),
    CONSTRAINT campanhaturnodesc_motivo_chk  CHECK (length(btrim(motivo)) BETWEEN 3 AND 200),
    CONSTRAINT campanhaturnodesc_uk UNIQUE (campanha_id, data, periodo)
);
ALTER TABLE "CampanhaTurnoDesconsiderado" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "CampanhaTurnoDesconsiderado" FROM PUBLIC;
REVOKE ALL ON "CampanhaTurnoDesconsiderado" FROM authenticated;
REVOKE ALL ON SEQUENCE "CampanhaTurnoDesconsiderado_id_seq" FROM PUBLIC;
REVOKE ALL ON SEQUENCE "CampanhaTurnoDesconsiderado_id_seq" FROM authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Predicado UNICO (nota e extrato usam so este) + JSON do turno (RPCs e detalhe)
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_turnos_desconsiderados(p_campanha_id int)
RETURNS TABLE (data date, periodo text)
LANGUAGE sql STABLE
AS $$
    SELECT d.data, d.periodo FROM "CampanhaTurnoDesconsiderado" d WHERE d.campanha_id = p_campanha_id;
$$;
REVOKE ALL ON FUNCTION hub_campanha_turnos_desconsiderados(int) FROM PUBLIC;

-- Mesmo conjunto como array de chaves 'AAAA-MM-DD|PERIODO', para o filtro por `= ANY(array)`: NOT IN (subselect) sobre
-- mv_performance_dia derrubou a estimativa de linhas a ~1 e o planner escolheu nested loop (extrato com praca: 586 s sob 900 mil
-- turnos); `= ANY(array)` mantem a estimativa. SEMPRE chamada dentro de `(SELECT ...)` (InitPlan: avaliada UMA vez); sem o SELECT uma funcao STABLE no ANY e reavaliada por linha (V1 10x mais lento).
CREATE OR REPLACE FUNCTION hub_campanha_turnos_desconsiderados_chaves(p_campanha_id int)
RETURNS text[]
LANGUAGE sql STABLE
AS $$
    SELECT COALESCE(array_agg(d.data::text || '|' || d.periodo), ARRAY[]::text[])
    FROM hub_campanha_turnos_desconsiderados(p_campanha_id) d;
$$;
REVOKE ALL ON FUNCTION hub_campanha_turnos_desconsiderados_chaves(int) FROM PUBLIC;

CREATE OR REPLACE FUNCTION hub_campanha_turno_desc_json(t "CampanhaTurnoDesconsiderado")
RETURNS jsonb
LANGUAGE sql STABLE
AS $$
    SELECT jsonb_build_object('id', t.id, 'data', t.data, 'periodo', t.periodo, 'motivo', t.motivo,
                              'criadoPor', (SELECT u.nome FROM "Usuario" u WHERE u.id = t.criado_por),
                              'criadoEm', t.criado_em);
$$;
REVOKE ALL ON FUNCTION hub_campanha_turno_desc_json("CampanhaTurnoDesconsiderado") FROM PUBLIC;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. Extrato (corpo VIVO da 0133 + predicado)
-- ═══════════════════════════════════════════════════════════════════════
DROP FUNCTION IF EXISTS hub_campanha_turnos_extrato_q(int, date, date, int, text[], text[], text[], text[], numeric, numeric, numeric, int, timestamptz, int);
CREATE OR REPLACE FUNCTION hub_campanha_turnos_extrato_q(
    v_emp int, v_ini date, v_fim date, v_ent int,
    v_turnos text[], v_pracas text[], v_modais text[], v_cats text[],
    c_ace numeric, c_con numeric, c_tem numeric, c_ped int, v_corte timestamptz, v_desc int, v_cid int
)
RETURNS TABLE (
    entregador_id int, data_periodo date, periodo text, modal text,
    ofertadas bigint, aceitas bigint, completadas bigint, online_epoch double precision, periodo_epoch double precision,
    aceitacao double precision, conclusao double precision, tempo double precision, pedidos bigint,
    valor_centavos bigint, tem_valor boolean, valido boolean, motivo text[]
)
LANGUAGE sql STABLE
AS $$
    SELECT t.entregador_id, t.data_periodo, t.periodo, t.modal,
           t.ofertadas, t.aceitas, t.completadas, t.online_epoch, t.periodo_epoch,
           t.aceitacao, t.conclusao, t.tempo, t.pedidos,
           t.valor_centavos, t.tem_valor,
           -- valido = nenhum criterio reprovou. Calculado das 4 flags (barato por turno); `motivo` (array) so e montado
           -- por quem o le — no recalculo a coluna nao e usada e o planner nem a avalia.
           NOT (t.r_ace OR t.r_con OR t.r_tem OR t.r_ped),
           array_remove(ARRAY[
               CASE WHEN t.r_ace THEN 'aceitacao' END, CASE WHEN t.r_con THEN 'conclusao' END,
               CASE WHEN t.r_tem THEN 'tempo' END,     CASE WHEN t.r_ped THEN 'pedidos' END], NULL)
    FROM (
        SELECT l.*,
               -- reprova = corte definido E (leitura ausente OU abaixo do corte)  [fail-closed]
               COALESCE(c_ace IS NOT NULL AND (l.aceitacao IS NULL OR l.aceitacao < c_ace), false) AS r_ace,
               COALESCE(c_con IS NOT NULL AND (l.conclusao IS NULL OR l.conclusao < c_con), false) AS r_con,
               COALESCE(c_tem IS NOT NULL AND (l.tempo IS NULL OR l.tempo < c_tem), false)         AS r_tem,
               COALESCE(c_ped IS NOT NULL AND (l.pedidos IS NULL OR l.pedidos < c_ped), false)     AS r_ped
        FROM (
            SELECT m.entregador_id, m.data_periodo, m.periodo, ent.modal,
                   m.corridas_ofertadas AS ofertadas, m.corridas_aceitas AS aceitas, m.corridas_completadas AS completadas,
                   m.online_epoch, m.periodo_epoch,
                   m.corridas_aceitas::float8 / NULLIF(m.corridas_ofertadas, 0)      AS aceitacao,
                   m.corridas_completadas::float8 / NULLIF(m.corridas_aceitas, 0)    AS conclusao,
                   -- LEAST ignora NULL (LEAST(NULL,1)=1): sem leitura de tempo o turno fica SEM leitura, nao 100%
                   CASE WHEN m.online_epoch IS NULL OR m.periodo_epoch IS NULL OR m.periodo_epoch = 0 THEN NULL
                        ELSE LEAST(m.online_epoch / m.periodo_epoch, 1) END           AS tempo,
                   m.pedidos_concluidos                                               AS pedidos,
                   COALESCE(fat.v, 0)                                                 AS valor_centavos,
                   fat.entregador_id IS NOT NULL                                      AS tem_valor
            FROM mv_performance_dia m
            -- modal UMA vez por entregador (OFFSET 0 impede o planner de reavaliar o jsonb por turno)
            JOIN (SELECT e.id, NULLIF(upper(btrim(e.dados_entrego_json -> 'informacoesEntrega' ->> 'modal')), '') AS modal
                  FROM "Entregador" e
                  WHERE e.id_empresa = v_emp AND (v_ent IS NULL OR e.id = v_ent)
                  OFFSET 0) ent ON ent.id = m.entregador_id
            -- valor/tem_valor vem de hub_campanha_creditos_turno (a mesma funcao que a nota com categorias usa)
            LEFT JOIN hub_campanha_creditos_turno(v_emp, v_ini, v_fim, v_ent, v_cats, v_corte) fat
                   ON fat.entregador_id = m.entregador_id AND fat.data_referencia = m.data_periodo
                  AND fat.p = upper(btrim(m.periodo))
            WHERE m.id_empresa = v_emp
              AND m.data_periodo BETWEEN v_ini AND v_fim
              AND (v_ent IS NULL OR m.entregador_id = v_ent)
              -- D2: turno curto zerado nao entra (nem indicador, nem turnos trabalhados/validos, nem valor)
              AND NOT hub_campanha_turno_descartado(m.online_epoch, m.corridas_ofertadas, m.corridas_aceitas,
                                                    m.corridas_completadas, m.pedidos_concluidos, v_desc)
              -- 0134: turno (dia, periodo) desconsiderado pelo operador sai de todos (predicado unico)
              AND NOT ((m.data_periodo::text || '|' || upper(btrim(m.periodo))) = ANY (((SELECT hub_campanha_turnos_desconsiderados_chaves(v_cid))::text[])))
              AND (v_turnos IS NULL OR upper(btrim(m.periodo)) = ANY (v_turnos))
              -- praca = o turno existe numa praca selecionada (mesmo semi-join da nota; um LEFT JOIN com DISTINCT
              -- levou o planner a nested loop: 600 s sob 900 mil turnos). Sublink nao impede o embutimento (PG 13).
              AND (v_pracas IS NULL OR (m.entregador_id, m.data_periodo, m.periodo) IN (
                      SELECT pt.entregador_id, pt.data_periodo, pt.periodo FROM "PerformanceTurno" pt
                      WHERE pt.id_empresa = v_emp AND pt.data_periodo BETWEEN v_ini AND v_fim
                        AND (v_ent IS NULL OR pt.entregador_id = v_ent)
                        AND upper(hub_subpraca_efetiva(pt.subpraca, pt.origem)) = ANY (v_pracas)))
              AND (v_modais IS NULL OR ent.modal IS NULL OR ent.modal = ANY (v_modais))
        ) l
    ) t;
$$;

-- Assinatura do plano: uma campanha + (opcional) um entregador.
CREATE OR REPLACE FUNCTION hub_campanha_turnos_extrato(p_c "Campanha", p_entregador_id int DEFAULT NULL)
RETURNS TABLE (
    entregador_id int, data_periodo date, periodo text, modal text,
    ofertadas bigint, aceitas bigint, completadas bigint, online_epoch double precision, periodo_epoch double precision,
    aceitacao double precision, conclusao double precision, tempo double precision, pedidos bigint,
    valor_centavos bigint, tem_valor boolean, valido boolean, motivo text[]
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
-- plano por chamada (valores reais): com plano generico a estimativa de linhas despenca e o planner escolhe merge join
SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
DECLARE
    v_emp    int    := p_c.id_empresa;
    v_ini    date   := p_c.data_inicio;
    v_fim    date   := LEAST(p_c.data_fim, hub_hoje_sp());
    v_turnos text[] := p_c.turnos;
    v_pracas text[] := p_c.pracas;
    v_modais text[] := p_c.modais;
    v_cats   text[] := p_c.categorias;
    c_ace    numeric := p_c.corte_aceitacao;
    c_con    numeric := p_c.corte_conclusao;
    c_tem    numeric := p_c.corte_tempo;
    c_ped    int     := p_c.corte_pedidos;
    v_desc   int     := p_c.descarte_turno_min;
BEGIN
    RETURN QUERY
    SELECT * FROM hub_campanha_turnos_extrato_q(v_emp, v_ini, v_fim, p_entregador_id, v_turnos, v_pracas, v_modais,
                                                v_cats, c_ace, c_con, c_tem, c_ped, p_c.fechada_em, v_desc, p_c.id);
END;
$$;

-- Recalculo do extrato (chamado por hub_campanha_recalcular_interno, JA sob o lock da campanha)
CREATE OR REPLACE FUNCTION hub_campanha_recalcular_extrato(p_c "Campanha")
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
SET plan_cache_mode = force_custom_plan
SET work_mem = '32MB'
AS $$
#variable_conflict use_column
DECLARE
    v_t0     timestamptz := clock_timestamp();
    v_max_mv date;
    v_max_ft date;
    v_max    date;
    v_mesmo  boolean;
    v_cont   jsonb;
    v_emp    int    := p_c.id_empresa;
    v_ini    date   := p_c.data_inicio;
    v_fim    date   := LEAST(p_c.data_fim, hub_hoje_sp());
    v_turnos text[] := p_c.turnos;
    v_pracas text[] := p_c.pracas;
    v_modais text[] := p_c.modais;
    v_cats   text[] := p_c.categorias;
    c_ace    numeric := p_c.corte_aceitacao;
    c_con    numeric := p_c.corte_conclusao;
    c_tem    numeric := p_c.corte_tempo;
    c_ped    int     := p_c.corte_pedidos;
    v_base   text    := p_c.min_turnos_base;
    v_minimo int     := p_c.min_turnos;
    v_cid    int     := p_c.id;
    v_desc   int     := p_c.descarte_turno_min;
BEGIN
    -- "dados ate" so avanca quando AS DUAS fontes chegaram la (o valor vem do faturamento, 1 dia depois da Performance)
    SELECT max(mv.data_periodo) INTO v_max_mv FROM mv_performance_dia mv
    WHERE mv.id_empresa = v_emp AND mv.data_periodo <= p_c.data_fim;
    SELECT max(f.data_referencia) INTO v_max_ft FROM "FaturamentoLancamento" f
    WHERE f.id_empresa = v_emp AND f.data_referencia <= p_c.data_fim;
    v_max := CASE WHEN v_max_mv IS NULL OR v_max_ft IS NULL THEN NULL ELSE LEAST(v_max_mv, v_max_ft) END;
    v_mesmo := p_c.dados_ate IS NOT NULL AND v_max IS NOT DISTINCT FROM p_c.dados_ate;

    WITH base AS (
        SELECT t.entregador_id, min(t.modal) AS modal,
               count(*)::int                                                   AS turnos,
               (count(*) FILTER (WHERE t.valido))::int                         AS validos,
               COALESCE(sum(t.valor_centavos) FILTER (WHERE t.valido AND t.tem_valor), 0)::bigint AS valor,
               sum(t.ofertadas)::bigint AS ofertadas, sum(t.aceitas)::bigint AS aceitas,
               sum(t.completadas)::bigint AS completadas, sum(t.pedidos)::bigint AS pedidos,
               sum(t.online_epoch) AS online_epoch, sum(t.periodo_epoch) AS periodo_epoch
        FROM hub_campanha_turnos_extrato_q(v_emp, v_ini, v_fim, NULL, v_turnos, v_pracas, v_modais, v_cats,
                                           c_ace, c_con, c_tem, c_ped, p_c.fechada_em, v_desc, v_cid) t
        GROUP BY t.entregador_id
    ),
    cls AS (
        SELECT b.*,
               b.aceitas::numeric / NULLIF(b.ofertadas, 0)                                  AS aceitacao,
               b.completadas::numeric / NULLIF(b.aceitas, 0)                                AS conclusao,
               CASE WHEN b.online_epoch IS NULL OR b.periodo_epoch IS NULL OR b.periodo_epoch = 0 THEN NULL
                    ELSE LEAST(b.online_epoch::numeric / b.periodo_epoch::numeric, 1) END    AS tempo,
               CASE WHEN v_modais IS NOT NULL AND b.modal IS NULL THEN 'sem_modal'
                    WHEN (CASE WHEN v_base = 'validos' THEN b.validos ELSE b.turnos END) < v_minimo OR b.validos < 1 THEN 'sem_minimo'
                    ELSE 'classificado' END                                                  AS sit
        FROM base b
    ),
    rk AS (
        -- E6: valor desc, turnos validos desc, id do entregador (posicao sempre unica)
        SELECT c.entregador_id,
               row_number() OVER (ORDER BY c.valor DESC, c.validos DESC, c.entregador_id ASC) AS posicao
        FROM cls c WHERE c.sit = 'classificado'
    ),
    fin AS (
        SELECT c.*, rk.posicao FROM cls c LEFT JOIN rk ON rk.entregador_id = c.entregador_id
    ),
    up AS (
        INSERT INTO "CampanhaRanking" AS r (
            campanha_id, entregador_id, id_empresa, turnos, ofertadas, aceitas, completadas, pedidos,
            online_epoch, periodo_epoch, aceitacao, conclusao, tempo,
            nota, nota_hipotetica, posicao, posicao_hipotetica, situacao, motivo_corte, modal, atualizado_em,
            turnos_validos, valor_centavos)
        SELECT v_cid, f.entregador_id, v_emp, f.turnos, f.ofertadas, f.aceitas, f.completadas, f.pedidos,
               f.online_epoch, f.periodo_epoch, round(f.aceitacao, 6), round(f.conclusao, 6), round(f.tempo, 6),
               NULL, NULL, f.posicao, NULL, f.sit, '{}', f.modal, now(),
               f.validos, f.valor
        FROM fin f
        ON CONFLICT (campanha_id, entregador_id) DO UPDATE SET
            id_empresa = EXCLUDED.id_empresa, turnos = EXCLUDED.turnos, ofertadas = EXCLUDED.ofertadas,
            aceitas = EXCLUDED.aceitas, completadas = EXCLUDED.completadas, pedidos = EXCLUDED.pedidos,
            online_epoch = EXCLUDED.online_epoch, periodo_epoch = EXCLUDED.periodo_epoch,
            aceitacao = EXCLUDED.aceitacao, conclusao = EXCLUDED.conclusao, tempo = EXCLUDED.tempo,
            nota = NULL, nota_hipotetica = NULL,
            posicao_anterior = CASE WHEN v_mesmo THEN r.posicao_anterior ELSE r.posicao END,
            posicao = EXCLUDED.posicao, posicao_hipotetica = NULL,
            situacao = EXCLUDED.situacao, motivo_corte = '{}', modal = EXCLUDED.modal,
            atualizado_em = EXCLUDED.atualizado_em,
            turnos_validos = EXCLUDED.turnos_validos, valor_centavos = EXCLUDED.valor_centavos
        RETURNING 1
    ),
    del AS (
        DELETE FROM "CampanhaRanking" r
        WHERE r.campanha_id = v_cid
          AND NOT EXISTS (SELECT 1 FROM fin f WHERE f.entregador_id = r.entregador_id)
        RETURNING 1
    )
    SELECT COALESCE(jsonb_object_agg(s.sit, s.n), '{}'::jsonb)
    INTO v_cont
    FROM (SELECT f.sit, count(*) AS n FROM fin f GROUP BY f.sit) s;

    UPDATE "Campanha" SET dados_ate = v_max WHERE id = v_cid;

    RETURN jsonb_build_object(
        'classificados', COALESCE((v_cont ->> 'classificado')::int, 0),
        'abaixo_corte',  0,
        'sem_minimo',    COALESCE((v_cont ->> 'sem_minimo')::int, 0),
        'sem_modal',     COALESCE((v_cont ->> 'sem_modal')::int, 0),
        'ms',            round(extract(epoch FROM clock_timestamp() - v_t0) * 1000)
    );
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Nota (corpo VIVO da 0133 + predicado)
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_recalcular_interno(p_id int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
-- plano por chamada (valores reais): o semi-join de praca/categorias depende deles
SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
DECLARE
    v_c     "Campanha";
    v_hoje  date := hub_hoje_sp();
    v_ate   date;
    v_t0    timestamptz := clock_timestamp();
    v_cont  jsonb;
    v_max   date;
    v_max_ft date;
    v_mesmo boolean;
BEGIN
    SELECT * INTO v_c FROM "Campanha" WHERE id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002'; END IF;
    -- M2/B1: relida SOB o lock — cancelada/fechada (ou rascunho) entre a seleção e este ponto: sem efeito
    IF v_c.cancelada_em IS NOT NULL OR v_c.fechada_em IS NOT NULL OR v_c.lancada_em IS NULL THEN
        RETURN jsonb_build_object('ignorada', true);
    END IF;
    IF v_c.tipo = 'extrato' THEN
        RETURN hub_campanha_recalcular_extrato(v_c);
    END IF;
    v_ate := LEAST(v_c.data_fim, v_hoje);
    -- Último dia de dado da empresa (até data_fim). O robô importa 3x/dia com o MESMO dia: se `dados_ate`
    -- não andou, `posicao_anterior` é PRESERVADA (senão "subiu N posições desde ontem" zera na 2ª importação).
    SELECT max(mv.data_periodo) INTO v_max FROM mv_performance_dia mv
    WHERE mv.id_empresa = v_c.id_empresa AND mv.data_periodo <= v_c.data_fim;
    -- D3: com categorias o valor vem do faturamento (1 dia depois da Performance): "dados ate" so avanca quando as DUAS fontes chegaram
    IF v_c.categorias IS NOT NULL THEN
        SELECT max(f.data_referencia) INTO v_max_ft FROM "FaturamentoLancamento" f
        WHERE f.id_empresa = v_c.id_empresa AND f.data_referencia <= v_c.data_fim;
        v_max := CASE WHEN v_max IS NULL OR v_max_ft IS NULL THEN NULL ELSE LEAST(v_max, v_max_ft) END;
    END IF;
    v_mesmo := v_c.dados_ate IS NOT NULL AND v_max IS NOT DISTINCT FROM v_c.dados_ate;

    WITH base AS (
        SELECT mv.entregador_id,
               count(*)::int                              AS turnos,
               sum(mv.corridas_ofertadas)::bigint         AS ofertadas,
               sum(mv.corridas_aceitas)::bigint           AS aceitas,
               sum(mv.corridas_completadas)::bigint       AS completadas,
               sum(mv.pedidos_concluidos)::bigint         AS pedidos,
               sum(mv.online_epoch)                       AS online_epoch,
               sum(mv.periodo_epoch)                      AS periodo_epoch
        FROM mv_performance_dia mv
        WHERE mv.id_empresa = v_c.id_empresa
          AND mv.data_periodo BETWEEN v_c.data_inicio AND v_ate
          AND (v_c.turnos IS NULL OR upper(btrim(mv.periodo)) = ANY (v_c.turnos))
          AND (v_c.pracas IS NULL OR (mv.entregador_id, mv.data_periodo, mv.periodo) IN (
                  SELECT pt.entregador_id, pt.data_periodo, pt.periodo
                  FROM "PerformanceTurno" pt
                  WHERE pt.id_empresa = v_c.id_empresa
                    AND pt.data_periodo BETWEEN v_c.data_inicio AND v_ate
                    AND upper(hub_subpraca_efetiva(pt.subpraca, pt.origem)) = ANY (v_c.pracas)))
          -- D2: turno curto zerado nao entra em indicador nem em turnos trabalhados (predicado unico, o mesmo do extrato)
          AND NOT hub_campanha_turno_descartado(mv.online_epoch, mv.corridas_ofertadas, mv.corridas_aceitas,
                                                mv.corridas_completadas, mv.pedidos_concluidos, v_c.descarte_turno_min)
          -- 0134: turno (dia, periodo) desconsiderado pelo operador sai de todos (predicado unico, o mesmo do extrato)
          AND NOT ((mv.data_periodo::text || '|' || upper(btrim(mv.periodo))) = ANY (((SELECT hub_campanha_turnos_desconsiderados_chaves(v_c.id))::text[])))
          -- D3: com categorias o turno so conta se ha credito que casa (mesma funcao do extrato)
          AND (v_c.categorias IS NULL OR (mv.entregador_id, mv.data_periodo, upper(btrim(mv.periodo))) IN (
                  SELECT cr.entregador_id, cr.data_referencia, cr.p
                  FROM hub_campanha_creditos_turno(v_c.id_empresa, v_c.data_inicio, v_ate, NULL, v_c.categorias, v_c.fechada_em) cr
                  WHERE cr.casa))
        GROUP BY mv.entregador_id
    ),
    ent AS (
        SELECT b.*, NULLIF(upper(btrim(e.dados_entrego_json -> 'informacoesEntrega' ->> 'modal')), '') AS modal
        FROM base b JOIN "Entregador" e ON e.id = b.entregador_id
    ),
    -- modal fora de `modais` não entra (nem é gravado); sem modal vira 'sem_modal'
    leit AS (
        SELECT ent.*,
               ent.aceitas::numeric / NULLIF(ent.ofertadas, 0)                       AS aceitacao,
               ent.completadas::numeric / NULLIF(ent.aceitas, 0)                     AS conclusao,
               CASE WHEN ent.online_epoch IS NULL OR ent.periodo_epoch IS NULL OR ent.periodo_epoch = 0 THEN NULL
                    ELSE LEAST(ent.online_epoch::numeric / ent.periodo_epoch::numeric, 1) END    AS tempo
        FROM ent
        WHERE v_c.modais IS NULL OR ent.modal IS NULL OR ent.modal = ANY (v_c.modais)
    ),
    cls AS (
        SELECT l.*,
               array_remove(ARRAY[
                   CASE WHEN v_c.peso_aceitacao > 0 AND v_c.corte_aceitacao IS NOT NULL
                             AND (l.aceitacao IS NULL OR l.aceitacao < v_c.corte_aceitacao) THEN 'aceitacao' END,
                   CASE WHEN v_c.peso_conclusao > 0 AND v_c.corte_conclusao IS NOT NULL
                             AND (l.conclusao IS NULL OR l.conclusao < v_c.corte_conclusao) THEN 'conclusao' END,
                   CASE WHEN v_c.peso_tempo > 0 AND v_c.corte_tempo IS NOT NULL
                             AND (l.tempo IS NULL OR l.tempo < v_c.corte_tempo) THEN 'tempo' END,
                   CASE WHEN v_c.peso_pedidos > 0 AND v_c.corte_pedidos IS NOT NULL
                             AND (l.pedidos IS NULL OR l.pedidos < v_c.corte_pedidos) THEN 'pedidos' END
               ], NULL) AS motivo
        FROM leit l
    ),
    cls2 AS (
        SELECT cls.*,
               CASE WHEN v_c.modais IS NOT NULL AND cls.modal IS NULL THEN 'sem_modal'
                    WHEN cls.turnos < v_c.min_turnos THEN 'sem_minimo'
                    WHEN cardinality(cls.motivo) > 0 THEN 'abaixo_corte'
                    ELSE 'classificado' END AS sit
        FROM cls
    ),
    cls3 AS (
        SELECT cls2.*,
               max(cls2.pedidos) FILTER (WHERE cls2.sit = 'classificado') OVER () AS maxped
        FROM cls2
    ),
    nt AS (
        -- nota (ou nota hipotética) com a MESMA fórmula; pedidos relativo ao líder dos classificados
        SELECT cls3.*,
               round((v_c.peso_aceitacao * COALESCE(cls3.aceitacao, 0) * 100
                    + v_c.peso_conclusao * COALESCE(cls3.conclusao, 0) * 100
                    + v_c.peso_tempo * COALESCE(cls3.tempo, 0) * 100
                    + v_c.peso_pedidos * CASE WHEN cls3.maxped > 0
                                              THEN LEAST(COALESCE(cls3.pedidos, 0)::numeric / cls3.maxped * 100, 100)
                                              ELSE 0 END
                    ) / 100.0, 2) AS nref
        FROM cls3
    ),
    rk AS (
        SELECT nt.entregador_id,
               CASE WHEN nt.sit = 'classificado' THEN
                   row_number() OVER (PARTITION BY nt.sit ORDER BY nt.nref DESC, nt.pedidos DESC NULLS LAST,
                                      nt.tempo DESC NULLS LAST, nt.entregador_id ASC)
               END AS posicao,
               -- 1 + quantos classificados têm nota ESTRITAMENTE maior (empates não empurram)
               CASE WHEN nt.sit = 'abaixo_corte' THEN
                   1 + (count(*) FILTER (WHERE nt.sit = 'classificado') OVER (ORDER BY nt.nref DESC)
                      - count(*) FILTER (WHERE nt.sit = 'classificado') OVER (PARTITION BY nt.nref))
               END AS poship
        FROM nt
        WHERE nt.sit IN ('classificado', 'abaixo_corte')
    ),
    fin AS (
        SELECT nt.*, rk.posicao, rk.poship
        FROM nt LEFT JOIN rk ON rk.entregador_id = nt.entregador_id
    ),
    up AS (
        INSERT INTO "CampanhaRanking" AS r (
            campanha_id, entregador_id, id_empresa, turnos, ofertadas, aceitas, completadas, pedidos,
            online_epoch, periodo_epoch, aceitacao, conclusao, tempo,
            nota, nota_hipotetica, posicao, posicao_hipotetica, situacao, motivo_corte, modal, atualizado_em)
        SELECT v_c.id, f.entregador_id, v_c.id_empresa, f.turnos, f.ofertadas, f.aceitas, f.completadas, f.pedidos,
               f.online_epoch, f.periodo_epoch, round(f.aceitacao, 6), round(f.conclusao, 6), round(f.tempo, 6),
               CASE WHEN f.sit = 'classificado' THEN f.nref END,
               CASE WHEN f.sit = 'abaixo_corte' THEN f.nref END,
               f.posicao, f.poship, f.sit, f.motivo, f.modal, now()
        FROM fin f
        ON CONFLICT (campanha_id, entregador_id) DO UPDATE SET
            id_empresa = EXCLUDED.id_empresa, turnos = EXCLUDED.turnos, ofertadas = EXCLUDED.ofertadas,
            aceitas = EXCLUDED.aceitas, completadas = EXCLUDED.completadas, pedidos = EXCLUDED.pedidos,
            online_epoch = EXCLUDED.online_epoch, periodo_epoch = EXCLUDED.periodo_epoch,
            aceitacao = EXCLUDED.aceitacao, conclusao = EXCLUDED.conclusao, tempo = EXCLUDED.tempo,
            nota = EXCLUDED.nota, nota_hipotetica = EXCLUDED.nota_hipotetica,
            posicao_anterior = CASE WHEN v_mesmo THEN r.posicao_anterior ELSE r.posicao END,
            posicao = EXCLUDED.posicao, posicao_hipotetica = EXCLUDED.posicao_hipotetica,
            situacao = EXCLUDED.situacao, motivo_corte = EXCLUDED.motivo_corte, modal = EXCLUDED.modal,
            atualizado_em = EXCLUDED.atualizado_em
        RETURNING 1
    ),
    del AS (
        DELETE FROM "CampanhaRanking" r
        WHERE r.campanha_id = v_c.id
          AND NOT EXISTS (SELECT 1 FROM fin f WHERE f.entregador_id = r.entregador_id)
        RETURNING 1
    )
    SELECT COALESCE(jsonb_object_agg(s.sit, s.n), '{}'::jsonb)
    INTO v_cont
    FROM (SELECT f.sit, count(*) AS n FROM fin f GROUP BY f.sit) s;

    UPDATE "Campanha" SET dados_ate = v_max WHERE id = v_c.id;

    RETURN jsonb_build_object(
        'classificados', COALESCE((v_cont ->> 'classificado')::int, 0),
        'abaixo_corte',  COALESCE((v_cont ->> 'abaixo_corte')::int, 0),
        'sem_minimo',    COALESCE((v_cont ->> 'sem_minimo')::int, 0),
        'sem_modal',     COALESCE((v_cont ->> 'sem_modal')::int, 0),
        'ms',            round(extract(epoch FROM clock_timestamp() - v_t0) * 1000)
    );
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 5. Detalhe do hub (corpo VIVO da 0127 + turnosDesconsiderados)
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_detalhe(p_id int)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c "Campanha";
BEGIN
    c := hub_campanha_carregar(p_id, 'campanhas.consultar', false);
    RETURN hub_campanha_item_json(c) || jsonb_build_object(
        'descricao', c.descricao,
        'cortes', jsonb_build_object('aceitacao', c.corte_aceitacao, 'conclusao', c.corte_conclusao,
                                     'tempo', c.corte_tempo, 'pedidos', c.corte_pedidos),
        'premios', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', p.id, 'posicaoDe', p.posicao_de, 'posicaoAte', p.posicao_ate, 'tipo', p.tipo,
                'descricao', p.descricao, 'valorCentavos', p.valor_centavos, 'temFoto', p.foto IS NOT NULL)
                ORDER BY p.posicao_de)
            FROM "CampanhaPremio" p WHERE p.campanha_id = c.id), '[]'::jsonb),
        'avisar', c.avisar,
        'criadaPor', (SELECT u.nome FROM "Usuario" u WHERE u.id = c.criada_por),
        'criadaEm', c.criada_em,
        'lancadaPor', (SELECT u.nome FROM "Usuario" u WHERE u.id = c.lancada_por),
        'lancadaEm', c.lancada_em,
        'canceladaEm', c.cancelada_em,
        'motivoCancelamento', c.motivo_cancelamento,
        'fechadaEm', c.fechada_em,
        'turnosDesconsiderados', COALESCE((SELECT jsonb_agg(hub_campanha_turno_desc_json(d) ORDER BY d.data, d.periodo)
                                           FROM "CampanhaTurnoDesconsiderado" d WHERE d.campanha_id = c.id), '[]'::jsonb),
        'notaCorteTop10', (SELECT r.nota FROM "CampanhaRanking" r
                           WHERE r.campanha_id = c.id AND r.situacao = 'classificado' AND r.posicao = 10));
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 6. RPCs de borda (molde: hub_campanha_alterar_data_premio, 0133). Auditoria e do backend.
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_campanha_desconsiderar_turno(p_id_empresa int, p_campanha_id int, p_data date, p_periodo text, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c        "Campanha";
    t        "CampanhaTurnoDesconsiderado";
    v_per    text := upper(btrim(p_periodo));
    v_motivo text := btrim(p_motivo);
    v_novo   boolean;
BEGIN
    PERFORM hub_campanha_autoriza(p_id_empresa, 'campanhas.gerir');
    -- lock da linha: serializa com fechamento e recalculo
    c := hub_campanha_carregar(p_campanha_id, 'campanhas.gerir', true);
    IF c.id_empresa <> p_id_empresa THEN
        RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002';
    END IF;
    -- so lancada, nao cancelada, nao fechada (rascunho tambem recusa)
    IF c.lancada_em IS NULL OR c.cancelada_em IS NOT NULL OR c.fechada_em IS NOT NULL THEN
        RAISE EXCEPTION 'CAMPANHA_SITUACAO_INVALIDA' USING ERRCODE = '55000';
    END IF;
    IF p_data IS NULL OR p_data NOT BETWEEN c.data_inicio AND c.data_fim
       OR v_per IS NULL OR v_per = '' OR length(v_per) > 60
       OR (c.turnos IS NOT NULL AND NOT (v_per = ANY (c.turnos))) THEN
        RAISE EXCEPTION 'TURNO_FORA_DA_CAMPANHA' USING ERRCODE = '22023';
    END IF;
    IF v_motivo IS NULL OR char_length(v_motivo) NOT BETWEEN 3 AND 200 THEN
        RAISE EXCEPTION 'MOTIVO_INVALIDO' USING ERRCODE = '22023';
    END IF;

    INSERT INTO "CampanhaTurnoDesconsiderado" (campanha_id, id_empresa, data, periodo, motivo, criado_por)
    VALUES (c.id, c.id_empresa, p_data, v_per, v_motivo, NULLIF(hub_jwt_claims() ->> 'sub', '')::int)
    ON CONFLICT (campanha_id, data, periodo) DO NOTHING
    RETURNING * INTO t;
    v_novo := FOUND;
    IF v_novo THEN
        PERFORM hub_campanha_recalcular_interno(c.id);   -- mesma transacao: o ranking reflete na hora
    ELSE
        SELECT * INTO t FROM "CampanhaTurnoDesconsiderado" d WHERE d.campanha_id = c.id AND d.data = p_data AND d.periodo = v_per;
    END IF;
    RETURN jsonb_build_object('campanhaId', c.id, 'nome', c.nome, 'turno', hub_campanha_turno_desc_json(t), 'alterada', v_novo);
END;
$$;

CREATE OR REPLACE FUNCTION hub_campanha_reativar_turno(p_id_empresa int, p_campanha_id int, p_turno_id bigint)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c "Campanha";
    t "CampanhaTurnoDesconsiderado";
BEGIN
    PERFORM hub_campanha_autoriza(p_id_empresa, 'campanhas.gerir');
    c := hub_campanha_carregar(p_campanha_id, 'campanhas.gerir', true);
    IF c.id_empresa <> p_id_empresa THEN
        RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002';
    END IF;
    IF c.lancada_em IS NULL OR c.cancelada_em IS NOT NULL OR c.fechada_em IS NOT NULL THEN
        RAISE EXCEPTION 'CAMPANHA_SITUACAO_INVALIDA' USING ERRCODE = '55000';
    END IF;
    DELETE FROM "CampanhaTurnoDesconsiderado" d WHERE d.id = p_turno_id AND d.campanha_id = c.id RETURNING * INTO t;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'TURNO_NAO_ENCONTRADO' USING ERRCODE = 'P0002';
    END IF;
    PERFORM hub_campanha_recalcular_interno(c.id);
    RETURN jsonb_build_object('campanhaId', c.id, 'nome', c.nome, 'turno', hub_campanha_turno_desc_json(t), 'alterada', true);
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 7. EXECUTE: a funcao com assinatura nova nasce sem acesso publico (as redefinidas por CREATE OR REPLACE mantem o ACL de hoje)
-- ═══════════════════════════════════════════════════════════════════════
REVOKE ALL ON FUNCTION hub_campanha_turnos_extrato_q(int, date, date, int, text[], text[], text[], text[], numeric, numeric, numeric, int, timestamptz, int, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_campanha_desconsiderar_turno(int, int, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanha_desconsiderar_turno(int, int, date, text, text) TO authenticated;
REVOKE ALL ON FUNCTION hub_campanha_reativar_turno(int, int, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanha_reativar_turno(int, int, bigint) TO authenticated;
