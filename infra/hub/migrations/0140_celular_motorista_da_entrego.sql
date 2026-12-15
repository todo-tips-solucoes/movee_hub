-- 0140 — Celular do motorista completado a partir do enriquecimento da EntreGô.
--
-- Por quê: o chat do app abre a conversa no CMV com o celular do cadastro; sem ele, entra "sem telefone"
-- (o atendente não tem para onde responder fora do app). Medido em 2026-12-14: 1.049 contas ativas sem
-- celular; 958 delas têm entregador enriquecido com `dadosPessoais.telefone` (todos 13 dígitos, 55...).
-- Hoje a única fonte do celular é a EnvioMassa
-- (0091/0093/0121/0122); a EntreGô é o cadastro que o próprio motorista mantém no portal.
--
-- Regras (precedência por origem, como o e-mail da 0096):
--   * SÓ preenche celular VAZIO — nunca sobrescreve (EnvioMassa e hub vencem a EntreGô);
--   * só número plausível de celular/fixo BR: 55 + DDD (1-9,0-9) + [9] + 8 dígitos (CHECK da 0091 segue valendo);
--   * só se o número não está (em nenhuma das grafias, com e sem o 9) em OUTRA conta nem na EntreGô de outra
--     conta — número compartilhado deixaria push e contato do CMV ambíguos. No backfill, as duas contas ficam
--     vazias; em tempo real, quem foi enriquecido ANTES já recebeu e mantém, a segunda fica vazia (ponytail:
--     não desfazemos a primeira; o hub decide se aparecer).
--   * backfill só de contas ATIVAS (inativa não usa o chat; não ocupa o worker do CMV). O gatilho vale para todas.
--   * `telefone_origem = 'entrego'` marca o que veio daqui (NULL = origem anterior). Permite auditar e desfazer.
--
-- Efeito colateral intencional: o gatilho `trg_cmv_conta_upd` (0136) enfileira a sincronização do contato
-- no CMV para cada conta preenchida (API autenticada, worker em lotes; não usa a página de entrada).
-- Daqui em diante, o gatilho em "Entregador" faz o mesmo quando um enriquecimento novo chega ou o vínculo
-- com a conta é feito depois. O backfill também move `atualizado_em` das contas preenchidas (gatilho da 0122).
--
-- Lock: o ALTER pega lock exclusivo em "ContaMotorista" até o COMMIT; por isso `lock_timeout` curto (não
-- enfileira o app atrás de transação longa) e índice de expressão em "Entregador" antes do backfill (a checagem
-- de "número na EntreGô de outra conta" vira busca no índice, não varredura por conta).
-- ⚠️ O índice usa hub_telefone_entrego_norm: mudar o corpo dela exige REINDEX INDEX idx_entregador_telefone_entrego.
--
-- Aditiva e idempotente (ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE, DROP TRIGGER IF EXISTS; o backfill só
-- toca telefone NULL).
--
-- ROLLBACK: DROP TRIGGER IF EXISTS trg_conta_telefone_entrego ON "Entregador";
--           DROP FUNCTION IF EXISTS hub_trg_conta_telefone_entrego(); DROP FUNCTION IF EXISTS hub_conta_telefone_da_entrego(int);
--           DROP INDEX IF EXISTS idx_entregador_telefone_entrego; DROP FUNCTION IF EXISTS hub_telefone_entrego_norm(jsonb);
--           DELETE FROM "SchemaMigration" WHERE nome = '0140_celular_motorista_da_entrego.sql';
--           desfazer os números (SÓ os que ainda são os da EntreGô — outro escritor pode ter trocado depois):
--             UPDATE "ContaMotorista" cm SET telefone = NULL, telefone_origem = NULL FROM "Entregador" e
--              WHERE e.motorista_id = cm.id AND cm.telefone_origem = 'entrego'
--                AND cm.telefone = hub_telefone_entrego_norm(e.dados_entrego_json);   (rodar ANTES dos DROPs)
--           O contato já sincronizado no CMV com o número NÃO é desfeito por isto.
--           (a coluna telefone_origem pode ficar; é nula para todo o resto).

SET LOCAL lock_timeout = '5s';

-- ═══════════════════════════════════════════════════════════════════════
-- 1. Origem do celular
-- ═══════════════════════════════════════════════════════════════════════
ALTER TABLE "ContaMotorista" ADD COLUMN IF NOT EXISTS telefone_origem text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contamotorista_telefone_origem_chk') THEN
    ALTER TABLE "ContaMotorista" ADD CONSTRAINT contamotorista_telefone_origem_chk
      CHECK (telefone_origem IS NULL OR telefone_origem = 'entrego');
  END IF;
