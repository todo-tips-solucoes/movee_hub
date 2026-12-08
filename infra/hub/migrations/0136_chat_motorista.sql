-- 0136 — Chat do motorista (Chat Externo do CMV): fila de contatos, dedupe do webhook, config de setores/saudacao.
--
-- Spec: docs/specs/chat-motorista/ (data-model.md e fonte destas definicoes). Plano: docs/plans/chat-motorista/PLANO.md.
-- Aditiva e idempotente (IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS). O registro em "SchemaMigration"
-- e feito pelo migrate.sh.
--
-- A decisao 3 do PLANO (2026-12-07) revoga, so para o processamento de contatos do CMV, a regra 'o CPF NUNCA sai por API' da 0085 (linha 22).
-- O CPF so sai por hub_cmv_contato_reivindicar, so com a claim do worker (hub_jwt_cmv_sync_worker), e nunca e gravado
-- nas tabelas novas (a outbox guarda so o boolean cpf_pendente).
--
-- Toda tabela nova: RLS ligada, NENHUMA policy, REVOKE ALL de PUBLIC/hub_web_anon/authenticated (padrao 0085; o papel anonimo do hub e hub_web_anon, nao ha role anon): so as funcoes
-- SECURITY DEFINER abaixo tocam nelas.
--
-- ROLLBACK: DROP dos 3 gatilhos e das funcoes hub_cmv_*/hub_chat_app_*, DROP das 4 tabelas, DELETE do modulo
-- 'chat_app' (Permissao/PapelPermissao/Modulo); recriar notificacaomotorista_link_chk como na 0127 (sem '/chat'). Nenhum dado de outra feature depende deles.

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Claims dos dois processos internos (padrao hub_jwt_push_worker, 0061)
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_jwt_cmv_sync_worker()
RETURNS boolean
LANGUAGE sql STABLE
AS $$
    SELECT COALESCE((hub_jwt_claims() ->> 'hub_cmv_sync_worker')::boolean, false);
$$;

