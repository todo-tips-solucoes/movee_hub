-- 0141 — App do motorista: ranking so com o Top 20; do 21o em diante nenhuma posicao exata; sem nomes de turno.
--
-- Plano: docs/plans/campanhas-motorista/PLANO-PREMIO-NO-FECHAMENTO.md (Parte A). Aditiva e idempotente.
-- Pedido da operacao (2026-12-14): "Ranking: exibir apenas o Top 20. Da 21a posicao em diante, so uma mensagem de que
-- esta fora dos 20 primeiros, sem exibir a posicao exata. Turnos: remover os nomes dos turnos validos da tela."
--
-- Seguranca: o corte e feito AQUI, nao na tela. Do Top N para baixo o payload do app nao leva posicao, posicaoAnterior,
-- posicaoHipotetica (> N), acima (vizinho de cima) nem minhaPosicao; leva foraDoTop=true. A chave 'top10' mantem o nome
-- (contrato com o app no ar durante o deploy) e passa a ter ate N linhas; 'topN' informa N ao app (sem redigitar o 20).
-- O hub (painel) segue vendo o ranking inteiro: nada aqui toca as RPCs do hub.
--
-- Funcoes recriadas do corpo VIVO: hub_motorista_campanha <- 0133; hub_motorista_campanhas <- 0132.
-- ROLLBACK: reaplicar esses dois corpos (0133 e 0132) e DROP FUNCTION hub_campanha_app_top_n().

-- Unico lugar do N do app. IMMUTABLE: constante.
CREATE OR REPLACE FUNCTION hub_campanha_app_top_n()
RETURNS int
LANGUAGE sql IMMUTABLE
AS $$ SELECT 20 $$;

CREATE OR REPLACE FUNCTION hub_motorista_campanha(p_id int)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_cnpj   text := hub_jwt_motorista_cnpj();
    c        "Campanha";
    v_ent    int;
    r        "CampanhaRanking";
    v_eu     jsonb := NULL;
    v_lider  bigint;
    v_acima  jsonb := NULL;
    v_prem   jsonb := NULL;
    v_pp     numeric;
    v_top    int := hub_campanha_app_top_n();   -- 0141: o app so ve o Top N
    v_fora   boolean := false;
