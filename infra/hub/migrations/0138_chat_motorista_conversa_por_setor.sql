-- 0138 — Chat do motorista V2: UMA conversa do Chat Externo por (motorista, setor), enderecada pelo hub.
--
-- Plano: docs/plans/chat-motorista/PLANO-V2-IDENTIDADE-SETORES-CSS.md (Ondas 2-4). Aditiva e idempotente.
-- O registro em "SchemaMigration" e feito pelo migrate.sh. NAO edita a 0136: o que muda nela
-- (hub_cmv_webhook_registrar, notificacaomotorista_link_chk) e recriado AQUI.
--
-- Seguranca:
--  * "ChatMotoristaConversa" guarda o canal (c, h). O `h` e CREDENCIAL AO PORTADOR da conversa: RLS ligada,
--    NENHUMA policy, REVOKE ALL (padrao 0136); so as funcoes SECURITY DEFINER abaixo tocam nela e so
--    hub_chat_conversa_abrir o devolve, ao proprio dono (claim motorista_cnpj, gerada do cookie). Nenhuma view.
--  * Identidade: SEMPRE hub_jwt_motorista_cnpj() (claim do backend a partir da sessao); nunca parametro.
--  * Elegibilidade (unica, em hub_chat_motorista_conta_elegivel): conta ativa + grupo Movee + modulo chat_app ligado
--    na empresa de algum Entregador ativo dela. Sem isso: CHAT_INDISPONIVEL.
--  * hub_chat_conversa_abrir entrega nome/telefone/CPF do PROPRIO motorista ao backend (para abrir a conversa no CMV
--    com "Nome — CPF ..."): extensao da decisao 3 do PLANO (CPF so para o CMV) restrita a propria conta.
--
-- ROLLBACK: DROP das funcoes hub_chat_conversa_* (inclui _fixado) / hub_chat_motorista_*; DROP TABLE "ChatMotoristaConversa";
--           recriar hub_cmv_webhook_registrar(text,text[],boolean) e o CHECK como na 0136 (aplicar o corpo da 0136).

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Tabela
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "ChatMotoristaConversa" (
    id                 bigserial PRIMARY KEY,
    conta_motorista_id int  NOT NULL REFERENCES "ContaMotorista"(id) ON DELETE CASCADE,
    setor_id           int  NOT NULL CHECK (setor_id > 0),
    canal_c            text,
    canal_h            text,          -- CREDENCIAL: nunca em log, view ou resposta que nao seja ao dono
    ticket_id          bigint,
    setor_fixado       boolean NOT NULL DEFAULT false, -- setor ja fixado no ticket do CMV; false = o proximo abrir re-tenta
    nao_lidas          int  NOT NULL DEFAULT 0 CHECK (nao_lidas BETWEEN 0 AND 999),
    reservado_ate      timestamptz,   -- linha "pendente" (canal ainda nao aberto no CMV): reserva de 45 s
    ultimo_evento_em   timestamptz,   -- ultima resposta do agente (webhook)
    ultimo_push_em     timestamptz,   -- cooldown do push, por conversa
    criado_em          timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chatmotoristaconversa_conta_setor_uniq UNIQUE (conta_motorista_id, setor_id),
    CONSTRAINT chatmotoristaconversa_canal_c_chk CHECK (canal_c IS NULL OR canal_c ~ '^[0-9A-Za-z_-]{1,64}$'),
    CONSTRAINT chatmotoristaconversa_canal_h_chk CHECK (canal_h IS NULL OR canal_h ~ '^[0-9A-Za-z]{16,64}$'),
    CONSTRAINT chatmotoristaconversa_ticket_chk CHECK (ticket_id IS NULL OR ticket_id > 0),
    -- canal (c,h) nasce junto, logo apos abrir no CMV; o ticket vem depois (hub_chat_conversa_fixado). Ticket sem canal: nunca.
    CONSTRAINT chatmotoristaconversa_pronta_chk CHECK (
        (canal_c IS NULL) = (canal_h IS NULL) AND (ticket_id IS NULL OR canal_c IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_chatmotoristaconversa_ticket
    ON "ChatMotoristaConversa" (ticket_id) WHERE ticket_id IS NOT NULL;

ALTER TABLE "ChatMotoristaConversa" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON "ChatMotoristaConversa" FROM PUBLIC, hub_web_anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Elegibilidade (interna, sem GRANT) e RPCs do motorista
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_motorista_conta_elegivel()
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_cnpj text := hub_jwt_motorista_cnpj();
    v_id   int;
BEGIN
    IF v_cnpj IS NOT NULL THEN
        SELECT cm.id INTO v_id
          FROM "ContaMotorista" cm
         WHERE cm.cnpj_prestador = v_cnpj AND cm.ativo
           AND hub_cnpj_do_grupo_movee(cm.cnpj_prestador)
           AND EXISTS (SELECT 1
                         FROM "Entregador" e
                         JOIN "ModuloEntidade" me ON me.empresa_id = e.id_empresa AND me.ativo
                         JOIN "Modulo" m ON m.id = me.modulo_id AND m.codigo = 'chat_app'
                        WHERE e.motorista_id = cm.id AND e.ativo);
    END IF;
    IF v_id IS NULL THEN
        RAISE EXCEPTION 'CHAT_INDISPONIVEL' USING ERRCODE = '42501';
    END IF;
    RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION hub_chat_motorista_conta_elegivel() FROM PUBLIC;

-- Setores configurados + nao lidas da conta. Sem canal, sem hash.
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
                               WHERE v.conta_motorista_id = v_conta AND v.nao_lidas > 0), '{}'::jsonb));
