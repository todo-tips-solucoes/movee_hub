-- 0143 — Chat do motorista: "Chamar motorista" pelo hub + encerrar a entrada (R2) + canal que o CMV nao conhece (Achado).
--
-- Plano: docs/plans/chat-motorista/PLANO-CHAMAR-MOTORISTA.md (Fase 1, Revisao 16/12 R1-R3, Achado de 16/12).
-- Aditiva e idempotente. NAO edita a 0136/0138: as RPCs do app (0138) sao RECRIADAS aqui como invólucros com a MESMA
-- assinatura (os GRANTs da 0138 seguem valendo; CREATE OR REPLACE preserva o ACL).
--
-- Desenho:
--  * O miolo das RPCs da 0138 sai para funcoes INTERNAS por id de conta (hub_chat_conta_elegivel, hub_chat_conversa_*_conta):
--    REVOKE ALL FROM PUBLIC, sem GRANT. Duas portas chamam o mesmo miolo:
--      - app:    hub_chat_conversa_*(p_setor_id, ...)          identidade = claim motorista_cnpj (cookie)
--      - equipe: hub_chat_equipe_conversa_*(p_conta, p_setor,..) guarda = permissao chat_app.chamar_motorista + empresa
--                ativa no grupo Movee + conta elegivel. NUNCA forja a claim motorista_cnpj.
--  * Mesma trava chat_conversa:<conta>:<setor> e mesma reserva de 45 s nas duas portas: equipe x motorista = 1 entrada no CMV.
--  * Caminho da equipe NAO zera nao_lidas (quem zera e o motorista ao abrir); estado 'pronta' devolve ticketId.
--  * R1: a entrada no Chat Externo passa a ser SEMPRE sem telefone -> 'reservada' nao devolve mais telefone (so nome e CPF,
--    para o nome "Nome — CPF ..." do contato no CMV). Elegibilidade nunca exigiu telefone (0138) e continua sem exigir.
--  * R2: entrada nova nasce com encerrar_ate = now()+10 min; o backend encerra o ticket (POST /api/messages/finish) e marca
--    'encerrado'. Falha ao encerrar -> o proximo abrir dentro da janela re-tenta. Depois da janela NAO re-tenta: o motorista
--    pode ja ter escrito, e encerrar tiraria a conversa dele da fila "Aguardando".
--  * Achado: validado_em (ultima vez que o CMV confirmou o canal). 'pronta' devolve validadoEm; o backend revalida com
--    lerConfigCanal quando velho e, se o CMV nao conhece mais o canal, chama _descartar (apaga SO aquele canal: casa por h,
--    nunca apaga um canal novo registrado por outra requisicao) e abre de novo.
--
-- ROLLBACK: reaplicar os corpos de hub_chat_motorista_conta_elegivel/hub_chat_conversa_{abrir,registrar,fixado,liberar} da
--   0138; DROP das funcoes novas (hub_chat_conta_elegivel, hub_chat_conversa_*_conta, hub_chat_conversa_{marcar,descartar},
--   hub_chat_equipe_*); DELETE do PapelPermissao/Permissao 'chat_app.chamar_motorista'. As colunas novas podem ficar.

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Colunas (nulas = comportamento antigo: nada a encerrar; canal nunca validado -> valida no proximo abrir)
-- ═══════════════════════════════════════════════════════════════════════

ALTER TABLE "ChatMotoristaConversa" ADD COLUMN IF NOT EXISTS encerrar_ate timestamptz; -- R2: re-tentar encerrar ate aqui
ALTER TABLE "ChatMotoristaConversa" ADD COLUMN IF NOT EXISTS validado_em  timestamptz; -- Achado: CMV confirmou o canal

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Miolo interno por id de conta (sem GRANT)
-- ═══════════════════════════════════════════════════════════════════════