END $$;
COMMENT ON COLUMN "ContaMotorista".telefone_origem IS
  '''entrego'' = celular preenchido pela 0140 a partir do enriquecimento da EntreGô; NULL = origem anterior (EnvioMassa/hub).';

-- ═══════════════════════════════════════════════════════════════════════
-- 2. Preencher UMA conta (usada pelo backfill e pelo gatilho)
-- ═══════════════════════════════════════════════════════════════════════
-- Número da EntreGô normalizado para 55+DDD+número; '' quando ausente/estranho.
CREATE OR REPLACE FUNCTION hub_telefone_entrego_norm(p_json jsonb)
RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
           WHEN d ~ '^55[1-9][0-9]9?[0-9]{8}$' THEN d
           WHEN d ~ '^[1-9][0-9]9?[0-9]{8}$'   THEN '55' || d
           ELSE ''
         END
    FROM (SELECT regexp_replace(coalesce(p_json->'dadosPessoais'->>'telefone', ''), '\D', '', 'g') AS d) x;
$$;

CREATE OR REPLACE FUNCTION hub_conta_telefone_da_entrego(p_conta int)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v      text;
    v_alt  text;
BEGIN
    -- conta que já tem celular (ou não existe): nada a fazer — o caso comum, sai sem ler a EntreGô
    PERFORM 1 FROM "ContaMotorista" WHERE id = p_conta AND telefone IS NULL;
    IF NOT FOUND THEN RETURN false; END IF;

    -- a conta tem no máximo 1 entregador (idx_entregador_motorista_id_unico)
    SELECT hub_telefone_entrego_norm(e.dados_entrego_json) INTO v
      FROM "Entregador" e
     WHERE e.motorista_id = p_conta AND e.dados_entrego_enriquecidos_em IS NOT NULL;
    IF coalesce(v, '') = '' THEN RETURN false; END IF; -- não enriquecido, sem número ou número estranho

    -- a outra grafia do mesmo celular (com/sem o 9 depois do DDD)
    v_alt := CASE WHEN length(v) = 13 AND substr(v, 5, 1) = '9' THEN substr(v, 1, 4) || substr(v, 6)
                  WHEN length(v) = 12 THEN substr(v, 1, 4) || '9' || substr(v, 5) END;

    IF EXISTS (SELECT 1 FROM "ContaMotorista" WHERE telefone IN (v, v_alt) AND id <> p_conta)
       OR EXISTS (SELECT 1 FROM "Entregador" e
                   WHERE e.motorista_id IS NOT NULL AND e.motorista_id <> p_conta
                     AND e.dados_entrego_enriquecidos_em IS NOT NULL
                     AND hub_telefone_entrego_norm(e.dados_entrego_json) IN (v, v_alt)) THEN
        RETURN false; -- número de mais de uma conta: ambíguo, fica para o hub
    END IF;

    UPDATE "ContaMotorista" SET telefone = v, telefone_origem = 'entrego'
     WHERE id = p_conta AND telefone IS NULL;
    RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION hub_conta_telefone_da_entrego(int) FROM PUBLIC;

-- a checagem "número na EntreGô de outra conta" usa este índice (predicado igual ao da consulta)
CREATE INDEX IF NOT EXISTS idx_entregador_telefone_entrego
    ON "Entregador" (hub_telefone_entrego_norm(dados_entrego_json))
    WHERE dados_entrego_enriquecidos_em IS NOT NULL AND motorista_id IS NOT NULL;

-- ═══════════════════════════════════════════════════════════════════════
-- 3. Daqui em diante: enriquecimento novo ou vínculo tardio
-- ═══════════════════════════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION hub_trg_conta_telefone_entrego()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM hub_conta_telefone_da_entrego(NEW.motorista_id); -- o WHEN do gatilho já filtrou
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION hub_trg_conta_telefone_entrego() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_conta_telefone_entrego ON "Entregador";
CREATE TRIGGER trg_conta_telefone_entrego
    AFTER INSERT OR UPDATE OF dados_entrego_json, dados_entrego_enriquecidos_em, motorista_id ON "Entregador"
    FOR EACH ROW WHEN (NEW.motorista_id IS NOT NULL AND NEW.dados_entrego_enriquecidos_em IS NOT NULL)
    EXECUTE FUNCTION hub_trg_conta_telefone_entrego();

-- ═══════════════════════════════════════════════════════════════════════
-- 4. Backfill (só contas ATIVAS sem celular; o resultado não depende da ordem)
-- ═══════════════════════════════════════════════════════════════════════
DO $$
DECLARE n int;
BEGIN
    SELECT count(*) FILTER (WHERE hub_conta_telefone_da_entrego(id)) INTO n
      FROM (SELECT id FROM "ContaMotorista" WHERE telefone IS NULL AND ativo ORDER BY id) c;
    RAISE NOTICE '0140: % conta(s) receberam o celular da EntreGô', n;
END $$;
