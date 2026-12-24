// Решения владельца: обучение полному экрану — шаг 1 плашка «Играй на весь экран», шаг 2 при
// первом входе «Чтобы выйти — зажми Esc» (`fullscreenTutorialSeen`); шаг 3 — подсказка у меню и
// обход его разделов при первом открытии (`menuTourSeen`). После перерыва (`TUTORIAL_BREAK_MS`)
// обучение и обход повторяются раз за сессию. В полном экране с мышью «Меню» нет: мышь захвачена
// кликом по игре и до кнопки не дотянуться; на сенсорном экране без мыши и при экранном геймпаде
// кнопка остаётся.
// Панель и диалог порталятся в `rootRef`: в полном экране браузер показывает только поддерево
// полноэкранного элемента. Закрылись — фокус обратно в стрим.
// В приложении уход с экрана сессии в игровом полном экране — выход из него: иначе на macOS Dock
// и Cmd+Tab остаются выключенными.
import { isEgsAppId, isOwnAppId } from "@cg/rpc";
import { Maximize, Menu, Minimize, X } from "lucide-react";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/shared/ui/alert-dialog";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { isDesktop } from "@/shared/lib/desktop";
import {
  GamepadToggle,
  type ScreenGamepadController,
  primaryTouch,
  touchOnly,
} from "@/features/gamepad";
import {
  canFullscreen,
  enterFullscreen,
  escHold,
  escHoldExits,
  exitGameFullscreen,
  focusStream,
  lockPointerOnClick,
  watchEscape,
} from "@/features/session/fullscreen";
import {
  followGameCursor,
  reportsHiddenCursor,
} from "@/features/session/gameCursor";
import { physicalKeysInFrame } from "@/features/session/physicalKeys";
import { usePrefersReducedMotion } from "@/shared/lib/usePrefersReducedMotion";
import type { StreamSettingsControl } from "@/features/session/useStreamSettings";
import { cn } from "@/shared/lib/utils";
import { EscPrompt, type EscPromptState } from "./EscPrompt";
import type { DeskGame } from "./desk/parts";
import { PhoneDesk } from "./desk/PhoneDesk";
import { PhoneMenu } from "./desk/PhoneMenu";
import { type DeskStream, PlayDesk } from "./desk/PlayDesk";
import { type DeskMode, usePhoneLandscape } from "./desk/useDesk";
import type { PlayedClock } from "./PlayedTime";
import { noQualityLimits, type QualityLimits } from "./QualityControls";
import { SessionMenu } from "./SessionMenu";
import type { ShareController } from "@/features/share";
import type { WindowsController } from "./useSessionWindows";

/**
 * Полупрозрачная квадратная кнопка поверх игры: ярче при наведении и фокусе. Клики берут
 * только сами кнопки — контейнер сквозной.
 */
const overlayButton =
  "pointer-events-auto size-[34px] opacity-60 hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100";

const hintClassName =
  "pointer-events-auto rounded-md border border-brand-cyan/40 bg-black/70 text-sm text-brand-text shadow-lg hover:border-brand-cyan";

/** Сколько держится шаг 2 обучения («Чтобы выйти — зажми Esc») после первого входа в полный экран. */
const TUTORIAL_STEP2_MS = 6_000;

/** 14 дней. */
export const TUTORIAL_BREAK_MS = 14 * 24 * 60 * 60 * 1000;

/** Не играл совсем — не перерыв: обучение тогда и так не пройдено. */
export const afterBreak = (
  previousPlayedAt: string | null,
  now: number,
): boolean =>
  previousPlayedAt !== null &&
  now - Date.parse(previousPlayedAt) > TUTORIAL_BREAK_MS;

const ESC_PROMPT_LINGER_MS = 3_000;

