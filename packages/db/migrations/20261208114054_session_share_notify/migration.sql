-- Custom SQL migration file, put your code below! --
-- Ссылка на сессию (спека §2): оркестратор слушает смену таблицы доступа
-- отдельно от обычных изменений сессии, чтобы не пересчитывать таблицу
-- Selkies на каждый несвязанный UPDATE (state, heartbeat и т.п.).
CREATE OR REPLACE FUNCTION session_access_changed_notify() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('session_access_changed', NEW.id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER session_access_changed_trigger
AFTER UPDATE ON "sessions"
FOR EACH ROW
WHEN (OLD.access_version IS DISTINCT FROM NEW.access_version)
EXECUTE FUNCTION session_access_changed_notify();
--> statement-breakpoint
-- Список гостей у владельца (api, `SessionEvents`) обновляется тем же
-- каналом `session_changed`, что и сама сессия — вход, выход (места/права)
-- и выгон гостя значимы, heartbeat (last_seen_at) — нет.
CREATE OR REPLACE FUNCTION session_guest_changed_notify() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('session_changed', NEW.session_id);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER session_guests_insert_trigger
AFTER INSERT ON "session_guests"
FOR EACH ROW
EXECUTE FUNCTION session_guest_changed_notify();
--> statement-breakpoint
CREATE TRIGGER session_guests_update_trigger
AFTER UPDATE ON "session_guests"
FOR EACH ROW
WHEN (
  OLD.name IS DISTINCT FROM NEW.name
  OR OLD.slot IS DISTINCT FROM NEW.slot
  OR OLD.mk_control IS DISTINCT FROM NEW.mk_control
  OR OLD.kicked_at IS DISTINCT FROM NEW.kicked_at
)
EXECUTE FUNCTION session_guest_changed_notify();
--> statement-breakpoint
-- `share_code`/`access_version`/`access_applied_version`/`stream_protected` —
-- тоже значимые изменения сессии (спиннер и ссылка владельца должны
-- обновиться): пересоздаём update-триггер с тем же WHEN
-- (20261027075851_sessions_notify_stage) плюс эти колонки.
DROP TRIGGER IF EXISTS session_changed_update_trigger ON "sessions";
--> statement-breakpoint
CREATE TRIGGER session_changed_update_trigger
AFTER UPDATE ON "sessions"
FOR EACH ROW
WHEN (
  OLD.state IS DISTINCT FROM NEW.state
  OR OLD.state_since IS DISTINCT FROM NEW.state_since
  OR OLD.stream_url IS DISTINCT FROM NEW.stream_url
  OR OLD.fail_reason IS DISTINCT FROM NEW.fail_reason
  OR OLD.stop_requested_at IS DISTINCT FROM NEW.stop_requested_at
  OR OLD.worker_id IS DISTINCT FROM NEW.worker_id
  OR OLD.slot IS DISTINCT FROM NEW.slot
  OR OLD.ended_at IS DISTINCT FROM NEW.ended_at
  OR OLD.stage IS DISTINCT FROM NEW.stage
  OR OLD.share_code IS DISTINCT FROM NEW.share_code
  OR OLD.access_version IS DISTINCT FROM NEW.access_version
  OR OLD.access_applied_version IS DISTINCT FROM NEW.access_applied_version
  OR OLD.stream_protected IS DISTINCT FROM NEW.stream_protected
)
EXECUTE FUNCTION session_changed_notify();
