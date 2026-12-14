-- Custom SQL migration file, put your code below! ---- Отметки смены состояния для статистики «Запуски»: state меняют api, оркестратор и
-- планировщик, поэтому отметку пишет база. Первая отметка — на created_at, чтобы отсчёт
-- шёл от нажатия; дальше clock_timestamp(): now() одинаков для всех переходов одной
-- транзакции, и откат starting → queued → starting слился бы в один момент.
CREATE OR REPLACE FUNCTION session_state_mark() RETURNS trigger AS $$
BEGIN
  INSERT INTO session_state_marks (session_id, state, at)
  VALUES (
    NEW.id,
    NEW.state,
    CASE WHEN TG_OP = 'INSERT' THEN NEW.created_at ELSE clock_timestamp() END
  );
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER session_state_mark_insert_trigger
AFTER INSERT ON "sessions"
FOR EACH ROW
EXECUTE FUNCTION session_state_mark();
--> statement-breakpoint
CREATE TRIGGER session_state_mark_update_trigger
AFTER UPDATE ON "sessions"
FOR EACH ROW
WHEN (OLD.state IS DISTINCT FROM NEW.state)
EXECUTE FUNCTION session_state_mark();