export function SessionControls({
  control,
  gameName,
  played,
  onExit,
  rootRef,
  frameRef,
  returning = false,
  limits = noQualityLimits,
  share,
  windows,
  gamepad,
  fullscreen,
  game,
  desk,
  stream,
  onTutorialDone,
}: {
  control: StreamSettingsControl;
  gameName: string;
  played: PlayedClock;
  onExit: () => void;
  /** Корень экрана сессии: его разворачиваем на весь экран, в него порталим панель и диалог. */
  rootRef: RefObject<HTMLElement | null>;
  frameRef: RefObject<HTMLIFrameElement | null>;
  /** `afterBreak` — обучение ещё раз, даже пройденное. */
  returning?: boolean;
  /** План не загрузился — `noQualityLimits`. */
  limits?: QualityLimits;
  /** Нет — раздела «Поделиться» нет. */
  share?: ShareController;
  /** Нет — раздела «Окна» нет. */
  windows?: WindowsController;
  /** Нет или недоступен (не сенсорный экран) — ни кнопки, ни раздела меню. */
  gamepad?: ScreenGamepadController;
  /** Из `useIsFullscreen` экрана: второй такой хук выходил бы из полного экрана дважды. */
  fullscreen: boolean;
  /** Панели вокруг игры вместо кнопок поверх неё; `null` — не помещаются или полный экран. */
  desk: DeskMode | null;
  game: DeskGame;
  stream: DeskStream;
  /** Дошли до конца: последний шаг обхода меню или подсказка «зажми Esc». */
  onTutorialDone?: () => void;
}) {
  const { settings, loaded, update } = control;
  const touch = gamepad?.available ?? false;
  const reducedMotion = usePrefersReducedMotion();
  const phoneLandscape = usePhoneLandscape();
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Панель закрылась ради диалога выхода — фокус берёт диалог, не стрим. Ref, а не состояние:
  // Radix зовёт `onCloseAutoFocus` таймером уже после размонтирования панели.
  const toConfirm = useRef(false);
  // Обучение в этой сессии уже было (вошёл в полный экран или нажал ×) — второй раз не показываем,
  // даже если признак ещё не записан или игрок вернулся после перерыва.
  const [tutorialDone, setTutorialDone] = useState(false);
  // На iPhone полного экрана нет — и учить ему нечему.
  const [replay, setReplay] = useState(false);
  const tutorial =
    loaded &&
    (!touch || canFullscreen()) &&
    (replay ||
      (!tutorialDone && (!settings.fullscreenTutorialSeen || returning)));
  const finishTutorial = () => {
    setTutorialDone(true);
    setReplay(false);
    if (!settings.fullscreenTutorialSeen)
      update({ fullscreenTutorialSeen: true });
  };
  // Пока признак не загрузился — ни подсказки, ни обхода: не мигать у тех, кто его прошёл.
  const [tourDone, setTourDone] = useState(false);
  const tourPending =
    loaded && !tourDone && (!settings.menuTourSeen || returning);
  const [tourStep, setTourStep] = useState<number | null>(null);
  const hint = tourPending && !tutorial && !fullscreen;
  const gamepadVisible = gamepad?.visible ?? false;
  const editingGamepad = gamepad?.editing ?? false;
  const menuHidden =
    desk !== null ||
    editingGamepad ||
    (fullscreen && !primaryTouch() && !gamepadVisible);
  const holdable = escHoldExits();
  const [tutorialStep2, setTutorialStep2] = useState(false);
  const [esc, setEsc] = useState<EscPromptState | null>(null);

  // Закрыли обход посреди — он тоже пройден. Признак пишем только если его нет: после перерыва он уже `true`.
  const onMenuOpenChange = (open: boolean) => {
    setMenuOpen(open);
    if (!open) return;
    setTourStep(tourPending ? 0 : null);
    if (!tourPending) return;
    setTourDone(true);
    if (!settings.menuTourSeen) update({ menuTourSeen: true });
  };

  // Признак и `update` — через ref: их смена (запись признака) не должна снимать таймер шага 2.
  const tutorialRef = useRef(tutorial);
  tutorialRef.current = tutorial;
  const finishRef = useRef(finishTutorial);
  finishRef.current = finishTutorial;
  const doneRef = useRef(onTutorialDone);
  doneRef.current = onTutorialDone;
  // Ref, а не состояние: Esc по подсказке и таймер не должны засчитать её дважды.
  const stepTwoShown = useRef(false);
  const completeStepTwo = useCallback(() => {
    if (!stepTwoShown.current) return;
    stepTwoShown.current = false;
    setTutorialStep2(false);
    doneRef.current?.();
  }, []);
  useEffect(() => {
    if (!fullscreen) {
      setTutorialStep2(false);
      return;
    }
    if (!tutorialRef.current) return;
    finishRef.current();
    if (touchOnly()) return;
    setTutorialStep2(true);
    stepTwoShown.current = true;
    const timer = setTimeout(completeStepTwo, TUTORIAL_STEP2_MS);
    return () => {
      clearTimeout(timer);
      stepTwoShown.current = false;
    };
  }, [fullscreen, completeStepTwo]);

  // Без захвата клавиш Esc выходит сразу — полоске не успеть. Выход по удержанию в приложении —
  // наш `escHold`, в браузере его делает сам Chrome.
  useEffect(() => {
    const frame = frameRef.current;
    if (!fullscreen || !holdable || frame === null) return;
    let hide: ReturnType<typeof setTimeout> | undefined;
    const hold = isDesktop()
      ? escHold(() => void exitGameFullscreen())
      : undefined;
    const stop = watchEscape(frame, {
      onDown: () => {
        hold?.down();
        clearTimeout(hide);
        completeStepTwo();
        setEsc((prev) => ({
          mode: "pressed",
          holding: true,
          press: (prev?.mode === "pressed" ? prev.press : 0) + 1,
        }));
      },
      onUp: () => {
        hold?.up();
        setEsc((prev) =>
          prev?.mode === "pressed" ? { ...prev, holding: false } : prev,
        );
        clearTimeout(hide);
        hide = setTimeout(() => setEsc(null), ESC_PROMPT_LINGER_MS);
      },
    });
    return () => {
      stop();
      hold?.stop();
      clearTimeout(hide);
      setEsc(null);
    };
  }, [fullscreen, holdable, frameRef, completeStepTwo]);

  // Через ref: выход нужен только при размонтировании, а не при каждой смене `fullscreen`.
  const fullscreenRef = useRef(fullscreen);
  fullscreenRef.current = fullscreen;
  useEffect(
    () => () => {
      if (fullscreenRef.current && isDesktop()) void exitGameFullscreen();
    },
    [],
  );

  const goFullscreen = () => {
    const root = rootRef.current;
    if (root === null) return;
    // Отказ браузера (нет жеста, политика) — остаёмся в окне.
    enterFullscreen(root, frameRef.current, {
      lockMouse: !gamepadVisible && desk !== "phone",
    }).catch(() => {});
  };

  const replayTutorial = () => {
    setReplay(true);
    goFullscreen();
  };

  const escPrompt: EscPromptState | null = !fullscreen
    ? null
    : (esc ?? (tutorialStep2 ? { mode: "tutorial" } : null));

  // Сменился режим или показали экранный геймпад — мышь отпускаем.
  useEffect(() => {
    const frame = frameRef.current;
    if (gamepadVisible || frame === null) return;
    if (!fullscreen) {
      if (!settings.windowMouseCapture || primaryTouch()) return;
      return followGameCursor(frame, { afterClick: true });
    }
    return settings.browserCursor && reportsHiddenCursor(frame)
      ? followGameCursor(frame)
      : lockPointerOnClick(frame);
  }, [
    fullscreen,
    gamepadVisible,
    frameRef,
    settings.browserCursor,
    settings.windowMouseCapture,
  ]);

  // Переключатель читается на каждое нажатие — переподписываться на его смену не нужно.
  const localLayoutRef = useRef(settings.localLayout);
  localLayoutRef.current = settings.localLayout;
  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    return physicalKeysInFrame(frame, () => !localLayoutRef.current);
  }, [frameRef]);

  // Кнопка ушла вместе с открытой панелью — после выхода из полного экрана панель сама не всплывает.
  useEffect(() => {
    if (menuHidden) setMenuOpen(false);
  }, [menuHidden]);

  // Клик по игре уводит фокус в iframe — до документа страницы не доходит ни `pointerdown`,
  // ни `focusin`, и Radix «клика мимо» не видит. Видно только потерю фокуса окном страницы.
  useEffect(() => {
    if (!menuOpen) return;
    const onBlur = () => setMenuOpen(false);
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [menuOpen]);

  const returnFocus = (event: Event) => {
    event.preventDefault();
    focusStream(frameRef.current);
  };

  const tutorialChip = tutorial && (
    <div className={cn(hintClassName, "flex items-center")}>
      <button
        type="button"
        onClick={goFullscreen}
        className="cursor-pointer py-1.5 pl-3"
      >
        Играй <strong className="text-brand-cyan">на весь экран</strong> →
      </button>
      <button
        type="button"
        aria-label="Скрыть подсказку"
        onClick={finishTutorial}
        className="cursor-pointer px-2 py-1.5 text-muted-foreground hover:text-brand-text"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );

  const panels = {
    game,
    gameName,
    played,
    settings,
    onChange: update,
    limits,
    share,
    windows,
    gamepad,
    rootRef,
  };

  return (
    <>
      {/* Сквозной контейнер: щели между кнопками и плашки подсказок не перехватывают клики по
        игре (иначе клик уводит фокус из стрима и клавиши перестают доходить до игры). */}
      <div className="pointer-events-none absolute top-3 right-3 z-30 flex flex-col items-end gap-2">
        <div data-testid="menu-row" className="flex items-center gap-2">
          {/* Подсказку жмут вместо кнопки — она открывает меню; фокус из стрима меню вернёт, закрывшись. */}
          {hint && !menuHidden && (
            <button
              type="button"
              onClick={() => onMenuOpenChange(true)}
              className={cn(hintClassName, "cursor-pointer px-3 py-1.5")}
            >
              Здесь <strong className="text-brand-cyan">настройки игры</strong>{" "}
              и выход
            </button>
          )}
          {/* На сенсорном экране всё в один ряд: ниже лежат RB и RT экранного геймпада. */}
          {touch && !menuHidden && (
            <>
              {!fullscreen && tutorialChip}
              {gamepad !== undefined && (
                <GamepadToggle
                  gamepad={gamepad}
                  onToggled={() => focusStream(frameRef.current)}
                  className={overlayButton}
                />
              )}
              {(fullscreen || canFullscreen()) && (
                <Button
                  variant="secondary"
                  size="icon"
                  aria-label={
                    fullscreen ? "Выйти из полного экрана" : "На весь экран"
                  }
                  className={overlayButton}
                  onClick={() =>
                    fullscreen ? void exitGameFullscreen() : goFullscreen()
                  }
                >
                  {fullscreen ? <Minimize /> : <Maximize />}
                </Button>
              )}
            </>
          )}
          {!menuHidden && (
            <Popover
              open={menuOpen && !phoneLandscape}
              onOpenChange={onMenuOpenChange}
            >
              <div className="relative">
                {hint && (
                  <span
                    aria-hidden
                    className={cn(
                      "pointer-events-none absolute -inset-1 rounded-lg ring-2 ring-brand-cyan",
                      !reducedMotion && "animate-pulse",
                    )}
                  />
                )}
                <PopoverTrigger asChild>
                  <Button
                    variant="secondary"
                    size="icon"
                    aria-label="Меню"
                    className={overlayButton}
                  >
                    <Menu />
                  </Button>
                </PopoverTrigger>
              </div>
              <PopoverContent
                container={rootRef.current}
                align="end"
                sideOffset={8}
                // Длинный список окон на низком экране: меню прокручивается, а не уходит за край.
                className="max-h-(--radix-popover-content-available-height) w-[300px] overflow-y-auto"
                // В полном экране Esc (захваченный) — клавиша игры, а не «закрыть меню».
                onEscapeKeyDown={(event) => {
                  if (fullscreen) event.preventDefault();
                }}
                onCloseAutoFocus={(event) => {
                  if (toConfirm.current) {
                    toConfirm.current = false;
                    event.preventDefault();
                    return;
                  }
                  returnFocus(event);
                }}
              >
                <SessionMenu
                  gameName={gameName}
                  played={played}
                  settings={settings}
                  onChange={update}
                  limits={limits}
                  onEndGame={() => {
                    toConfirm.current = true;
                    setMenuOpen(false);
                    setConfirmOpen(true);
                  }}
                  tourStep={tourStep}
                  onTourStep={setTourStep}
                  onTourDone={onTutorialDone}
                  onTutorial={() => setTourStep(0)}
                  {...(share !== undefined ? { share } : {})}
                  {...(windows !== undefined ? { windows } : {})}
                  {...(touch && gamepad !== undefined
                    ? {
                        gamepad: {
                          on: gamepad.on,
                          landscape: gamepad.landscape,
                          toggle: gamepad.toggle,
                          edit: () => {
                            setMenuOpen(false);
                            gamepad.edit();
                          },
                        },
                      }
                    : {})}
                />
              </PopoverContent>
            </Popover>
          )}
        </div>
        {!fullscreen && !touch && desk === null && (
          <div data-testid="fullscreen-row" className="flex items-center gap-2">
            {tutorialChip}
            <Button
              variant="secondary"
              size="sm"
              className="pointer-events-auto h-[34px] opacity-60 hover:opacity-100 focus-visible:opacity-100"
              onClick={goFullscreen}
            >
              <Maximize />
              На весь экран
            </Button>
          </div>
        )}
        {/* Приложение на сенсорном экране без клавиатуры: удержать Esc нечем, а жестов выхода,
            как у браузера, у окна нет. */}
        {fullscreen && !touch && isDesktop() && touchOnly() && (
          <Button
            variant="secondary"
            size="sm"
            className="pointer-events-auto h-[34px] self-start opacity-60 hover:opacity-100 focus-visible:opacity-100"
            onClick={() => void exitGameFullscreen()}
          >
            <Minimize />
            Выйти из полного экрана
          </Button>
        )}
        <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <AlertDialogContent
            container={rootRef.current}
            onCloseAutoFocus={returnFocus}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>
                Закончить игру? Прогресс сохранится.
              </AlertDialogTitle>
              <AlertDialogDescription>
                {isEgsAppId(game.appId) || isOwnAppId(game.appId)
                  ? "Игра закроется, сохранения останутся у нас."
                  : "Игра закроется, сохранения синхронизируются со Steam Cloud."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Продолжить играть</AlertDialogCancel>
              <AlertDialogAction onClick={onExit}>
                Закончить игру
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
      {phoneLandscape && menuOpen && !menuHidden && (
        <PhoneMenu
          {...panels}
          escapeCloses={!fullscreen}
          onClose={() => {
            setMenuOpen(false);
            focusStream(frameRef.current);
          }}
          onEditGamepad={() => {
            setMenuOpen(false);
            gamepad?.edit();
          }}
          onEndGame={() => {
            setMenuOpen(false);
            setConfirmOpen(true);
          }}
        />
      )}
      {desk === "phone" && (
        <PhoneDesk
          {...panels}
          frameRef={frameRef}
          onFullscreen={canFullscreen() ? goFullscreen : undefined}
          onEndGame={() => setConfirmOpen(true)}
        />
      )}
      {desk === "wide" && (
        <PlayDesk
          {...panels}
          stream={stream}
          frameRef={frameRef}
          onFullscreen={goFullscreen}
          // Обучение — про Esc: без клавиатуры его не показать.
          onTutorial={touchOnly() ? undefined : replayTutorial}
          onEndGame={() => setConfirmOpen(true)}
        />
      )}
      {escPrompt !== null && (
        <EscPrompt
          state={escPrompt}
          holdable={holdable}
          reducedMotion={reducedMotion}
        />
      )}
    </>
  );
}
