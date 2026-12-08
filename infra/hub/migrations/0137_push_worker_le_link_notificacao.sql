-- 0137 — D1b (chat-motorista): o worker de push precisa ler o link do aviso para colocá-lo no payload,
-- de modo que o toque na notificação do SO abra o link (ex.: '/chat'). Aditiva e idempotente.
-- "NotificacaoMotorista" tem RLS sem policy de leitura (0068): abrimos SÓ ao claim hub_push_worker e SÓ
-- às colunas (aviso_id, link) — cnpj_prestador/titulo/corpo continuam fechados a `authenticated`.
-- ROLLBACK: DROP POLICY notificacaomotorista_select_worker ON "NotificacaoMotorista";
--           REVOKE SELECT (aviso_id, link) ON "NotificacaoMotorista" FROM authenticated;

GRANT SELECT (aviso_id, link) ON "NotificacaoMotorista" TO authenticated;

DROP POLICY IF EXISTS notificacaomotorista_select_worker ON "NotificacaoMotorista";
CREATE POLICY notificacaomotorista_select_worker ON "NotificacaoMotorista"
    FOR SELECT
    USING (hub_jwt_push_worker());
