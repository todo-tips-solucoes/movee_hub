-- 0144 — Chat do motorista: UMA conversa (um contato, um ticket no CMV) por conta; o setor vira atributo do ticket.
--
-- Plano: docs/plans/chat-motorista/PLANO-CONTATO-UNICO.md ("Desenho" item 1, "Trava contra atendimento que some" e
-- "Decidido (17/12)"). Forward-only e idempotente. NAO edita a 0138/0143: as RPCs sao RECRIADAS aqui com as MESMAS
-- assinaturas (CREATE OR REPLACE preserva o ACL; os GRANTs da 0138/0143 seguem valendo).
--
-- O que muda:
--  * "ChatMotoristaConversa".arquivada_em: linha fora de uso (nunca apagada). UNIQUE(conta, setor) da 0138 sai; entra
--    UNIQUE(conta) WHERE arquivada_em IS NULL. Dados existentes: por conta fica UMA linha canonica (com canal antes de sem
--    canal; depois ultimo_evento_em mais recente; empate -> maior id); as outras sao arquivadas e as nao lidas delas somam
--    na canonica.
--  * setor_id = setor ATUAL da conversa (intencao do hub / o que o CMV confirmou). Trocar de setor nao cria linha: o
--    backend le o ticket no CMV, decide (lib/chat-conversa-abrir.js decidirTroca) e grava o setor efetivo com _fixado.
--  * Trava e reserva (reservado_ate) POR CONTA, inclusive na troca de setor de uma conversa pronta: duas abas, ou app x
--    hub, nao movem o mesmo ticket ao mesmo tempo (a segunda recebe 'ocupada').
--  * _fixado(p_setor_id, p_ticket_id) passa a significar "grave o setor EFETIVO e o ticket" (mesma assinatura e mesmo
--    sentido que o backend anterior ja usava: ele so chamava _fixado com o setor que acabara de fixar no CMV).
--  * hub_chat_conversa_setor_por_ticket: o webhook grava a troca de setor feita no CMV por gente/fluxo (painel,
--    flowbuilder, ia), senao o proximo refix desfaria a transferencia.
--  * Webhook/push: so a linha ATIVA casa por ticket; ticket de linha arquivada cai no fallback por telefone (0138).
--
-- ROLLBACK (banco forward-only; o rollback do produto e a imagem anterior). LIMITE do backend anterior sobre este esquema
-- (revisao 17/12): ele abre a conversa canonica, mas no toque em setor DIFERENTE do atual a RPC abrir reserva a conta e
-- o backend anterior nunca chama _fixado/_liberar -> a conta fica 'ocupada' ate a reserva vencer (45 s) e o app/hub
-- respondem CONVERSA_EM_ABERTURA. Degrada (espera), nao perde dado. Por isso: deploy do backend LOGO apos esta migration,
-- e rollback so de imagem e aceitavel apenas por pouco tempo. Se for preciso voltar o esquema: DROP INDEX ux_chatmotoristaconversa_conta_ativa;
-- reaplicar a 0143 (corpos por setor) e a 0138 secao 4; recriar a UNIQUE(conta, setor) so depois de tratar as linhas
-- arquivadas que repetem (conta, setor). A coluna arquivada_em pode ficar.

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Coluna, dados existentes e indice unico por conta
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE "ChatMotoristaConversa" ADD COLUMN IF NOT EXISTS arquivada_em timestamptz;

-- migrate.sh aplica com psql -1: a trava vale ate o COMMIT e ninguem abre conversa entre o arquivamento e o indice.
-- (DO: fora de transacao o LOCK solto daria erro; aqui so vale o tempo do bloco, o que basta para reaplicar.)
DO $$ BEGIN LOCK TABLE "ChatMotoristaConversa" IN SHARE ROW EXCLUSIVE MODE; END $$;

