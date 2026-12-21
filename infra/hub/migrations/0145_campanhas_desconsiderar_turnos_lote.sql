-- 0145 — Campanhas: desconsiderar VARIOS turnos de um dia de uma vez (lote), com UM recalculo.
--
-- Plano: docs/plans/campanhas-motorista/PLANO-DESCONSIDERAR-TURNOS-LOTE.md (D1-D11). Base: 0134 (definicao viva de
-- hub_campanha_desconsiderar_turno; nenhuma migration posterior a redefine).
-- Aditiva e idempotente. NAO edita migration aplicada. O registro em "SchemaMigration" e feito pelo migrate.sh.
--
-- O QUE MUDA
--  * hub_campanha_desconsiderar_turnos(empresa, campanha, data, periodos text[], motivo): um dia, varios turnos, um motivo.
--    Atomica (um turno invalido recusa o lote), idempotente (turno ja desconsiderado e ignorado), no maximo 100 turnos,
--    UM hub_campanha_recalcular_interno por lote (so se houve turno novo), sob o lock da campanha.
--  * hub_campanha_desconsiderar_turno (5 args) vira WRAPPER fino da nova, com o MESMO retorno da 0134
--    ({campanhaId, nome, turno, alterada}): o backend antigo (imagem de rollback) segue funcionando.
--
-- ATENCOES
--  * Reaplicar a 0134 por cima desta traz de volta o corpo antigo do wrapper (que insere direto): reaplicar a 0145 depois.
--  * Nenhum token de erro novo (TURNO_FORA_DA_CAMPANHA, MOTIVO_INVALIDO, CAMPANHA_SITUACAO_INVALIDA, ...).
--
-- ROLLBACK: reaplicar o corpo da 0134 de hub_campanha_desconsiderar_turno e
-- DROP FUNCTION hub_campanha_desconsiderar_turnos(int, int, date, text[], text).

SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION hub_campanha_desconsiderar_turnos(p_id_empresa int, p_campanha_id int, p_data date, p_periodos text[], p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c        "Campanha";
    v_pers   text[];
    v_novos  text[];
    v_motivo text := btrim(p_motivo);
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
    -- teto de 100 turnos por chamada (D5) checado ANTES de normalizar
    IF p_data IS NULL OR p_data NOT BETWEEN c.data_inicio AND c.data_fim
       OR p_periodos IS NULL OR COALESCE(cardinality(p_periodos), 0) NOT BETWEEN 1 AND 100 THEN
        RAISE EXCEPTION 'TURNO_FORA_DA_CAMPANHA' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(DISTINCT upper(btrim(x))) INTO v_pers FROM unnest(p_periodos) AS x;
    -- qualquer nulo/vazio/>60 ou fora de c.turnos recusa o lote inteiro (atomico)
    IF EXISTS (SELECT 1 FROM unnest(v_pers) AS v
               WHERE v IS NULL OR v = '' OR length(v) > 60
                  OR (c.turnos IS NOT NULL AND NOT (v = ANY (c.turnos)))) THEN
        RAISE EXCEPTION 'TURNO_FORA_DA_CAMPANHA' USING ERRCODE = '22023';
    END IF;
    IF v_motivo IS NULL OR char_length(v_motivo) NOT BETWEEN 3 AND 200 THEN
        RAISE EXCEPTION 'MOTIVO_INVALIDO' USING ERRCODE = '22023';
    END IF;

    WITH ins AS (
        INSERT INTO "CampanhaTurnoDesconsiderado" (campanha_id, id_empresa, data, periodo, motivo, criado_por)
        SELECT c.id, c.id_empresa, p_data, v, v_motivo, NULLIF(hub_jwt_claims() ->> 'sub', '')::int
        FROM unnest(v_pers) AS v
        ON CONFLICT (campanha_id, data, periodo) DO NOTHING
        RETURNING periodo
    )
    SELECT COALESCE(array_agg(periodo ORDER BY periodo), '{}') INTO v_novos FROM ins;
    IF cardinality(v_novos) > 0 THEN
        PERFORM hub_campanha_recalcular_interno(c.id);   -- UM recalculo por lote, mesma transacao
    END IF;
    RETURN jsonb_build_object(
        'campanhaId', c.id, 'nome', c.nome,
        'turnos', COALESCE((SELECT jsonb_agg(hub_campanha_turno_desc_json(d) ORDER BY d.periodo)
                            FROM "CampanhaTurnoDesconsiderado" d
                            WHERE d.campanha_id = c.id AND d.data = p_data AND d.periodo = ANY (v_pers)), '[]'::jsonb),
        'novos', to_jsonb(v_novos),
        'alterada', cardinality(v_novos) > 0);
END;
$$;

-- Wrapper: uma implementacao so. Mesmo retorno da 0134.
CREATE OR REPLACE FUNCTION hub_campanha_desconsiderar_turno(p_id_empresa int, p_campanha_id int, p_data date, p_periodo text, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    r jsonb := hub_campanha_desconsiderar_turnos(p_id_empresa, p_campanha_id, p_data, ARRAY[p_periodo], p_motivo);
BEGIN
    RETURN jsonb_build_object('campanhaId', r -> 'campanhaId', 'nome', r -> 'nome',
                              'turno', r -> 'turnos' -> 0, 'alterada', r -> 'alterada');
END;
$$;

REVOKE ALL ON FUNCTION hub_campanha_desconsiderar_turnos(int, int, date, text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanha_desconsiderar_turnos(int, int, date, text[], text) TO authenticated;
