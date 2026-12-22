# Сообщает клиенту Selkies, что игра спрятала курсор: по этому сигналу сайт захватывает мышь
# (apps/web/src/features/session/gameCursor.ts). Ставится в пакет selkies, подключает его
# hidden-cursor.patch.
#
# Wine и SDL прячут курсор прозрачной картинкой 1x1. Через Xwayland и labwc она доходит до pixelflux
# поверхностью без буфера, и тот молча оставляет у клиента прежний курсор. XFixes на Xwayland видит
# настоящую картинку.
import logging
import os
import threading
import time

logger = logging.getLogger("hidden_cursor")

HIDDEN = {"curdata": "", "width": 0, "height": 0, "hotx": 0, "hoty": 0, "handle": 0}

RETRY_S = 1.0


class CursorGate:
    """Картинки pixelflux и видимость XFixes идут из разных потоков в любом порядке: пока курсор
    спрятан, картинку только запоминаем, иначе опоздавшая показала бы его снова. Все вызовы — из
    цикла asyncio."""

    def __init__(self, send):
        self._send = send
        self._last = None
        self._blank = False

    def image(self, payload):
        self._last = payload
        if not self._blank:
            self._send(payload)

    def blank(self, value):
        if value == self._blank:
            return
        self._blank = value
        if value:
            self._send(HIDDEN)
        elif self._last is not None:
            self._send(self._last)


def is_blank(pixels):
    """Пиксели XFixes — ARGB; прозрачная картинка — курсор спрятан."""
    return not any(pixel >> 24 for pixel in pixels)


def _watch(report):
    from .Xlib import display
    from .Xlib.ext import xfixes

    connection = display.Display(os.environ.get("DISPLAY") or ":0")
    try:
        connection.xfixes_query_version()
        root = connection.screen().root
        connection.xfixes_select_cursor_input(
            root, xfixes.XFixesDisplayCursorNotifyMask
        )
        while True:
            report(is_blank(connection.xfixes_get_cursor_image(root).cursor_image))
            connection.next_event()
            while connection.pending_events():
                connection.next_event()
    finally:
        connection.close()


def start(loop, gate):
    """Xwayland поднимается позже Selkies и может перезапуститься — подключаемся заново."""

    def report(value):
        loop.call_soon_threadsafe(gate.blank, value)

    def run():
        logged = None
        while not loop.is_closed():
            try:
                _watch(report)
            except Exception as error:
                # Повтор каждую секунду: одну и ту же ошибку пишем в лог один раз.
                if repr(error) != logged:
                    logged = repr(error)
                    logger.warning("cursor watch: %s", logged)
            try:
                # Не знаем — считаем видимым: у сайта остаётся ручной захват мыши.
                report(False)
            except RuntimeError:
                return
            time.sleep(RETRY_S)

    threading.Thread(target=run, name="hidden-cursor", daemon=True).start()