WITH ordem AS (
    SELECT id, conta_motorista_id,
           row_number() OVER (PARTITION BY conta_motorista_id
                              ORDER BY (canal_h IS NOT NULL) DESC, ultimo_evento_em DESC NULLS LAST, id DESC) AS n
      FROM "ChatMotoristaConversa"
     WHERE arquivada_em IS NULL
), soma AS (
    SELECT o.conta_motorista_id, sum(v.nao_lidas) AS nl
      FROM ordem o JOIN "ChatMotoristaConversa" v ON v.id = o.id
     WHERE o.n > 1
     GROUP BY o.conta_motorista_id
), canonica AS (
    UPDATE "ChatMotoristaConversa" v
       SET nao_lidas = LEAST(v.nao_lidas + s.nl, 999)
      FROM ordem o JOIN soma s ON s.conta_motorista_id = o.conta_motorista_id
     WHERE v.id = o.id AND o.n = 1
)
UPDATE "ChatMotoristaConversa" v
   SET arquivada_em = now(), nao_lidas = 0, reservado_ate = NULL
  FROM ordem o
 WHERE v.id = o.id AND o.n > 1;

ALTER TABLE "ChatMotoristaConversa" DROP CONSTRAINT IF EXISTS chatmotoristaconversa_conta_setor_uniq;
CREATE UNIQUE INDEX IF NOT EXISTS ux_chatmotoristaconversa_conta_ativa
    ON "ChatMotoristaConversa" (conta_motorista_id) WHERE arquivada_em IS NULL;

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Miolo interno por conta (mesmas assinaturas da 0143; p_setor_id = setor pedido/efetivo)
-- ═══════════════════════════════════════════════════════════════════════

-- Retorno:
--   {estado:'pronta', c, h, ticketId, setorAtualId, fixar, encerrar, validadoEm}
--        ja existe. Se o setor pedido difere do atual (ou o setor ainda nao foi fixado), esta requisicao fica com a
--        reserva da conta e DEVE terminar em _fixado (grava o efetivo e solta) ou _liberar.
--   {estado:'ocupada'}             outra requisicao da mesma conta esta abrindo ou trocando o setor (reserva viva)
--   {estado:'reservada', nome, cpf} conta sem conversa: esta requisicao abre no CMV e chama _registrar (ou _liberar)
-- Setor fora da config: recusado para CRIAR ou para TROCAR; abrir no setor atual vale mesmo com ele retirado.
CREATE OR REPLACE FUNCTION hub_chat_conversa_abrir_conta(p_conta int, p_setor_id int, p_zerar boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    r "ChatMotoristaConversa";
    v record;
BEGIN
    IF p_setor_id IS NULL OR p_setor_id <= 0 THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('chat_conversa:' || p_conta, 0));

    SELECT * INTO r FROM "ChatMotoristaConversa" WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL;
    IF (NOT FOUND OR r.setor_id <> p_setor_id)
       AND NOT EXISTS (SELECT 1 FROM "ChatAppConfig" c WHERE c.id = 1 AND p_setor_id = ANY (c.setor_ids)) THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;
    IF FOUND AND r.reservado_ate > now() THEN
        RETURN jsonb_build_object('estado', 'ocupada');
    END IF;
    IF FOUND AND r.canal_h IS NOT NULL THEN
        UPDATE "ChatMotoristaConversa"
           SET nao_lidas = CASE WHEN p_zerar THEN 0 ELSE nao_lidas END,
               reservado_ate = CASE WHEN r.setor_id <> p_setor_id OR NOT r.setor_fixado
                                    THEN now() + interval '45 seconds' END
         WHERE id = r.id;
        RETURN jsonb_build_object('estado', 'pronta', 'c', r.canal_c, 'h', r.canal_h, 'ticketId', r.ticket_id,
                                  'setorAtualId', r.setor_id,
                                  'fixar', NOT r.setor_fixado, 'encerrar', COALESCE(r.encerrar_ate > now(), false),
                                  'validadoEm', r.validado_em);
    END IF;

    INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, reservado_ate)
    VALUES (p_conta, p_setor_id, now() + interval '45 seconds')
    ON CONFLICT (conta_motorista_id) WHERE arquivada_em IS NULL
    DO UPDATE SET reservado_ate = EXCLUDED.reservado_ate, setor_id = EXCLUDED.setor_id;

    SELECT cm.nome,
           (SELECT ed.cpf
              FROM (SELECT e.id FROM "Entregador" e WHERE e.motorista_id = cm.id AND e.ativo ORDER BY e.id LIMIT 1) en
              JOIN "EntregadorDocumento" ed ON ed.entregador_id = en.id) AS cpf
      INTO v
      FROM "ContaMotorista" cm WHERE cm.id = p_conta;
    RETURN jsonb_build_object('estado', 'reservada', 'nome', v.nome, 'cpf', v.cpf);
