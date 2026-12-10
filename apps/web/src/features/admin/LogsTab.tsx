// Фильтры живут в адресе маршрута: ссылка «Логи» с других вкладок и обновление страницы
// ведут на тот же список. Адрес читается прямо через `adminRoute`, без проброса `search`
// пропом. Новые строки снизу; старые подгружаются курсором `before` с сохранением прокрутки.
// «Следить» включено по умолчанию, если в адресе нет `to`, и держит прокрутку внизу, только
// если пользователь уже был там.
import type { AdminLogLine, LogLevelName, LogSource } from "@cg/rpc";
import { useAtomSet } from "@effect/atom-react";
import { Exit } from "effect";
import * as React from "react";
import { LogsRow } from "@/features/admin/LogsRow";
import {
  capLines,
  LOG_LEVELS,
  LOG_SOURCES,
  LOGS_FOLLOW_INTERVAL_MS,
  type LogsSearch,
  mergeLines,
  toQuery,
} from "@/features/admin/logsSearch";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { adminLogsListAtom } from "@/features/admin/rpc";
import { adminRoute } from "@/routes/admin";

/** Как близко к низу/верху списка считать «пользователь там», в пикселях. */
const SCROLL_EDGE_PX = 32;

type LoadState = {
  lines: ReadonlyArray<AdminLogLine>;
  hasOlder: boolean;
  loading: boolean;
  error: boolean;
};

const INITIAL_STATE: LoadState = {
  lines: [],
  hasOlder: false,
  loading: true,
  error: false,
};

/** `datetime-local` работает в местном времени без зоны — переводим в/из ISO момента. */
function isoToLocalInput(iso: string | undefined): string {
  if (iso === undefined) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function localInputToIso(value: string): string | undefined {
  if (value === "") return undefined;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

/** Без поля `key` целиком — чтобы пустое значение фильтра не попадало в адрес как `""`. */
function omit<T extends object, K extends keyof T>(obj: T, key: K): Omit<T, K> {
  const { [key]: _removed, ...rest } = obj;
  return rest;
}

function TextField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <input
        value={value}
        onChange={(e) => onChange(e.currentTarget.value)}
        className="h-8 w-32 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
      />
    </label>
  );
}

/** Форма фильтров: черновик применяется в адрес кнопкой «Применить», а не на каждый ввод. */
function FiltersForm({
  value,
  onApply,
}: {
  value: LogsSearch;
  onApply: (next: LogsSearch) => void;
}) {
  const [draft, setDraft] = React.useState(value);
  // Переход по ссылке «Логи» с другой вкладки меняет адрес — черновик формы догоняет его.
  React.useEffect(() => setDraft(value), [value]);

  return (
    <form
      className="flex flex-wrap items-end gap-3 border-b pb-4"
      onSubmit={(e) => {
        e.preventDefault();
        onApply(draft);
      }}
    >
      <TextField
        label="Сервер"
        value={draft.worker ?? ""}
        onChange={(v) =>
          setDraft((p) => (v === "" ? omit(p, "worker") : { ...p, worker: v }))
        }
      />
      <TextField
        label="Облачный сервер"
        value={draft.cloud ?? ""}
        onChange={(v) =>
          setDraft((p) => (v === "" ? omit(p, "cloud") : { ...p, cloud: v }))
        }
      />
      <TextField
        label="Сессия"
        value={draft.session ?? ""}
        onChange={(v) =>
          setDraft((p) =>
            v === "" ? omit(p, "session") : { ...p, session: v },
          )
        }
      />
      <TextField
        label="Установка"
        value={draft.install ?? ""}
        onChange={(v) =>
          setDraft((p) =>
            v === "" ? omit(p, "install") : { ...p, install: v },
          )
        }
      />
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Источник
        <select
          value={draft.source ?? ""}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setDraft((p) =>
              v === "" ? omit(p, "source") : { ...p, source: v as LogSource },
            );
          }}
          className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">Все</option>
          {LOG_SOURCES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        Уровень
        <select
          value={draft.level ?? ""}
          onChange={(e) => {
            const v = e.currentTarget.value;
            setDraft((p) =>
              v === "" ? omit(p, "level") : { ...p, level: v as LogLevelName },
            );
          }}
          className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        >
          <option value="">Все</option>
          {LOG_LEVELS.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
      </label>
      <TextField
        label="Текст"
        value={draft.q ?? ""}
        onChange={(v) =>
          setDraft((p) => (v === "" ? omit(p, "q") : { ...p, q: v }))
        }
      />
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        От
        <input
          type="datetime-local"
          value={isoToLocalInput(draft.from)}
          onChange={(e) => {
            const iso = localInputToIso(e.currentTarget.value);
            setDraft((p) =>
              iso === undefined ? omit(p, "from") : { ...p, from: iso },
            );
          }}
          className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        />
      </label>
      <label className="flex flex-col gap-1 text-xs text-muted-foreground">
        До
        <input
          type="datetime-local"
          value={isoToLocalInput(draft.to)}
          onChange={(e) => {
            const iso = localInputToIso(e.currentTarget.value);
            setDraft((p) =>
              iso === undefined ? omit(p, "to") : { ...p, to: iso },
            );
          }}
          className="h-8 rounded-md border bg-transparent px-2 text-sm text-foreground shadow-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        />
      </label>
      <Button type="submit" size="sm">
        Применить
      </Button>
    </form>
  );
}