-- Conta ativa + grupo Movee + modulo chat_app ligado na empresa de algum Entregador ativo dela. Sem isso: CHAT_INDISPONIVEL.
CREATE OR REPLACE FUNCTION hub_chat_conta_elegivel(p_conta int)
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id int;
BEGIN
    SELECT cm.id INTO v_id
      FROM "ContaMotorista" cm
     WHERE cm.id = p_conta AND cm.ativo
       AND hub_cnpj_do_grupo_movee(cm.cnpj_prestador)
       AND EXISTS (SELECT 1
                     FROM "Entregador" e
                     JOIN "ModuloEntidade" me ON me.empresa_id = e.id_empresa AND me.ativo
                     JOIN "Modulo" m ON m.id = me.modulo_id AND m.codigo = 'chat_app'
                    WHERE e.motorista_id = cm.id AND e.ativo);
    IF v_id IS NULL THEN
        RAISE EXCEPTION 'CHAT_INDISPONIVEL' USING ERRCODE = '42501';
    END IF;
    RETURN v_id;
END;
$$;

-- Retorno:
--   {estado:'pronta', c, h, ticketId, fixar, encerrar, validadoEm}  ja existe (p_zerar: zera as nao lidas — so o app)
--   {estado:'ocupada'}                                              outra requisicao esta abrindo (reserva viva)
--   {estado:'reservada', nome, cpf}                                 esta requisicao abre no CMV e chama _registrar (ou _liberar)
-- So a CRIACAO exige setor na config: conversa ja existente abre mesmo com o setor retirado.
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

    PERFORM pg_advisory_xact_lock(hashtextextended('chat_conversa:' || p_conta || ':' || p_setor_id, 0));

    SELECT * INTO r FROM "ChatMotoristaConversa" WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id;
    IF FOUND AND r.canal_h IS NOT NULL THEN
        IF p_zerar THEN
            UPDATE "ChatMotoristaConversa" SET nao_lidas = 0 WHERE id = r.id;
        END IF;
        RETURN jsonb_build_object('estado', 'pronta', 'c', r.canal_c, 'h', r.canal_h, 'ticketId', r.ticket_id,
                                  'fixar', NOT r.setor_fixado, 'encerrar', COALESCE(r.encerrar_ate > now(), false),
                                  'validadoEm', r.validado_em);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM "ChatAppConfig" c WHERE c.id = 1 AND p_setor_id = ANY (c.setor_ids)) THEN
        RAISE EXCEPTION 'SETOR_NAO_PERMITIDO' USING ERRCODE = '22023';
    END IF;
    IF FOUND AND r.reservado_ate > now() THEN
        RETURN jsonb_build_object('estado', 'ocupada');
    END IF;

    INSERT INTO "ChatMotoristaConversa" (conta_motorista_id, setor_id, reservado_ate)
    VALUES (p_conta, p_setor_id, now() + interval '45 seconds')
    ON CONFLICT (conta_motorista_id, setor_id) DO UPDATE SET reservado_ate = EXCLUDED.reservado_ate;

    SELECT cm.nome,
           (SELECT ed.cpf
              FROM (SELECT e.id FROM "Entregador" e WHERE e.motorista_id = cm.id AND e.ativo ORDER BY e.id LIMIT 1) en
              JOIN "EntregadorDocumento" ed ON ed.entregador_id = en.id) AS cpf
      INTO v
      FROM "ContaMotorista" cm WHERE cm.id = p_conta;
    RETURN jsonb_build_object('estado', 'reservada', 'nome', v.nome, 'cpf', v.cpf);
END;
$$;

