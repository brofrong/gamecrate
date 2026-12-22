// Курсор игры в полном экране. Selkies ставит его картинку CSS-курсором на элементе ввода, и её
// рисует браузер — без задержки видео; `none` — игра курсор спрятала. С захваченной мышью CSS-курсора
// нет, Selkies переключает его в видео. Поэтому захват держим, только пока курсор спрятан: тогда игра
// крутит камеру и ждёт движение, а не положение.
import {
  lockPointer,
  selkiesInput,
  unlockPointer,
} from "@/features/session/fullscreen";

/** Selkies создаёт ввод не сразу после загрузки документа, события об этом нет. */
const INPUT_POLL_MS = 250;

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

function followDocument(frame: HTMLIFrameElement, doc: Document): () => void {
  let input: ReturnType<typeof selkiesInput> = null;
  /** Не `null` — мышь отпускаем мы, браузер ещё не подтвердил. */
  let releasing: (() => void) | null = null;
  let released: ReturnType<typeof setTimeout> | undefined;
  /** Игрок захватил мышь сам (Ctrl+Shift+клик) — держим, даже если курсор виден. */
  let manual = false;

  const hidden = () =>
    (input?.element as HTMLElement | undefined)?.style.cursor === "none";

  const sync = () => {
    if (input === null || releasing !== null) return;
    const locked = doc.pointerLockElement != null;
    if (hidden() && !locked) lockPointer(frame);
    if (!hidden() && locked && !manual) {
      releasing = keepKeysPressed(input);
      unlockPointer(frame);
    }
  };

  const onLockChange = () => {
    if (doc.pointerLockElement != null) {
      // Захват могли одобрить, когда игра курсор уже показала.
      sync();
      return;
    }
    manual = false;
    // Мышь отпустил сам игрок — силой не возвращаем, только по клику.
    if (releasing === null) return;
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
  return () => {
    clearInterval(poll);
    clearTimeout(released);
    observer.disconnect();
    doc.removeEventListener("pointerlockchange", onLockChange);
    doc.removeEventListener("mousedown", onMouseDown, true);
    releasing?.();
    unlockPointer(frame);
  };
}

export function followGameCursor(frame: HTMLIFrameElement): () => void {
  let detach = () => {};
  const attach = () => {
    detach();
    detach = () => {};
    try {
      const doc = frame.contentDocument;
      if (doc !== null) detach = followDocument(frame, doc);
    } catch {
      // окно iframe выгружается/недоступно — следующая загрузка подпишет заново.
    }
  };

  attach();
  frame.addEventListener("load", attach);
  return () => {
    frame.removeEventListener("load", attach);
    detach();
  };
}