BEGIN
    IF v_cnpj IS NULL THEN RAISE EXCEPTION 'SEM_VINCULO' USING ERRCODE = 'P0002'; END IF;
    IF NOT EXISTS (SELECT 1 FROM "ContaMotorista" cm JOIN "Entregador" e ON e.motorista_id = cm.id
                   WHERE cm.cnpj_prestador = v_cnpj) THEN
        RAISE EXCEPTION 'SEM_VINCULO' USING ERRCODE = 'P0002';
    END IF;

    SELECT * INTO c FROM "Campanha" WHERE id = p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002'; END IF;
    SELECT e.id INTO v_ent FROM "Entregador" e JOIN "ContaMotorista" cm ON cm.id = e.motorista_id
    WHERE cm.cnpj_prestador = v_cnpj AND e.id_empresa = c.id_empresa ORDER BY e.id LIMIT 1;
    -- outra empresa ou invisível: mesmo 404 (não revela existência)
    IF v_ent IS NULL OR NOT hub_campanha_visivel(c, v_ent) THEN
        RAISE EXCEPTION 'CAMPANHA_NAO_ENCONTRADA' USING ERRCODE = 'P0002';
    END IF;

    SELECT max(k.pedidos) INTO v_lider FROM "CampanhaRanking" k
    WHERE k.campanha_id = c.id AND k.situacao = 'classificado';

    SELECT * INTO r FROM "CampanhaRanking" k WHERE k.campanha_id = c.id AND k.entregador_id = v_ent;
    IF FOUND THEN
        IF r.situacao = 'classificado' THEN
            SELECT jsonb_build_object('nome', hub_nome_abreviado(e.nome), 'nota', k.nota) INTO v_acima
            FROM "CampanhaRanking" k JOIN "Entregador" e ON e.id = k.entregador_id
            WHERE k.campanha_id = c.id AND k.situacao = 'classificado' AND k.posicao = r.posicao - 1
              AND c.tipo = 'nota';
            SELECT jsonb_build_object('id', p.id, 'tipo', p.tipo, 'descricao', p.descricao) INTO v_prem   -- 0141: id da faixa (a foto sai pela faixa, nao pela posicao)
            FROM "CampanhaPremio" p WHERE p.campanha_id = c.id AND r.posicao BETWEEN p.posicao_de AND p.posicao_ate
            ORDER BY p.posicao_de LIMIT 1;
        END IF;
        v_pp := CASE WHEN COALESCE(v_lider, 0) > 0
                     THEN LEAST(COALESCE(r.pedidos, 0)::numeric / v_lider * 100, 100) ELSE 0 END;
        IF c.tipo = 'extrato' THEN
            -- E7: so o PROPRIO valor/turnos; nada de "faltam R$" nem do vizinho (X2)
            v_eu := jsonb_build_object(
                'situacao', r.situacao, 'posicao', r.posicao, 'posicaoAnterior', r.posicao_anterior,
                'turnos', r.turnos, 'turnosValidos', r.turnos_validos, 'valorCentavos', r.valor_centavos,
                'premio', v_prem,
                'dataPagamento', (SELECT COALESCE(v.data_pagamento, (v.exportado_em AT TIME ZONE 'America/Sao_Paulo')::date)
                              FROM "CampanhaVencedor" v WHERE v.campanha_id = c.id AND v.entregador_id = v_ent),
                'entregueEm', (SELECT v.entregue_em FROM "CampanhaVencedor" v
                               WHERE v.campanha_id = c.id AND v.entregador_id = v_ent));
        ELSE
        v_eu := jsonb_build_object(
            'situacao', r.situacao, 'posicao', r.posicao, 'posicaoAnterior', r.posicao_anterior,
            'nota', r.nota, 'turnos', r.turnos,
            'leituras', jsonb_build_object('aceitacao', round(r.aceitacao, 4), 'conclusao', round(r.conclusao, 4),
                                           'tempo', round(r.tempo, 4), 'pedidos', r.pedidos),
            'notas', jsonb_build_object('aceitacao', round(COALESCE(r.aceitacao, 0) * 100, 2),
                                        'conclusao', round(COALESCE(r.conclusao, 0) * 100, 2),
                                        'tempo', round(COALESCE(r.tempo, 0) * 100, 2),
                                        'pedidos', round(v_pp, 2)),
            'motivoCorte', to_jsonb(r.motivo_corte),
            'notaHipotetica', r.nota_hipotetica, 'posicaoHipotetica', r.posicao_hipotetica,
            'ofertadas', r.ofertadas, 'aceitas', r.aceitas, 'completadas', r.completadas,
            'acima', v_acima, 'premio', v_prem,
            'dataPagamento', (SELECT COALESCE(v.data_pagamento, (v.exportado_em AT TIME ZONE 'America/Sao_Paulo')::date)
                              FROM "CampanhaVencedor" v WHERE v.campanha_id = c.id AND v.entregador_id = v_ent),
                'entregueEm', (SELECT v.entregue_em FROM "CampanhaVencedor" v
                           WHERE v.campanha_id = c.id AND v.entregador_id = v_ent));
        END IF;
        -- 0141: do Top N para baixo NENHUM campo revela a posicao exata (nem a anterior, a hipotetica ou o vizinho de cima).
        -- Corte no banco (nao na tela): o payload e legivel no DevTools.
        v_fora := r.situacao = 'classificado' AND r.posicao > v_top;
        v_eu := v_eu || jsonb_build_object(
            'foraDoTop', v_fora,
            'posicao', CASE WHEN v_fora THEN NULL ELSE r.posicao END,
            'posicaoAnterior', CASE WHEN v_fora OR r.posicao_anterior > v_top THEN NULL ELSE r.posicao_anterior END);
        IF v_eu ? 'posicaoHipotetica' AND r.posicao_hipotetica > v_top THEN
            v_eu := v_eu || jsonb_build_object('posicaoHipotetica', NULL);
        END IF;
        IF v_fora AND v_eu ? 'acima' THEN
            v_eu := v_eu || jsonb_build_object('acima', NULL);
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'campanha', jsonb_build_object(
            'id', c.id, 'nome', c.nome, 'descricao', c.descricao, 'situacao', hub_campanha_situacao(c),
            'tipo', c.tipo, 'minTurnosBase', c.min_turnos_base,
            'dataInicio', c.data_inicio, 'dataFim', c.data_fim, 'dataPremio', c.data_premio,
            'pracas', to_jsonb(c.pracas), 'modais', to_jsonb(c.modais),   -- 0141: sem 'turnos' (a regra vai na divulgacao)
            'minTurnos', c.min_turnos,
            'pesos', jsonb_build_object('aceitacao', c.peso_aceitacao, 'conclusao', c.peso_conclusao,
                                        'tempo', c.peso_tempo, 'pedidos', c.peso_pedidos),
            'cortes', jsonb_build_object('aceitacao', c.corte_aceitacao, 'conclusao', c.corte_conclusao,
                                         'tempo', c.corte_tempo, 'pedidos', c.corte_pedidos),
            'dadosAte', c.dados_ate, 'fechadaEm', c.fechada_em),
        'premios', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', p.id, 'posicaoDe', p.posicao_de, 'posicaoAte', p.posicao_ate, 'tipo', p.tipo,
                'descricao', p.descricao, 'valorCentavos', CASE WHEN p.tipo = 'dinheiro' THEN p.valor_centavos END,
                'temFoto', p.foto IS NOT NULL) ORDER BY p.posicao_de)
            FROM "CampanhaPremio" p WHERE p.campanha_id = c.id), '[]'::jsonb),
        'eu', v_eu,
        'topN', v_top,
        'lider', CASE WHEN c.tipo = 'extrato' THEN NULL ELSE jsonb_build_object('pedidos', v_lider) END,
        -- só o nome ABREVIADO de terceiros sai daqui
        'top10', CASE WHEN c.tipo = 'extrato' THEN COALESCE((
            -- X2: terceiros so com posicao + nome abreviado. NENHUM campo de valor/nota/turnos/souEu.
            SELECT jsonb_agg(jsonb_build_object('posicao', t.posicao, 'nomeAbreviado', hub_nome_abreviado(t.nome)) ORDER BY t.posicao)
            FROM (SELECT k.posicao, e.nome
                  FROM "CampanhaRanking" k JOIN "Entregador" e ON e.id = k.entregador_id
                  WHERE k.campanha_id = c.id AND k.situacao = 'classificado' AND k.posicao <= v_top
                  ORDER BY k.posicao) t), '[]'::jsonb)
        ELSE COALESCE((
            SELECT jsonb_agg(jsonb_build_object('posicao', t.posicao, 'nome', hub_nome_abreviado(t.nome),
                                                'nota', t.nota, 'souEu', t.entregador_id = v_ent) ORDER BY t.posicao)
            FROM (SELECT k.posicao, k.nota, k.entregador_id, e.nome
                  FROM "CampanhaRanking" k JOIN "Entregador" e ON e.id = k.entregador_id
                  WHERE k.campanha_id = c.id AND k.situacao = 'classificado' AND k.posicao <= v_top
                  ORDER BY k.posicao) t), '[]'::jsonb) END);