-- Fecha a reserva com o canal aberto (ticket pode ser NULL; _fixado completa). Canal novo: validado agora e a encerrar (R2).
CREATE OR REPLACE FUNCTION hub_chat_conversa_registrar_conta(p_conta int, p_setor_id int, p_c text, p_h text, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE "ChatMotoristaConversa"
       SET canal_c = p_c, canal_h = p_h, ticket_id = p_ticket_id, reservado_ate = NULL, nao_lidas = 0,
           validado_em = now(), encerrar_ate = now() + interval '10 minutes'
     WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h IS NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

-- Ticket conhecido e setor fixado (o backend acabou de ler o canal no CMV: tambem conta como validado).
CREATE OR REPLACE FUNCTION hub_chat_conversa_fixado_conta(p_conta int, p_setor_id int, p_ticket_id bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE "ChatMotoristaConversa" SET ticket_id = p_ticket_id, setor_fixado = true, validado_em = now()
     WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h IS NOT NULL;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'RESERVA_PERDIDA' USING ERRCODE = 'P0002';
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_liberar_conta(p_conta int, p_setor_id int)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    DELETE FROM "ChatMotoristaConversa"
     WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h IS NULL;
END;
$$;

-- 'encerrado' (R2: ticket encerrado no CMV) | 'validado' (CMV confirmou o canal). Idempotente; sem canal -> nada.
CREATE OR REPLACE FUNCTION hub_chat_conversa_marcar_conta(p_conta int, p_setor_id int, p_acao text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF p_acao = 'encerrado' THEN
        UPDATE "ChatMotoristaConversa" SET encerrar_ate = NULL
         WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h IS NOT NULL;
    ELSIF p_acao = 'validado' THEN
        UPDATE "ChatMotoristaConversa" SET validado_em = now()
         WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h IS NOT NULL;
    ELSE
        RAISE EXCEPTION 'VALIDACAO' USING ERRCODE = '22023';
    END IF;
END;
$$;

-- Achado de 16/12: o CMV nao conhece mais o canal (contato/conversa excluidos la). Apaga SO a linha daquele canal (casa
-- pelo h), sob a mesma trava: se outra requisicao ja descartou e registrou um canal novo, nada acontece.
CREATE OR REPLACE FUNCTION hub_chat_conversa_descartar_conta(p_conta int, p_setor_id int, p_h text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('chat_conversa:' || p_conta || ':' || p_setor_id, 0));
    DELETE FROM "ChatMotoristaConversa"
     WHERE conta_motorista_id = p_conta AND setor_id = p_setor_id AND canal_h = p_h;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. Porta do APP: mesma assinatura da 0138 (+ marcar/descartar novas); identidade = claim motorista_cnpj
-- ═══════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION hub_chat_motorista_conta_elegivel()
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_cnpj text := hub_jwt_motorista_cnpj();
BEGIN
    IF v_cnpj IS NULL THEN
        RAISE EXCEPTION 'CHAT_INDISPONIVEL' USING ERRCODE = '42501';
    END IF;
    RETURN hub_chat_conta_elegivel((SELECT cm.id FROM "ContaMotorista" cm WHERE cm.cnpj_prestador = v_cnpj AND cm.ativo LIMIT 1));
END;
$$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_abrir(p_setor_id int)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_abrir_conta(hub_chat_motorista_conta_elegivel(), p_setor_id, true) $$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_registrar(p_setor_id int, p_c text, p_h text, p_ticket_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_registrar_conta(hub_chat_motorista_conta_elegivel(), p_setor_id, p_c, p_h, p_ticket_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_fixado(p_setor_id int, p_ticket_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_fixado_conta(hub_chat_motorista_conta_elegivel(), p_setor_id, p_ticket_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_liberar(p_setor_id int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_liberar_conta(hub_chat_motorista_conta_elegivel(), p_setor_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_marcar(p_setor_id int, p_acao text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_marcar_conta(hub_chat_motorista_conta_elegivel(), p_setor_id, p_acao) $$;

CREATE OR REPLACE FUNCTION hub_chat_conversa_descartar(p_setor_id int, p_h text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_descartar_conta(hub_chat_motorista_conta_elegivel(), p_setor_id, p_h) $$;

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Porta da EQUIPE (hub): permissao chat_app.chamar_motorista + empresa ativa no grupo Movee + conta elegivel
-- ═══════════════════════════════════════════════════════════════════════

-- Guarda comum (interna). A permissao e conferida NA empresa ativa da claim (hub_adiantamento_tem_permissao).
CREATE OR REPLACE FUNCTION hub_chat_equipe_conta(p_conta int)
RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_adiantamento_tem_permissao('chat_app.chamar_motorista') -- guarda:G-EQUIPE-PERM
       OR NULLIF(hub_jwt_claims() ->> 'empresa_ativa', '')::int NOT IN (SELECT hub_empresas_grupo_movee()) THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    RETURN hub_chat_conta_elegivel(p_conta);
END;
$$;

-- Setores configurados no app (sem canal, sem conta): o hub cruza com os atuais do CMV.
CREATE OR REPLACE FUNCTION hub_chat_equipe_setores()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NOT hub_adiantamento_tem_permissao('chat_app.chamar_motorista')
       OR NULLIF(hub_jwt_claims() ->> 'empresa_ativa', '')::int NOT IN (SELECT hub_empresas_grupo_movee()) THEN
        RAISE EXCEPTION 'PERMISSAO_NEGADA' USING ERRCODE = '42501';
    END IF;
    RETURN jsonb_build_object('setorIds', to_jsonb((SELECT c.setor_ids FROM "ChatAppConfig" c WHERE c.id = 1)));
END;
$$;

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_abrir(p_conta int, p_setor_id int)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_abrir_conta(hub_chat_equipe_conta(p_conta), p_setor_id, false) $$; -- nao zera nao_lidas

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_registrar(p_conta int, p_setor_id int, p_c text, p_h text, p_ticket_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_registrar_conta(hub_chat_equipe_conta(p_conta), p_setor_id, p_c, p_h, p_ticket_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_fixado(p_conta int, p_setor_id int, p_ticket_id bigint)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_fixado_conta(hub_chat_equipe_conta(p_conta), p_setor_id, p_ticket_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_liberar(p_conta int, p_setor_id int)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_liberar_conta(hub_chat_equipe_conta(p_conta), p_setor_id) $$;

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_marcar(p_conta int, p_setor_id int, p_acao text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_marcar_conta(hub_chat_equipe_conta(p_conta), p_setor_id, p_acao) $$;

CREATE OR REPLACE FUNCTION hub_chat_equipe_conversa_descartar(p_conta int, p_setor_id int, p_h text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
AS $$ SELECT hub_chat_conversa_descartar_conta(hub_chat_equipe_conta(p_conta), p_setor_id, p_h) $$;

-- ═══════════════════════════════════════════════════════════════════════
-- 5. GRANT / REVOKE
-- ═══════════════════════════════════════════════════════════════════════

-- internas: ninguem alem do dono (as SECURITY DEFINER acima rodam como dono)
REVOKE ALL ON FUNCTION hub_chat_conta_elegivel(int) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_abrir_conta(int, int, boolean) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_registrar_conta(int, int, text, text, bigint) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_fixado_conta(int, int, bigint) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_liberar_conta(int, int) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_marcar_conta(int, int, text) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_conversa_descartar_conta(int, int, text) FROM PUBLIC, authenticated;
REVOKE ALL ON FUNCTION hub_chat_equipe_conta(int) FROM PUBLIC, authenticated;

-- RPCs (a claim ou a permissao e conferida dentro de cada uma)
REVOKE ALL ON FUNCTION hub_chat_conversa_marcar(int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_conversa_descartar(int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_setores() FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_abrir(int, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_registrar(int, int, text, text, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_fixado(int, int, bigint) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_liberar(int, int) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_marcar(int, int, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION hub_chat_equipe_conversa_descartar(int, int, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION hub_chat_conversa_marcar(int, text) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_conversa_descartar(int, text) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_setores() TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_abrir(int, int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_registrar(int, int, text, text, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_fixado(int, int, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_liberar(int, int) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_marcar(int, int, text) TO authenticated;
GRANT EXECUTE ON FUNCTION hub_chat_equipe_conversa_descartar(int, int, text) TO authenticated;

-- ═══════════════════════════════════════════════════════════════════════
-- 6. RBAC (padrao 0136): permissao nova; D1 = todos os papeis de operacao, `leitura` fora.
--    ⚠️ financeiro_aprovador listado EXPLICITAMENTE (nao herda do financeiro — CLAUDE.md).
-- ═══════════════════════════════════════════════════════════════════════

INSERT INTO "Permissao" (codigo, modulo_id)
SELECT 'chat_app.chamar_motorista', m.id FROM "Modulo" m WHERE m.codigo = 'chat_app'
ON CONFLICT (codigo) DO NOTHING;

INSERT INTO "PapelPermissao" (papel_id, permissao_id)
SELECT p.id, perm.id
FROM "Papel" p CROSS JOIN "Permissao" perm
WHERE p.nome IN ('admin_plataforma', 'admin_entidade', 'operador', 'financeiro', 'financeiro_aprovador')
  AND perm.codigo = 'chat_app.chamar_motorista'
ON CONFLICT DO NOTHING;