CREATE OR REPLACE FUNCTION hub_jwt_cmv_webhook()
RETURNS boolean
LANGUAGE sql STABLE
AS $$
    SELECT COALESCE((hub_jwt_claims() ->> 'hub_cmv_webhook')::boolean, false);
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Tabelas
-- ═══════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "ChatAppConfig" (
    id          smallint PRIMARY KEY CHECK (id = 1),
    setor_ids   int[] NOT NULL DEFAULT '{}' CHECK (cardinality(setor_ids) <= 50),
    saudacao    text CHECK (saudacao IS NULL OR char_length(saudacao) BETWEEN 1 AND 1000),
    gravado_em  timestamptz,
    gravado_por text
);
INSERT INTO "ChatAppConfig" (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS "ContaMotoristaCmv" (
    conta_motorista_id   int PRIMARY KEY REFERENCES "ContaMotorista"(id) ON DELETE CASCADE,
    situacao             text NOT NULL
        CHECK (situacao IN ('pendente', 'processando', 'sincronizado', 'erro', 'inelegivel', 'sem_telefone')),
    contato_ref          text CHECK (contato_ref IS NULL OR contato_ref ~ '^[0-9A-Za-z_-]{1,64}$'),
    cpf_pendente         boolean NOT NULL DEFAULT false,
    tentativas           smallint NOT NULL DEFAULT 0,
    proxima_tentativa_em timestamptz NOT NULL DEFAULT now(),
    lease_token          uuid,
    lease_ate            timestamptz,
    reprocessar          boolean NOT NULL DEFAULT false,
    prioridade           smallint NOT NULL DEFAULT 1,
    erro_codigo          text
        CHECK (erro_codigo IS NULL OR erro_codigo IN ('CMV_INDISPONIVEL', 'CREDENCIAL_RECUSADA', 'CMV_RECUSOU', 'CONTATO_SEM_ID')),
    ultimo_push_em       timestamptz,
    solicitado_em        timestamptz NOT NULL DEFAULT now(),
    sincronizado_em      timestamptz
);
CREATE INDEX IF NOT EXISTS idx_contamotoristacmv_fila
    ON "ContaMotoristaCmv" (prioridade DESC, proxima_tentativa_em)
    WHERE situacao IN ('pendente', 'processando');

CREATE TABLE IF NOT EXISTS "CmvSyncControle" (
    id                smallint PRIMARY KEY CHECK (id = 1),
    lease_token       uuid,
    lease_ate         timestamptz,
    webhook_ultimo_em timestamptz,
    push_sem_vinculo  int NOT NULL DEFAULT 0,
    push_ambiguo      int NOT NULL DEFAULT 0,
    alerta_erro_em    timestamptz,
    alerta_erro_qtd   int NOT NULL DEFAULT 0,
    alerta_webhook_em timestamptz
);
INSERT INTO "CmvSyncControle" (id) VALUES (1) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS "CmvWebhookEvento" (
    evento_id  text PRIMARY KEY CHECK (char_length(evento_id) BETWEEN 1 AND 100),
    recebido_em timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['ChatAppConfig', 'ContaMotoristaCmv', 'CmvSyncControle', 'CmvWebhookEvento'] LOOP
        EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, hub_web_anon, authenticated', t);
    END LOOP;
END $$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. Fila de contatos: enfileirar + gatilhos
-- ═══════════════════════════════════════════════════════════════════════

-- Interna (sem GRANT): chamada pelos gatilhos e pela carga. Se a conta esta processando, so marca reprocessar.
CREATE OR REPLACE FUNCTION hub_cmv_contato_enfileirar(p_conta_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_conta_id IS NULL THEN
        RETURN;
    END IF;
    INSERT INTO "ContaMotoristaCmv" AS f (conta_motorista_id, situacao, prioridade)
    VALUES (p_conta_id, 'pendente', 1)
    ON CONFLICT (conta_motorista_id) DO UPDATE
       SET reprocessar          = (f.situacao = 'processando'),
           situacao             = CASE WHEN f.situacao = 'processando' THEN f.situacao ELSE 'pendente' END,
           prioridade           = CASE WHEN f.situacao = 'processando' THEN f.prioridade ELSE 1 END,
           tentativas           = CASE WHEN f.situacao = 'processando' THEN f.tentativas ELSE 0 END,
           proxima_tentativa_em = CASE WHEN f.situacao = 'processando' THEN f.proxima_tentativa_em ELSE now() END,
           solicitado_em        = CASE WHEN f.situacao = 'processando' THEN f.solicitado_em ELSE now() END,
           erro_codigo          = CASE WHEN f.situacao = 'processando' THEN f.erro_codigo ELSE NULL END,
           lease_token          = CASE WHEN f.situacao = 'processando' THEN f.lease_token ELSE NULL END,
           lease_ate            = CASE WHEN f.situacao = 'processando' THEN f.lease_ate ELSE NULL END;
END;
$$;
REVOKE ALL ON FUNCTION hub_cmv_contato_enfileirar(int) FROM PUBLIC;

-- Gatilhos AFTER (nunca alteram a linha de origem; nao conflitam com os BEFORE da 0123). SECURITY DEFINER porque o
-- invocador (authenticated) nao tem acesso as tabelas novas.
CREATE OR REPLACE FUNCTION hub_cmv_trg_conta()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT'
       OR NEW.nome IS DISTINCT FROM OLD.nome
       OR NEW.telefone IS DISTINCT FROM OLD.telefone
       OR NEW.ativo IS DISTINCT FROM OLD.ativo THEN
        PERFORM hub_cmv_contato_enfileirar(NEW.id);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hub_cmv_trg_conta() FROM PUBLIC;

CREATE OR REPLACE FUNCTION hub_cmv_trg_documento()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF TG_OP = 'INSERT' OR NEW.cpf IS DISTINCT FROM OLD.cpf THEN
        PERFORM hub_cmv_contato_enfileirar(e.motorista_id) FROM "Entregador" e WHERE e.id = NEW.entregador_id;
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hub_cmv_trg_documento() FROM PUBLIC;

CREATE OR REPLACE FUNCTION hub_cmv_trg_entregador()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.motorista_id IS NOT NULL
       AND (TG_OP = 'INSERT' OR NEW.motorista_id IS DISTINCT FROM OLD.motorista_id) THEN
        PERFORM hub_cmv_contato_enfileirar(NEW.motorista_id);
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hub_cmv_trg_entregador() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_cmv_conta_ins ON "ContaMotorista";
CREATE TRIGGER trg_cmv_conta_ins AFTER INSERT ON "ContaMotorista"
    FOR EACH ROW EXECUTE FUNCTION hub_cmv_trg_conta();
DROP TRIGGER IF EXISTS trg_cmv_conta_upd ON "ContaMotorista";
CREATE TRIGGER trg_cmv_conta_upd AFTER UPDATE OF nome, telefone, ativo ON "ContaMotorista"
    FOR EACH ROW EXECUTE FUNCTION hub_cmv_trg_conta();
DROP TRIGGER IF EXISTS trg_cmv_documento ON "EntregadorDocumento";
CREATE TRIGGER trg_cmv_documento AFTER INSERT OR UPDATE OF cpf ON "EntregadorDocumento"
    FOR EACH ROW EXECUTE FUNCTION hub_cmv_trg_documento();
DROP TRIGGER IF EXISTS trg_cmv_entregador ON "Entregador";
CREATE TRIGGER trg_cmv_entregador AFTER INSERT OR UPDATE OF motorista_id ON "Entregador"
    FOR EACH ROW EXECUTE FUNCTION hub_cmv_trg_entregador();

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Worker: reivindicar / registrar / carga / saude / alerta / expurgo
-- ═══════════════════════════════════════════════════════════════════════

-- Unica funcao que entrega CPF (decisao 3 do PLANO). Toma o lease de ciclo (120 s); o mesmo token continua o ciclo.
CREATE OR REPLACE FUNCTION hub_cmv_contato_reivindicar(p_lease uuid, p_limite int)
RETURNS TABLE (conta_motorista_id int, nome text, telefone text, cpf text, contato_ref text)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    r     record;
    v_cpf text;
BEGIN
    IF NOT hub_jwt_cmv_sync_worker() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF; -- guarda:G-CPF-CLAIM
    IF p_lease IS NULL THEN RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023'; END IF;

    UPDATE "CmvSyncControle"
       SET lease_token = p_lease, lease_ate = now() + interval '120 seconds'
     WHERE id = 1 AND (lease_ate IS NULL OR lease_ate < now() OR lease_token = p_lease);
    IF NOT FOUND THEN
        RETURN;
    END IF;

    FOR r IN
        SELECT f.conta_motorista_id AS id, cm.nome, cm.telefone, cm.ativo, cm.cnpj_prestador, f.contato_ref
          FROM "ContaMotoristaCmv" f
          JOIN "ContaMotorista" cm ON cm.id = f.conta_motorista_id
         WHERE (f.situacao = 'pendente' AND f.proxima_tentativa_em <= now())
            OR (f.situacao = 'processando' AND f.lease_ate < now())
         ORDER BY f.prioridade DESC, f.proxima_tentativa_em
         LIMIT least(GREATEST(COALESCE(p_limite, 0), 0), 50)
           FOR UPDATE OF f SKIP LOCKED
    LOOP
        IF NOT hub_cnpj_do_grupo_movee(r.cnpj_prestador) THEN -- guarda:G-GRUPO
            UPDATE "ContaMotoristaCmv" SET situacao = 'inelegivel', lease_token = NULL, lease_ate = NULL
             WHERE conta_motorista_id = r.id;
        ELSIF NOT r.ativo THEN
            UPDATE "ContaMotoristaCmv" SET situacao = 'inelegivel', lease_token = NULL, lease_ate = NULL
             WHERE conta_motorista_id = r.id;
        ELSIF r.telefone IS NULL THEN
            UPDATE "ContaMotoristaCmv" SET situacao = 'sem_telefone', lease_token = NULL, lease_ate = NULL
             WHERE conta_motorista_id = r.id;
        ELSE
            SELECT ed.cpf INTO v_cpf
              FROM (SELECT e.id FROM "Entregador" e WHERE e.motorista_id = r.id AND e.ativo ORDER BY e.id LIMIT 1) en
              JOIN "EntregadorDocumento" ed ON ed.entregador_id = en.id;
            UPDATE "ContaMotoristaCmv"
               SET situacao = 'processando', lease_token = p_lease, lease_ate = now() + interval '120 seconds'
             WHERE conta_motorista_id = r.id;
            conta_motorista_id := r.id; nome := r.nome; telefone := r.telefone; cpf := v_cpf; contato_ref := r.contato_ref;
            RETURN NEXT;
        END IF;
    END LOOP;
END;
$$;

-- p_situacao: 'sincronizado' | 'falha'. So grava se o lease da linha bate.
CREATE OR REPLACE FUNCTION hub_cmv_contato_registrar(
    p_conta_id int, p_lease uuid, p_situacao text, p_contato_ref text, p_cpf_pendente boolean, p_erro_codigo text
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    f "ContaMotoristaCmv";
    v_n int;
BEGIN
    IF NOT hub_jwt_cmv_sync_worker() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF;
    IF p_situacao NOT IN ('sincronizado', 'falha') THEN RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023'; END IF;

    SELECT * INTO f FROM "ContaMotoristaCmv"
     WHERE conta_motorista_id = p_conta_id AND situacao = 'processando' AND lease_token = p_lease
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;

    IF p_situacao = 'sincronizado' THEN
        UPDATE "ContaMotoristaCmv"
           SET situacao = CASE WHEN f.reprocessar THEN 'pendente' ELSE 'sincronizado' END,
               contato_ref = COALESCE(p_contato_ref, contato_ref), cpf_pendente = COALESCE(p_cpf_pendente, false),
               tentativas = 0, erro_codigo = NULL, sincronizado_em = now(), proxima_tentativa_em = now(),
               reprocessar = false, lease_token = NULL, lease_ate = NULL
         WHERE conta_motorista_id = p_conta_id;
    ELSE
        v_n := f.tentativas + 1;
        UPDATE "ContaMotoristaCmv"
           SET tentativas = v_n, erro_codigo = p_erro_codigo,
               contato_ref = COALESCE(p_contato_ref, contato_ref),
               situacao = CASE WHEN f.reprocessar THEN 'pendente'
                               WHEN v_n >= 8 OR p_erro_codigo = 'CONTATO_SEM_ID' THEN 'erro'
                               ELSE 'pendente' END,
               proxima_tentativa_em = CASE WHEN f.reprocessar THEN now()
                               ELSE now() + make_interval(secs => least(30 * power(2, v_n - 1), 3600)) END,
               reprocessar = false, lease_token = NULL, lease_ate = NULL
         WHERE conta_motorista_id = p_conta_id;
    END IF;
END;
$$;

-- Interna (sem GRANT; operador via psql, parada P6). Nao rebaixa nem reabre quem ja tem linha.
CREATE OR REPLACE FUNCTION hub_cmv_contato_carga_inicial()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_n int;
BEGIN
    INSERT INTO "ContaMotoristaCmv" (conta_motorista_id, situacao, prioridade)
    SELECT cm.id, 'pendente', 0 FROM "ContaMotorista" cm
    ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION hub_cmv_contato_carga_inicial() FROM PUBLIC;

-- So numeros e carimbos: nenhuma coluna de nome/CPF/telefone/CNPJ.
CREATE OR REPLACE FUNCTION hub_cmv_saude()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v jsonb;
BEGIN
    IF NOT (hub_jwt_cmv_sync_worker() OR hub_adiantamento_tem_permissao('chat_app.configurar')) THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    SELECT jsonb_build_object(
        'pendentes',           count(*) FILTER (WHERE f.situacao IN ('pendente', 'processando')),
        'comErro',             count(*) FILTER (WHERE f.situacao = 'erro'),
        'semTelefone',         count(*) FILTER (WHERE f.situacao = 'sem_telefone'),
        'cpfPendente',         count(*) FILTER (WHERE f.cpf_pendente),
        'sincronizados',       count(*) FILTER (WHERE f.situacao = 'sincronizado'),
        'pedidoMaisAntigoEm',  min(f.solicitado_em) FILTER (WHERE f.situacao IN ('pendente', 'processando'))
    ) INTO v FROM "ContaMotoristaCmv" f;
    RETURN v || (SELECT jsonb_build_object(
        'webhookUltimoEm',  c.webhook_ultimo_em,
        'pushSemVinculo',   c.push_sem_vinculo,
        'pushAmbiguo',      c.push_ambiguo,
        'alertaErroEm',     c.alerta_erro_em,
        'alertaErroQtd',    c.alerta_erro_qtd,
        'alertaWebhookEm',  c.alerta_webhook_em)
      FROM "CmvSyncControle" c WHERE c.id = 1);
END;
$$;

-- Carimba o alerta enviado (so com o lease do ciclo). p_motivo: 'erro' | 'webhook'.
CREATE OR REPLACE FUNCTION hub_cmv_alerta_registrar(p_lease uuid, p_motivo text, p_com_erro int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_jwt_cmv_sync_worker() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF;
    IF p_motivo NOT IN ('erro', 'webhook') THEN RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023'; END IF;
    UPDATE "CmvSyncControle"
       SET alerta_erro_em = CASE WHEN p_motivo = 'erro' THEN now() ELSE alerta_erro_em END,
           alerta_erro_qtd = CASE WHEN p_motivo = 'erro' THEN GREATEST(COALESCE(p_com_erro, 0), 0) ELSE alerta_erro_qtd END,
           alerta_webhook_em = CASE WHEN p_motivo = 'webhook' THEN now() ELSE alerta_webhook_em END
     WHERE id = 1 AND lease_token = p_lease;
END;
$$;

CREATE OR REPLACE FUNCTION hub_cmv_expurgar()
RETURNS int
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE v_n int;
BEGIN
    IF NOT hub_jwt_cmv_sync_worker() THEN RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501'; END IF;
    DELETE FROM "CmvWebhookEvento" WHERE recebido_em < now() - interval '7 days';
    GET DIAGNOSTICS v_n = ROW_COUNT;
    RETURN v_n;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 5. Webhook: dedupe por eventoId + push "Nova resposta no chat"
-- ═══════════════════════════════════════════════════════════════════════

-- D1: o push do chat leva o motorista a '/chat' (app redireciona ao Chat Externo). Recria a allowlist da 0127 + '/chat'.
ALTER TABLE "NotificacaoMotorista" DROP CONSTRAINT IF EXISTS notificacaomotorista_link_chk;
ALTER TABLE "NotificacaoMotorista" ADD CONSTRAINT notificacaomotorista_link_chk CHECK (
    link IS NULL
    OR link IN ('/adiantamento', '/conta-bancaria', '/repasse', '/chat')
    OR link ~ '^/adiantamento/[0-9]+$'
    OR link ~ '^/avisos/[0-9]+$'
    OR link ~ '^/campanhas/[0-9]+$'
);

-- Retorna: repetido | registrado | sem_vinculo | ambiguo | cooldown | push.
CREATE OR REPLACE FUNCTION hub_cmv_webhook_registrar(p_evento_id text, p_telefones text[], p_push boolean)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
    v_n       int;
    v_conta   int;
    v_ent     int;
    v_empresa int;
    v_cnpj    text;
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

    SELECT e.id, e.id_empresa, cm.cnpj_prestador INTO v_ent, v_empresa, v_cnpj
      FROM "ContaMotorista" cm JOIN "Entregador" e ON e.motorista_id = cm.id AND e.ativo
     WHERE cm.id = v_conta ORDER BY e.id LIMIT 1;
    IF v_ent IS NULL THEN
        UPDATE "CmvSyncControle" SET push_sem_vinculo = push_sem_vinculo + 1 WHERE id = 1;
        RETURN 'sem_vinculo';
    END IF;

    -- cooldown atomico de 2 min; conta ainda sem linha na outbox entra como carga (prioridade 0)
    INSERT INTO "ContaMotoristaCmv" (conta_motorista_id, situacao, prioridade)
    VALUES (v_conta, 'pendente', 0) ON CONFLICT DO NOTHING;
    UPDATE "ContaMotoristaCmv" SET ultimo_push_em = now()
     WHERE conta_motorista_id = v_conta AND (ultimo_push_em IS NULL OR ultimo_push_em <= now() - interval '2 minutes');
    IF NOT FOUND THEN
        RETURN 'cooldown';
    END IF;

    PERFORM hub_notificacao_enfileirar(
        v_empresa, 'individual', ARRAY[v_ent], ARRAY[v_cnpj], 'sistema',
        'Nova resposta no chat',
        'A equipe da Movee respondeu. Abra o chat para ver.',
        '/chat');
    RETURN 'push';
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 6. Tela do hub: configuracao de setores e saudacao
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_app_config()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_adiantamento_tem_permissao('chat_app.configurar') THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    RETURN (SELECT jsonb_build_object('setorIds', to_jsonb(c.setor_ids), 'saudacao', c.saudacao, 'gravadoEm', c.gravado_em)
              FROM "ChatAppConfig" c WHERE c.id = 1);
END;
$$;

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
       OR p_saudacao IS NULL OR char_length(btrim(p_saudacao)) NOT BETWEEN 1 AND 1000 THEN
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023';
    END IF;

    SELECT jsonb_build_object('setorIds', to_jsonb(c.setor_ids), 'saudacao', c.saudacao) INTO v_antes
      FROM "ChatAppConfig" c WHERE c.id = 1 FOR UPDATE;

    UPDATE "ChatAppConfig"
       SET setor_ids = p_setor_ids, saudacao = btrim(p_saudacao), gravado_em = now(),
           gravado_por = hub_jwt_claims() ->> 'sub'
     WHERE id = 1;

    RETURN jsonb_build_object('antes', v_antes,
                              'depois', jsonb_build_object('setorIds', to_jsonb(p_setor_ids), 'saudacao', btrim(p_saudacao)));
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 7. GRANT / REVOKE (a claim ou a permissao e conferida dentro de cada funcao)
-- ═══════════════════════════════════════════════════════════════════════

REVOKE ALL ON FUNCTION hub_cmv_contato_reivindicar(uuid, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_contato_registrar(int, uuid, text, text, boolean, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_saude() FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_alerta_registrar(uuid, text, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_expurgar() FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_cmv_webhook_registrar(text, text[], boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_app_config() FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_app_config_salvar(int[], text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION hub_cmv_contato_reivindicar(uuid, int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_contato_registrar(int, uuid, text, text, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_saude() TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_alerta_registrar(uuid, text, int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_expurgar() TO authenticated;
GRANT EXECUTE ON FUNCTION hub_cmv_webhook_registrar(text, text[], boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_app_config() TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_app_config_salvar(int[], text) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 8. RBAC: modulo, permissao, papel (padrao 0127). NAO habilita ModuloEntidade (parada do operador).
-- ═══════════════════════════════════════════════════════════════════════

INSERT INTO "Modulo" (codigo, nome, ordem) VALUES ('chat_app', 'Chat do app', 55)
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO "Permissao" (codigo, modulo_id)
SELECT 'chat_app.configurar', m.id FROM "Modulo" m WHERE m.codigo = 'chat_app'
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO "PapelPermissao" (papel_id, permissao_id)
SELECT p.id, perm.id
FROM "Papel" p CROSS JOIN "Permissao" perm
WHERE p.nome = 'admin_entidade' AND perm.codigo = 'chat_app.configurar'
ON CONFLICT DO NOTHING;