END;
$$;

-- Abre (ou retoma) a conversa do setor. Retorno:
--   {estado:'pronta', c, h, fixar}           ja existe: zera nao lidas e devolve o canal; fixar=true -> o backend
--                                            ainda deve fixar o setor no ticket e chamar _fixado (retentavel)
--   {estado:'ocupada'}                       outra requisicao esta abrindo (reserva viva)
--   {estado:'reservada', nome, telefone, cpf} esta requisicao deve abrir no CMV e chamar _registrar (ou _liberar)
-- So a CRIACAO exige setor na config: conversa ja existente do proprio motorista abre mesmo com o setor retirado.
-- O advisory lock serializa a DECISAO por conta x setor (duas abas nao abrem duas conversas).
CREATE OR REPLACE FUNCTION hub_chat_conversa_abrir(p_setor_id int)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_conta int := hub_chat_motorista_conta_elegivel();
    r       "ChatMotoristaConversa";
    v       record;
BEGIN
    IF p_setor_id IS NULL OR p_setor_id <= 0 THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtextextended('chat_conversa:' || v_conta || ':' || p_setor_id, 0));

    SELECT * INTO r FROM "ChatMotoristaConversa" WHERE conta_motorista_id = v_conta AND setor_id = p_setor_id;
    IF FOUND AND r.canal_h IS NOT NULL THEN
        UPDATE "ChatMotoristaConversa" SET nao_lidas = 0 WHERE id = r.id;
        RETURN jsonb_build_object('estado', 'pronta', 'c', r.canal_c, 'h', r.canal_h, 'fixar', NOT r.setor_fixado);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ChatAppConfig" c WHERE c.id = 1 AND p_setor_id = ANY (c.setor_ids)) THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;
    IF FOUND AND r.reservado_ate > now() THEN
        RETURN jsonb_build_object('estado', 'ocupada');
    END IF;

    INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, reservado_ate)
    VALUES (v_conta, p_setor_id, now() + interval '45 seconds')
    ON CONFLICT (conta_motorista_id, setor_id) DO UPDATE SET reservado_ate = EXCLUDED.reservado_ate;

    SELECT cm.nome, cm.telefone,
           (SELECT ed.cpf
              FROM (SELECT e.id FROM "Entregador" e WHERE e.motorista_id = cm.id AND e.ativo ORDER BY e.id LIMIT 1) en
              JOIN "EntregadorDocumento" ed ON ed.entregador_id = en.id) AS cpf
      INTO v
      FROM "ContaMotorista" cm WHERE cm.id = v_conta;
    RETURN jsonb_build_object('estado', 'reservada', 'nome', v.nome, 'telefone', v.telefone, 'cpf', v.cpf);
END;
$$;

