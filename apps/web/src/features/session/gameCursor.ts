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

function followDocument(
  frame: HTMLIFrameElement,
  win: Window,
  doc: Document,
): () => void {
  let input: ReturnType<typeof selkiesInput> = null;
  /** Не `null` — мышь отпускаем мы, браузер ещё не подтвердил. */
  let releasing: (() => void) | null = null;

  const hidden = () =>
    (input?.element as HTMLElement | undefined)?.style.cursor === "none";

  const sync = () => {
    if (input === null || releasing !== null) return;
    const locked = doc.pointerLockElement != null;
    if (hidden() && !locked) lockPointer(frame);
    if (!hidden() && locked) {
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
    // Мышь отпустил сам игрок — силой не возвращаем, только по клику.
    if (releasing === null) return;
    releasing();
    releasing = null;
    sync();
  };

  // Без жеста игрока браузер может отказать в захвате — клик его даёт.
  const onMouseDown = () => {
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

  // На окне, а не на документе: обработчик Selkies висит на документе и должен отработать раньше,
  // чем вернётся `resetKeyboard`.
  win.addEventListener("pointerlockchange", onLockChange);
  doc.addEventListener("mousedown", onMouseDown, true);
  return () => {
    clearInterval(poll);
    observer.disconnect();
    win.removeEventListener("pointerlockchange", onLockChange);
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
      const { contentWindow: win, contentDocument: doc } = frame;
      if (win !== null && doc !== null)
        detach = followDocument(frame, win, doc);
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
