-- 0135 — Campanhas: lancar campanha cuja data final ja passou (retroativa, ate 92 dias atras).
--
-- Plano aprovado (03/12/2026): docs/plans/campanhas-motorista/PLANO-LANCAR-RETROATIVA.md.
-- Aditiva e idempotente. NAO edita migration aplicada: redefine SO hub_campanha_lancar(int) por CREATE OR REPLACE, com o
-- corpo VIVO — a ultima redefinicao da serie e a da 0133 (a 0134 nao a toca) — sem nenhuma outra mudanca alem da linha
-- marcada "0135 (R1)". O registro em "SchemaMigration" e feito pelo migrate.sh.
--
-- DECISOES DO OPERADOR (03/12)
--  R1  Limite para tras: fim ate 92 dias atras, inclusive (data_fim >= hoje_sp - 92), o mesmo teto da duracao maxima.
--      O token continua FIM_NO_PASSADO (nao duplica vocabulario nem mexe no mapeamento do backend/hub); passa a
--      significar "o fim esta antes do limite de 92 dias".
--  R2  Depois de lancar a campanha fica em APURACAO (hub_campanha_situacao: lancada com hoje > data_fim): o ranking e
--      calculado no lancamento (regra ja existente: data_inicio <= hoje e <= ultimo dia com dado) e os vencedores so
--      congelam em hub_campanha_fechar (a partir de fim+3) ou sozinhos na proxima importacao.
--  R3  O aviso "A campanha terminou" segue igual as demais: so sai com a campanha visivel no app e aviso ligado (nasce oculta).
--
-- ROLLBACK: reaplicar o corpo de hub_campanha_lancar da 0133 (a linha volta a ser `c.data_fim < hub_hoje_sp()`). E seguro
-- mesmo com campanha retroativa ja lancada: a regra so atua no lancamento.
-- EXECUTE: igual ao de hoje (REVOKE PUBLIC + GRANT authenticated, como na 0127); CREATE OR REPLACE ja o preserva.

CREATE OR REPLACE FUNCTION hub_campanha_lancar(p_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    c        "Campanha";
    v_sub    int := NULLIF(hub_jwt_claims() ->> 'sub', '')::int;
    v_op     jsonb;
    v_ativas int;
    v_max    date;
BEGIN
    c := hub_campanha_carregar(p_id, 'campanhas.gerir', true);
    IF hub_campanha_situacao(c) <> 'rascunho' THEN
        RAISE EXCEPTION 'CAMPANHA_SITUACAO_INVALIDA' USING ERRCODE = '55000';
    END IF;
    -- 0133 (D4): campanha em andamento pode ser lancada
    -- 0135 (R1): e a que ja terminou tambem, ate 92 dias atras; so recusa o fim anterior a esse limite
    IF c.data_fim < hub_hoje_sp() - 92 THEN
        RAISE EXCEPTION 'FIM_NO_PASSADO' USING ERRCODE = '22023';
    END IF;

    -- prêmios: 1..20, sem sobreposição (revalida; o rascunho só passa pela RPC de salvar, mas é barato)
    IF NOT EXISTS (SELECT 1 FROM "CampanhaPremio" WHERE campanha_id = c.id) THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023', DETAIL = 'premios';
    END IF;
    IF EXISTS (SELECT 1 FROM "CampanhaPremio" a JOIN "CampanhaPremio" b
                 ON a.campanha_id = b.campanha_id AND a.id < b.id AND a.posicao_de <= b.posicao_ate AND b.posicao_de <= a.posicao_ate
               WHERE a.campanha_id = c.id) THEN
        RAISE EXCEPTION 'FAIXAS_SOBREPOSTAS' USING ERRCODE = '22023';
    END IF;

    v_op := hub_campanha_opcoes(c.id_empresa, c.pracas, c.turnos, c.modais);
    IF (c.pracas IS NOT NULL AND EXISTS (
            SELECT 1 FROM unnest(c.pracas) x WHERE NOT (v_op -> 'pracas') ? x))
       OR (c.turnos IS NOT NULL AND EXISTS (
            SELECT 1 FROM unnest(c.turnos) x WHERE NOT (v_op -> 'turnos') ? x))
       OR (c.modais IS NOT NULL AND EXISTS (
            SELECT 1 FROM unnest(c.modais) x WHERE NOT (v_op -> 'modais') ? x)) THEN
        RAISE EXCEPTION 'OPCAO_DESCONHECIDA' USING ERRCODE = '22023';
    END IF;

    -- 0129: categoria salva que nao existe mais (nem nome com turno, nem token de familia conhecido) -> recusa
    -- 0133 (D3): vale para extrato e para nota com categorias
    IF c.categorias IS NOT NULL AND EXISTS (
        SELECT 1 FROM unnest(c.categorias) x
        WHERE x <> ALL (hub_adiantamento_familias())
          AND (x LIKE 'familia:%' OR x LIKE 'modo:%'
               OR NOT EXISTS (SELECT 1 FROM hub_campanha_categorias() k WHERE k.descricao = x))) THEN
        RAISE EXCEPTION 'OPCAO_DESCONHECIDA' USING ERRCODE = '22023';
    END IF;

    IF c.peso_pedidos > 0 AND COALESCE((v_op ->> 'cobertura_pedidos')::numeric, 0) < 0.95 THEN
        RAISE EXCEPTION 'PEDIDOS_SEM_COBERTURA' USING ERRCODE = '22023';
    END IF;

    -- teto A11 (serializado por entidade para duas chamadas simultâneas não furarem o teto)
    PERFORM pg_advisory_xact_lock(c.id_empresa, hashtext('hub_campanha_teto'));
    SELECT count(*) INTO v_ativas FROM "Campanha"
    WHERE id_empresa = c.id_empresa AND lancada_em IS NOT NULL AND cancelada_em IS NULL AND fechada_em IS NULL;
    IF v_ativas >= 10 THEN
        RAISE EXCEPTION 'TETO_CAMPANHAS_ATIVAS' USING ERRCODE = '55000';
    END IF;

    UPDATE "Campanha" SET lancada_em = now(), lancada_por = v_sub WHERE id = c.id;

    -- 0133 (D4): ja comecou E ja ha dado do periodo => o ranking nasce pronto (mesma transacao). Mesma regra de
    -- hub_campanhas_recalcular_ativas (data_inicio <= ultimo dia com dado): inicio = hoje sem dado do dia nao grava dados_ate < inicio.
    SELECT max(mv.data_periodo) INTO v_max FROM mv_performance_dia mv WHERE mv.id_empresa = c.id_empresa;
    IF c.data_inicio <= hub_hoje_sp() AND c.data_inicio <= v_max THEN
        PERFORM hub_campanha_recalcular_interno(c.id);
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION hub_campanha_lancar(int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_campanha_lancar(int) TO authenticated;