-- Fecha a reserva com o canal aberto (p_ticket_id pode ser NULL: o canal ja e valido e nao se perde se a leitura do
-- ticket/fixacao do setor falhar depois; hub_chat_conversa_fixado completa). RESERVA_PERDIDA = outra requisicao ja registrou (o backend le o vencedor).
CREATE OR REPLACE FUNCTION hub_chat_conversa_registrar(p_setor_id int, p_c text, p_h text, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_conta int := hub_chat_motorista_conta_elegivel();
BEGIN
    UPDATE "ChatMotoristaConversa"
       SET canal_c = p_c, canal_h = p_h, ticket_id = p_ticket_id, reservado_ate = NULL, nao_lidas = 0
     WHERE conta_motorista_id = v_conta AND setor_id = p_setor_id AND canal_h IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Fecha o ciclo da conversa aberta: ticket conhecido e setor fixado no CMV. Idempotente (o backend re-tenta enquanto
-- 'fixar' vier true). Ticket de outra conversa -> indice unico.
CREATE OR REPLACE FUNCTION hub_chat_conversa_fixado(p_setor_id int, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_conta int := hub_chat_motorista_conta_elegivel();
BEGIN
    UPDATE "ChatMotoristaConversa" SET ticket_id = p_ticket_id, setor_fixado = true
     WHERE conta_motorista_id = v_conta AND setor_id = p_setor_id AND canal_h IS NOT NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Desiste da reserva (falha no CMV): a proxima tentativa nao espera os 45 s.
CREATE OR REPLACE FUNCTION hub_chat_conversa_liberar(p_setor_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_conta int := hub_chat_motorista_conta_elegivel();
BEGIN
    DELETE FROM "ChatMotoristaConversa"
     WHERE conta_motorista_id = v_conta AND setor_id = p_setor_id AND canal_h IS NULL;
END;
$$;

-- Webhook: de qual conversa e este ticket? (reabertura -> re-fixar o setor). Sem hash.
CREATE OR REPLACE FUNCTION hub_chat_conversa_por_ticket(p_ticket_id bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_jwt_cmv_webhook() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF;
    RETURN (SELECT jsonb_build_object('contaId', v.conta_motorista_id, 'setorId', v.setor_id)
              FROM "ChatMotoristaConversa" v WHERE v.ticket_id = p_ticket_id);
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. Allowlist de links: '/chat?setor=<n>' (so isso alem do '/chat' da 0136)
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE "NotificacaoMotorista" DROP CONSTRAINT IF EXISTS notificacaomotorista_link_chk;
ALTER TABLE "NotificacaoMotorista" ADD CONSTRAINT notificacaomotorista_link_chk CHECK (
    link IS NULL
    OR link IN ('/adiantamento', '/conta-bancaria', '/repasse', '/chat')
    OR link ~ '^/adiantamento/[0-9]+$'
    OR link ~ '^/avisos/[0-9]+$'
    OR link ~ '^/campanhas/[0-9]+$'
    OR link ~ '^/chat\?setor=[0-9]{1,9}$'
);

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Webhook: por chamadoId (conversa conhecida) com fallback por telefone (tickets antigos)
-- ═══════════════════════════════════════════════════════════════════════

-- Assinatura nova (+ p_chamado_id, p_setores): a antiga sai; chamadas de 3 argumentos seguem valendo (DEFAULT NULL).
-- p_setores = {"<id>": "<nome do setor no CMV>"} (o backend le do cache de setores) — so para o titulo do push.
-- Retorna: repetido | registrado | sem_vinculo | ambiguo | cooldown | push.
DROP FUNCTION IF EXISTS hub_cmv_webhook_registrar(text, text[], boolean);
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

    -- 1) conversa conhecida pelo ticket: conta + setor certos; conta as nao lidas SEMPRE (antes do cooldown)
    IF p_chamado_id IS NOT NULL THEN
        UPDATE "ChatMotoristaConversa" v
           SET nao_lidas = LEAST(v.nao_lidas + 1, 999), ultimo_evento_em = now()
         WHERE v.ticket_id = p_chamado_id
        RETURNING v.conta_motorista_id, v.setor_id INTO v_conta, v_setor;
    END IF;

    IF v_conta IS NULL THEN
        -- 2) fallback (ticket antigo, sem conversa): pelo telefone, como na 0136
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
        -- cooldown atomico de 2 min POR CONVERSA (setores diferentes nao se silenciam)
        UPDATE "ChatMotoristaConversa" SET ultimo_push_em = now()
         WHERE ticket_id = p_chamado_id AND (ultimo_push_em IS NULL OR ultimo_push_em <= now() - interval '2 minutes');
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
-- 5. GRANT / REVOKE (claim conferida dentro de cada funcao)
-- ═══════════════════════════════════════════════════════════════════════

REVOKE ALL ON FUNCTION hub_chat_motorista_setores() FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_abrir(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_registrar(int, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_liberar(int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_fixado(int, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_por_ticket(bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_webhook_registrar(text, text[], boolean, bigint, jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION hub_chat_motorista_setores() TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_abrir(int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_registrar(int, text, text, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_liberar(int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_fixado(int, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_por_ticket(bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_webhook_registrar(text, text[], boolean, bigint, jsonb) TO authenticated;