END;
$$;

-- Fecha a reserva da conta com o canal aberto (ticket pode ser NULL; _fixado completa). Canal novo: validado e a encerrar (R2).
CREATE OR REPLACE FUNCTION hub_chat_conversa_registrar_conta(p_conta int, p_setor_id int, p_c text, p_h text, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE "ChatMotoristaConversa"
       SET canal_c = p_c, canal_h = p_h, ticket_id = p_ticket_id, reservado_ate = NULL, nao_lidas = 0,
           validado_em = now(), encerrar_ate = now() + interval '10 minutes'
     WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Setor EFETIVO e ticket da conversa da conta, depois da decisao do backend (o CMV acabou de ser lido: conta como
-- validado). Solta a reserva da conta. Idempotente.
CREATE OR REPLACE FUNCTION hub_chat_conversa_fixado_conta(p_conta int, p_setor_id int, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_setor_id IS NULL OR p_setor_id <= 0 THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;
    UPDATE "ChatMotoristaConversa"
       SET setor_id = p_setor_id, ticket_id = p_ticket_id, setor_fixado = true, validado_em = now(), reservado_ate = NULL
     WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h IS NOT NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Desiste: reserva sem canal sai; conversa pronta so solta a reserva da troca de setor.
CREATE OR REPLACE FUNCTION hub_chat_conversa_liberar_conta(p_conta int, p_setor_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    DELETE FROM "ChatMotoristaConversa"
     WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h IS NULL;
    UPDATE "ChatMotoristaConversa" SET reservado_ate = NULL
     WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND reservado_ate IS NOT NULL;
END;
$$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_marcar_conta(p_conta int, p_setor_id int, p_acao text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_acao = 'encerrado' THEN
        UPDATE "ChatMotoristaConversa" SET encerrar_ate = NULL
         WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h IS NOT NULL;
    ELSIF p_acao = 'validado' THEN
        UPDATE "ChatMotoristaConversa" SET validado_em = now()
         WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h IS NOT NULL;
    ELSE
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023';
    END IF;
END;
$$;

-- O CMV nao conhece mais o canal: apaga SO a linha daquele canal (casa pelo h), sob a trava da conta.
CREATE OR REPLACE FUNCTION hub_chat_conversa_descartar_conta(p_conta int, p_setor_id int, p_h text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('chat_conversa:' || p_conta, 0));
    DELETE FROM "ChatMotoristaConversa"
     WHERE conta_motorista_id = p_conta AND arquivada_em IS NULL AND canal_h = p_h;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. App: nao lidas = {setor atual: n} da conversa da conta
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_motorista_setores()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_conta int := hub_chat_motorista_conta_elegivel();
BEGIN
    RETURN jsonb_build_object(
        'setorIds', to_jsonb((SELECT c.setor_ids FROM "ChatAppConfig" c WHERE c.id = 1)),
        'naoLidas', COALESCE((SELECT jsonb_object_agg(v.setor_id::text, v.nao_lidas)
                                FROM "ChatMotoristaConversa" v
                               WHERE v.conta_motorista_id = v_conta AND v.arquivada_em IS NULL AND v.nao_lidas > 0),
                             '{}'::jsonb));
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Webhook: so a linha ativa casa pelo ticket; troca de setor feita no CMV por gente/fluxo
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_conversa_por_ticket(p_ticket_id bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_jwt_cmv_webhook() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF;
    RETURN (SELECT jsonb_build_object('contaId', v.conta_motorista_id, 'setorId', v.setor_id)
              FROM "ChatMotoristaConversa" v WHERE v.ticket_id = p_ticket_id AND v.arquivada_em IS NULL);
END;
$$;

-- Transferencia feita no CMV (origem painel/flowbuilder/ia): o setor atual da conversa passa a ser o do CMV.
-- Ticket desconhecido ou de linha arquivada: nada. Retorna true se gravou.
CREATE OR REPLACE FUNCTION hub_chat_conversa_setor_por_ticket(p_ticket_id bigint, p_setor_id int)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_jwt_cmv_webhook() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF; -- guarda:G-SETOR-WEBHOOK-CLAIM
    IF p_setor_id IS NULL OR p_setor_id <= 0 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023';
    END IF;
    UPDATE "ChatMotoristaConversa" SET setor_id = p_setor_id
     WHERE ticket_id = p_ticket_id AND arquivada_em IS NULL AND setor_id <> p_setor_id;
    RETURN FOUND;
END;
$$;

-- Corpo da 0138 com UMA mudanca: o casamento por ticket ignora linhas arquivadas (caem no fallback por telefone).
CREATE OR REPLACE FUNCTION hub_cmv_webhook_registrar(
    p_evento_id text, p_telefones text[], p_push boolean, p_chamado_id bigint DEFAULT NULL, p_setores jsonb DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_n       int;
    v_conta   int;
    v_setor   int;
    v_ent     int;
    v_empresa int;
    v_cnpj    text;
    v_titulo  text := 'Nova resposta no chat';
    v_link    text := '/chat';
    v_nome    text;
BEGIN
    IF NOT hub_jwt_cmv_webhook() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF; -- guarda:G-WEBHOOK-CLAIM

    UPDATE "CmvSyncControle" SET webhook_ultimo_em = now() WHERE id = 1;

    INSERT INTO "CmvWebhookEvento" (evento_id) VALUES (p_evento_id) ON CONFLICT DO NOTHING; -- guarda:G-IDEMP-WEBHOOK
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n = 0 THEN
        RETURN 'repetido';
    END IF;
    IF NOT COALESCE(p_push, false) THEN
        RETURN 'registrado';
    END IF;

    -- 1) conversa ativa conhecida pelo ticket: conta + setor atual; conta as nao lidas SEMPRE (antes do cooldown)
    IF p_chamado_id IS NOT NULL THEN
        UPDATE "ChatMotoristaConversa" v
           SET nao_lidas = LEAST(v.nao_lidas + 1, 999), ultimo_evento_em = now()
         WHERE v.ticket_id = p_chamado_id AND v.arquivada_em IS NULL
        RETURNING v.conta_motorista_id, v.setor_id INTO v_conta, v_setor;
    END IF;

    IF v_conta IS NULL THEN
        -- 2) fallback (ticket antigo ou arquivado): pelo telefone, como na 0136
        SELECT count(*), min(cm.id) INTO v_n, v_conta
          FROM "ContaMotorista" cm
         WHERE cm.telefone = ANY (COALESCE(p_telefones, '{}')) AND cm.ativo AND hub_cnpj_do_grupo_movee(cm.cnpj_prestador);
        IF v_n = 0 THEN
            UPDATE "CmvSyncControle" SET push_sem_vinculo = push_sem_vinculo + 1 WHERE id = 1;
            RETURN 'sem_vinculo';
        ELSIF v_n > 1 THEN
            UPDATE "CmvSyncControle" SET push_ambiguo = push_ambiguo + 1 WHERE id = 1;
            RETURN 'ambiguo';
        END IF;
    END IF;

    SELECT e.id, e.id_empresa, cm.cnpj_prestador INTO v_ent, v_empresa, v_cnpj
      FROM "ContaMotorista" cm JOIN "Entregador" e ON e.motorista_id = cm.id AND e.ativo
     WHERE cm.id = v_conta ORDER BY e.id LIMIT 1;
    IF v_ent IS NULL THEN
        UPDATE "CmvSyncControle" SET push_sem_vinculo = push_sem_vinculo + 1 WHERE id = 1;
        RETURN 'sem_vinculo';
    END IF;

    IF v_setor IS NOT NULL THEN
        -- cooldown atomico de 2 min POR CONVERSA
        UPDATE "ChatMotoristaConversa" SET ultimo_push_em = now()
         WHERE ticket_id = p_chamado_id AND arquivada_em IS NULL
           AND (ultimo_push_em IS NULL OR ultimo_push_em <= now() - interval '2 minutes');
        v_link := '/chat?setor=' || v_setor;
        IF jsonb_typeof(p_setores) = 'object' THEN
            v_nome := left(btrim(p_setores ->> v_setor::text), 40);
            IF v_nome IS NOT NULL AND v_nome <> '' THEN v_titulo := v_nome || ' respondeu'; END IF;
        END IF;
    ELSE
        -- cooldown atomico de 2 min; conta ainda sem linha na outbox entra como carga (prioridade 0)
        INSERT INTO "ContaMotoristaCmv" (conta_motorista_id, situacao, prioridade)
        VALUES (v_conta, 'pendente', 0) ON CONFLICT DO NOTHING;
        UPDATE "ContaMotoristaCmv" SET ultimo_push_em = now()
         WHERE conta_motorista_id = v_conta AND (ultimo_push_em IS NULL OR ultimo_push_em <= now() - interval '2 minutes');
    END IF;
    IF NOT FOUND THEN
        RETURN 'cooldown';
    END IF;

    PERFORM hub_notificacao_enfileirar(
        v_empresa, 'individual', ARRAY[v_ent], ARRAY[v_cnpj], 'sistema',
        v_titulo,
        'A equipe da Movee respondeu. Abra o chat para ver.',
        v_link);
    RETURN 'push';
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 5. GRANT / REVOKE (so a funcao nova; as recriadas mantem o ACL)
-- ═══════════════════════════════════════════════════════════════════════

REVOKE ALL ON FUNCTION hub_chat_conversa_setor_por_ticket(bigint, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_setor_por_ticket(bigint, int) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- Tela "Chat do app" do hub: deixa de gravar na conexao do CMV (operador 17/12: conexao 161 sem setor de entrada e
-- sem saudacao, configurada so no painel do CMV). p_saudacao NULL = mantem a gravada (o campo saiu da tela).
-- Mesma assinatura: CREATE OR REPLACE preserva o ACL da 0136.
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_app_config_salvar(p_setor_ids int[], p_saudacao text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_antes jsonb;
BEGIN
    IF NOT hub_adiantamento_tem_permissao('chat_app.configurar') THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    IF p_setor_ids IS NULL OR cardinality(p_setor_ids) > 50
       OR EXISTS (SELECT 1 FROM unnest(p_setor_ids) x WHERE x IS NULL OR x <= 0)
       OR (SELECT count(DISTINCT x) FROM unnest(p_setor_ids) x) <> cardinality(p_setor_ids)
       OR (p_saudacao IS NOT NULL AND char_length(btrim(p_saudacao)) NOT BETWEEN 1 AND 1000) THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023';
    END IF;

    SELECT jsonb_build_object('setorIds', to_jsonb(c.setor_ids)) INTO v_antes
      FROM "ChatAppConfig" c WHERE c.id = 1 FOR UPDATE;

    UPDATE "ChatAppConfig"
       SET setor_ids = p_setor_ids, saudacao = COALESCE(btrim(p_saudacao), saudacao), gravado_em = now(),
           gravado_por = hub_jwt_claims() ->> 'sub'
     WHERE id = 1;

    RETURN jsonb_build_object('antes', v_antes, 'depois', jsonb_build_object('setorIds', to_jsonb(p_setor_ids)));
END;
$$;