type PendingScroll =
  | { kind: "bottom" }
  | { kind: "preserve"; previousHeight: number; previousScrollTop: number }
  | null;

export function LogsTab() {
  const search = adminRoute.useSearch();
  const navigate = adminRoute.useNavigate();
  const fetchLogs = useAtomSet(adminLogsListAtom, { mode: "promiseExit" });

  // Без `tab` (вкладку задаёт `AdminHome`). Пересобирается только при смене одного из полей,
  // а не при любой перерисовке `search`.
  const filter: LogsSearch = React.useMemo(
    () => ({
      ...(search.worker === undefined ? {} : { worker: search.worker }),
      ...(search.cloud === undefined ? {} : { cloud: search.cloud }),
      ...(search.session === undefined ? {} : { session: search.session }),
      ...(search.install === undefined ? {} : { install: search.install }),
      ...(search.source === undefined ? {} : { source: search.source }),
      ...(search.level === undefined ? {} : { level: search.level }),
      ...(search.q === undefined ? {} : { q: search.q }),
      ...(search.from === undefined ? {} : { from: search.from }),
      ...(search.to === undefined ? {} : { to: search.to }),
    }),
    [
      search.worker,
      search.cloud,
      search.session,
      search.install,
      search.source,
      search.level,
      search.q,
      search.from,
      search.to,
    ],
  );

  const [state, setState] = React.useState<LoadState>(INITIAL_STATE);
  const [follow, setFollow] = React.useState(filter.to === undefined);
  const linesRef = React.useRef<ReadonlyArray<AdminLogLine>>([]);
  const listRef = React.useRef<HTMLDivElement | null>(null);
  const atBottomRef = React.useRef(true);
  const loadingOlderRef = React.useRef(false);
  const pollingRef = React.useRef(false);
  const pendingScrollRef = React.useRef<PendingScroll>(null);
  // Растёт на каждую загрузку с нуля; ответ с устаревшим значением отбрасывается без
  // `setState`. Иначе поздний ответ на фильтр A затрёт строки B, а «следить» от старого
  // фильтра подмешает чужие строки.
  const generationRef = React.useRef(0);

  React.useEffect(() => {
    linesRef.current = state.lines;
  }, [state.lines]);

  /** (Пере)загрузка текущего фильтра с нуля — открытие вкладки, смена фильтра, «Повторить». */
  const load = React.useCallback(() => {
    const generation = ++generationRef.current;
    setState({ lines: [], hasOlder: false, loading: true, error: false });
    pendingScrollRef.current = { kind: "bottom" };
    void fetchLogs({ payload: toQuery(filter, new Date()) }).then((exit) => {
      if (generationRef.current !== generation) return;
      setState(
        Exit.isSuccess(exit)
          ? {
              lines: exit.value.lines,
              hasOlder: exit.value.hasOlder,
              loading: false,
              error: false,
            }
          : { lines: [], hasOlder: false, loading: false, error: true },
      );
    });
  }, [filter, fetchLogs]);

  // Смена фильтра — заново: своя страница, «следить» снова по умолчанию решается по `to`.
  React.useEffect(() => {
    setFollow(filter.to === undefined);
    load();
    // `load` меняется вместе с `filter` (он в её зависимостях), отдельно его не перечисляем.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);

  const loadOlder = React.useCallback(() => {
    if (loadingOlderRef.current || !state.hasOlder) return;
    const first = linesRef.current[0];
    if (first === undefined) return;
    const generation = generationRef.current;
    loadingOlderRef.current = true;
    const el = listRef.current;
    const previousHeight = el?.scrollHeight ?? 0;
    const previousScrollTop = el?.scrollTop ?? 0;
    const query = {
      ...toQuery(filter, new Date()),
      before: { at: first.at, id: first.id },
    };
    void fetchLogs({ payload: query }).then((exit) => {
      loadingOlderRef.current = false;
      if (!Exit.isSuccess(exit)) return;
      if (generationRef.current !== generation) return;
      pendingScrollRef.current = {
        kind: "preserve",
        previousHeight,
        previousScrollTop,
      };
      setState((prev) => ({
        lines: mergeLines(prev.lines, exit.value.lines),
        hasOlder: exit.value.hasOlder,
        loading: prev.loading,
        error: prev.error,
      }));
    });
  }, [filter, fetchLogs, state.hasOlder]);

  /**
   * Курсор — максимальный id, а не последней строки: строка от агента может опоздать и
   * получить больший id при более раннем `at`. Пока прошлый опрос не ответил, тик
   * пропускается (`pollingRef`), чтобы не плодить параллельные запросы.
   */
  const poll = React.useCallback(() => {
    if (pollingRef.current) return Promise.resolve();
    const current = linesRef.current;
    const maxId = current.reduce((max, l) => Math.max(max, l.id), 0);
    const generation = generationRef.current;
    pollingRef.current = true;
    const query = {
      ...toQuery(filter, new Date()),
      ...(current.length === 0 ? {} : { afterId: maxId }),
    };
    return fetchLogs({ payload: query }).then((exit) => {
      pollingRef.current = false;
      if (generationRef.current !== generation) return;
      if (!Exit.isSuccess(exit) || exit.value.lines.length === 0) return;
      pendingScrollRef.current = atBottomRef.current
        ? { kind: "bottom" }
        : null;
      setState((prev) => ({
        ...prev,
        lines: capLines(mergeLines(prev.lines, exit.value.lines)),
      }));
    });
  }, [filter, fetchLogs]);

  React.useEffect(() => {
    if (!follow) return;
    const timer = setInterval(() => void poll(), LOGS_FOLLOW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [follow, poll]);

  React.useLayoutEffect(() => {
    const el = listRef.current;
    const pending = pendingScrollRef.current;
    if (el === null || pending === null) return;
    pendingScrollRef.current = null;
    if (pending.kind === "bottom") {
      el.scrollTop = el.scrollHeight;
    } else {
      el.scrollTop =
        el.scrollHeight - pending.previousHeight + pending.previousScrollTop;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.lines]);

  const onScroll = () => {
    const el = listRef.current;
    if (el === null) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottomRef.current = distanceFromBottom < SCROLL_EDGE_PX;
    if (el.scrollTop < SCROLL_EDGE_PX) loadOlder();
  };

  const onApplyFilters = (next: LogsSearch) => {
    void navigate({ search: () => ({ tab: "logs", ...next }), replace: true });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Логи</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <FiltersForm value={filter} onApply={onApplyFilters} />

        <label className="flex items-center gap-2 self-start text-sm">
          <input
            type="checkbox"
            checked={follow}
            onChange={(e) => setFollow(e.currentTarget.checked)}
          />
          следить
        </label>

        {state.error ? (
          <div className="flex flex-col items-center gap-2 py-10 text-sm text-muted-foreground">
            <p>Не удалось загрузить логи</p>
            <Button variant="outline" size="sm" onClick={load}>
              Повторить
            </Button>
          </div>
        ) : state.lines.length === 0 && !state.loading ? (
          <p className="py-10 text-center text-sm text-muted-foreground">
            Логов за этот период нет
          </p>
        ) : (
          <div
            ref={listRef}
            onScroll={onScroll}
            className="h-[60vh] overflow-y-auto rounded-md border bg-muted/20 p-2 font-mono text-xs"
          >
            {state.lines.map((line) => (
              <LogsRow key={line.id} line={line} />
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
