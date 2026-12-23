// Курсор игры и захват мыши. Selkies ставит его картинку CSS-курсором на элементе ввода, и её
// рисует браузер — без задержки видео; `none` — игра курсор спрятала. С захваченной мышью CSS-курсора
// нет, Selkies переключает его в видео. Поэтому захват держим, только пока курсор спрятан: тогда игра
// крутит камеру и ждёт движение, а не положение.
import { onFrameDocument } from "@/features/session/frameDocument";
import {
  lockPointer,
  selkiesInput,
  unlockPointer,
} from "@/features/session/fullscreen";

/** Selkies создаёт ввод не сразу после загрузки документа, события об этом нет. */
const INPUT_POLL_MS = 250;

/** Столько ждём Esc на странице после отпускания мыши: не пришёл — его забрал браузер. */
const ESC_WAIT_MS = 100;
/** Esc на странице не старше этого — тот самый, что отпустил мышь. */
const ESC_RECENT_MS = 500;
/** Игры читают клавиши раз в кадр: нажатие короче кадра они пропускают. */
const ESC_PRESS_MS = 60;

type KeyboardOwner = { resetKeyboard?: unknown };

/**
 * На каждое отпускание мыши Selkies отпускает и зажатые клавиши: показала игра курсор — персонаж с
 * зажатой W встал бы. Метод живёт в прототипе, поэтому своё поле его закрывает, а удаление возвращает.
 */
const keepKeysPressed = (input: KeyboardOwner): (() => void) => {
  if (Object.hasOwn(input, "resetKeyboard")) return () => {};
  input.resetKeyboard = () => {};
  return () => {
    delete input.resetKeyboard;
  };
};

/**
 * Образ сессии умеет сообщать, что игра спрятала курсор (`images/session/selkies/hidden_cursor.py`).
 * Без этого курсор всегда выглядит видимым — мышь отпускать нельзя: камера в играх не крутилась бы.
 */
export function reportsHiddenCursor(frame: HTMLIFrameElement): boolean {
  try {
    return (
      frame.contentDocument?.querySelector('meta[name="cg-hidden-cursor"]') !=
      null
    );
  } catch {
    return false;
  }
}

/** Selkies слушает `window` в фазе захвата и ненастоящие события принимает. */
const sendEscape = (frame: HTMLIFrameElement, type: "keydown" | "keyup") => {
  try {
    const win = frame.contentWindow as
      (Window & { KeyboardEvent?: typeof KeyboardEvent }) | null;
    if (!win?.KeyboardEvent) return;
    win.document.body.dispatchEvent(
      new win.KeyboardEvent(type, {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  } catch {
    // окно iframe выгружается/недоступно.
  }
};

function followDocument(
  frame: HTMLIFrameElement,
  doc: Document,
  afterClick: boolean,
): () => void {
  let input: ReturnType<typeof selkiesInput> = null;
  /** Не `null` — мышь отпускаем мы, браузер ещё не подтвердил. */
  let releasing: (() => void) | null = null;
  let released: ReturnType<typeof setTimeout> | undefined;
  /** Игрок захватил мышь сам (Ctrl+Shift+клик) — держим, даже если курсор виден. */
  let manual = false;
  /** Игрок кликнул по игре и не уводил с неё мышь. */
  let engaged = !afterClick;
  let escapeAt = Number.NEGATIVE_INFINITY;
  /** Идёт наш собственный Esc — не принять его за нажатие игрока. */
  let passing = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };

  const hidden = () =>
    (input?.element as HTMLElement | undefined)?.style.cursor === "none";

  const sync = () => {
    if (input === null || releasing !== null) return;
    const locked = doc.pointerLockElement != null;
    if (hidden() && !locked && engaged) lockPointer(frame);
    if (!hidden() && locked && !manual) {
      releasing = keepKeysPressed(input);
      unlockPointer(frame);
    }
  };

  /** Chrome и Firefox отпускают мышь по Esc, а саму клавишу странице не отдают. */
  const passEscape = () => {
    later(() => {
      const swallowed = performance.now() - escapeAt > ESC_RECENT_MS;
      // Мышь отпускает и переключение на другое окно — это не Esc.
      if (!swallowed || !doc.hasFocus()) return;
      passing = true;
      sendEscape(frame, "keydown");
      passing = false;
      later(() => sendEscape(frame, "keyup"), ESC_PRESS_MS);
    }, ESC_WAIT_MS);
  };

  const onKeyDown = (event: Event) => {
    if (passing || (event as KeyboardEvent).code !== "Escape") return;
    escapeAt = performance.now();
    // Приложение отдаёт Esc странице и мышь не отпускает — иначе до панелей не дотянуться.
    if (doc.pointerLockElement != null)
      later(() => unlockPointer(frame), ESC_WAIT_MS);
  };

  const onMouseLeave = () => {
    engaged = false;
  };

  const onLockChange = () => {
    if (doc.pointerLockElement != null) {
      // Захват могли одобрить, когда игра курсор уже показала.
      sync();
      return;
    }
    manual = false;
    // Мышь отпустил сам игрок — силой не возвращаем, только по клику.
    if (releasing === null) {
      if (afterClick) {
        engaged = false;
        passEscape();
      }
      return;
    }
    // Событие не всплывает, слушаем тот же документ, что и Selkies, и порядок не наш: клавиши
    // возвращаем после всех обработчиков.
    released = setTimeout(() => {
      releasing?.();
      releasing = null;
      sync();
    });
  };

  const onMouseDown = (event: MouseEvent) => {
    // Во время захвата то же сочетание — обычная игра: присел, бежит, стреляет.
    if (doc.pointerLockElement != null) return;
    engaged = true;
    manual = !hidden() && event.button === 0 && event.ctrlKey && event.shiftKey;
    // Без жеста игрока браузер может отказать в захвате — клик его даёт.
    if (hidden()) sync();
  };

  const observer = new MutationObserver(sync);
  const findInput = () => {
    input = selkiesInput(frame);
    if (input === null) return;
    clearInterval(poll);
    observer.observe(input.element, {
      attributes: true,
      attributeFilter: ["style"],
    });
    sync();
  };
  const poll = setInterval(findInput, INPUT_POLL_MS);
  findInput();

  doc.addEventListener("pointerlockchange", onLockChange);
  doc.addEventListener("mousedown", onMouseDown, true);
  const win = afterClick ? frame.contentWindow : null;
  if (afterClick) {
    doc.addEventListener("mouseleave", onMouseLeave);
    win?.addEventListener("keydown", onKeyDown, true);
  }
  return () => {
    clearInterval(poll);
    clearTimeout(released);
    observer.disconnect();
    doc.removeEventListener("pointerlockchange", onLockChange);
    doc.removeEventListener("mousedown", onMouseDown, true);
    doc.removeEventListener("mouseleave", onMouseLeave);
    try {
      win?.removeEventListener("keydown", onKeyDown, true);
    } catch {
      // окно уже выгружено.
    }
    for (const timer of timers) clearTimeout(timer);
    releasing?.();
    unlockPointer(frame);
  };
}

/**
 * `afterClick` — режим окна: мышь захватываем только после клика по игре, а Esc, который браузер
 * тратит на отпускание мыши, передаём игре. Образу без метки «курсор спрятан» верить нельзя.
 */
export const followGameCursor = (
  frame: HTMLIFrameElement,
  { afterClick = false }: { readonly afterClick?: boolean } = {},
): (() => void) =>
  onFrameDocument(frame, (doc) =>
    afterClick && !reportsHiddenCursor(frame)
      ? () => {}
      : followDocument(frame, doc, afterClick),
  );