END;
$$;


CREATE OR REPLACE FUNCTION hub_motorista_campanhas()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_cnpj text := hub_jwt_motorista_cnpj();
BEGIN
    IF v_cnpj IS NULL THEN RETURN '[]'::jsonb; END IF;

    RETURN COALESCE((
        SELECT jsonb_agg(s.item ORDER BY (s.fechada) , s.data_fim, s.id)
        FROM (
            SELECT DISTINCT ON (c.id) c.id, c.data_fim, (c.fechada_em IS NOT NULL) AS fechada,
                jsonb_build_object(
                    'id', c.id, 'nome', c.nome, 'tipo', c.tipo, 'situacao', hub_campanha_situacao(c),
                    'dataInicio', c.data_inicio, 'dataFim', c.data_fim,
                    -- 0141: do Top N para baixo a posicao nao sai; o app mostra "fora dos N primeiros"
                    'minhaPosicao', CASE WHEN r.posicao > hub_campanha_app_top_n() THEN NULL ELSE r.posicao END,
                    'foraDoTop', COALESCE(r.situacao = 'classificado' AND r.posicao > hub_campanha_app_top_n(), false),
                    'topN', hub_campanha_app_top_n(),
                    'minhaSituacao', r.situacao,
                    'naZonaPremio', COALESCE(r.posicao IS NOT NULL AND EXISTS (
                        SELECT 1 FROM "CampanhaPremio" p WHERE p.campanha_id = c.id AND r.posicao BETWEEN p.posicao_de AND p.posicao_ate), false)
                ) AS item
            FROM "ContaMotorista" cm
            JOIN "Entregador" e ON e.motorista_id = cm.id
            JOIN "Campanha" c ON c.id_empresa = e.id_empresa AND c.lancada_em IS NOT NULL
            LEFT JOIN "CampanhaRanking" r ON r.campanha_id = c.id AND r.entregador_id = e.id
            WHERE cm.cnpj_prestador = v_cnpj
              AND hub_campanha_visivel(c, e.id)
            ORDER BY c.id, e.id
        ) s
    ), '[]'::jsonb);
END;
$$;
