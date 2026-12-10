# check=skip=SecretsUsedInArgOrEnv
# (SELKIES_ENABLE_BASIC_AUTH=false — не секрет, а выключатель)
# Общий ARG для стадии ge-proton-builder и основного образа объявляется до первого FROM.
ARG GE_PROTON=GE-Proton11-17
ARG LEGENDARY=0.21.1

# GE-Proton — отдельной стадией: архив ~600 МБ иначе остался бы в истории образа. Верхний каталог
# архива — с суффиксом -x86_64, поэтому --strip-components=1, а не путь по версии.
FROM debian:bookworm-slim AS ge-proton-builder
ARG GE_PROTON
ADD --checksum=sha256:2ea856b78585da26858095001c2f41daae4b418c024d26aa752e7b260fe94c78 \
    https://github.com/GloriousEggroll/proton-ge-custom/releases/download/${GE_PROTON}/${GE_PROTON}-x86_64.tar.gz \
    /tmp/ge-proton.tar.gz
RUN mkdir -p /opt/ge-proton \
    && tar xzf /tmp/ge-proton.tar.gz --strip-components=1 -C /opt/ge-proton \
    && rm /tmp/ge-proton.tar.gz \
    && test -x /opt/ge-proton/proton && test -f /opt/ge-proton/version
#
# Образ сессии — киоск: Selkies 2.0 base + labwc + Steam; игра стартует из автостарта labwc.
# Собирается под версию драйвера хоста (deploy/build-session-image.sh) → cg-session:<NV_VER>[-<суффикс>].
# Контекст сборки: этот каталог + nv/x — распакованный NVIDIA-Linux-x86_64-<NV_VER>.run (--extract-only).
#
# Контракт окружения контейнера (задаёт агент):
#   CG_APP_ID                     appid игры для автозапуска (пусто — cg-launch ничего не запускает)
#   CG_GAME                       путь к run своей игры в /opt/cg-game (вместо CG_APP_ID, без Steam)
#   CG_MODE=install               установщик: только клиент Steam, без игры
#   SELKIES_WEBRTC_UDP_MUX_PORT   UDP-порт слота (публикуется наружу 1:1)
#   SELKIES_WEBRTC_PUBLIC_IP      публичный IP воркера
#   PASSWD                        пароль ubuntu, случайный (при no-new-privileges не применяется)
# Дом пользователя — слой контейнера; ~/.local/share/Steam (клиент Steam) и
# ~/.local/share/Steam/steamapps (библиотека) — overlay-тома сессии; профиль (вход Steam, сохранения)
# агент кладёт в созданный контейнер до старта и снимает cg-profile-pack при остановке.
# На Debian в контейнер пробрасывается GBM-бэкенд NVIDIA (libnvidia-allocator), см. README.md.
#
# База по digest: ghcr.io/selkies-project/selkies/base:2.0.0-ubuntu26.04 — без рабочего стола и Steam.
FROM ghcr.io/selkies-project/selkies/base@sha256:191428b47ee11e6670547a5012a2a939c1b4df257a0a5293c226ab337c8a4723
ARG NV_VER=550.163.01
# Глобальный ARG не виден стадии без повторного объявления.
ARG GE_PROTON
ARG LEGENDARY
USER root

# Наш патч Selkies 2.0.0: клавиатура у нескольких токенов (`kb_control`), мышь у одного
# (`mk_control`). Не наложился или тест упал — сборка падает. `git apply`: patch в базе нет, а git
# apply без fuzz и атомарный. При смене base патч надо перенести (README.md, «selkies/»).
COPY selkies/ /tmp/selkies-patch/
RUN set -eu; \
    pkg="$(python3 -B -c 'import os, selkies; print(os.path.dirname(selkies.__file__))')"; \
    cd "$pkg"; \
    git apply -p3 --verbose /tmp/selkies-patch/shared-keyboard.patch; \
    cd /; \
    SELKIES_PATH="$(dirname "$pkg")" python3 -I -B /tmp/selkies-patch/test_shared_keyboard.py; \
    rm -rf /tmp/selkies-patch
LABEL ru.gamecrate.selkies.shared-keyboard="1"

# Steam из репозитория Valve: steam-installer из multiverse висит на диалоге zenity и ставит клиент
# в ~/.steam/debian-installation, а не в ~/.local/share/Steam.
COPY --chmod=0644 vendor/steam.gpg /usr/share/keyrings/steam.gpg
COPY --chmod=0644 vendor/steam-stable.list /etc/apt/sources.list.d/steam-stable.list

# proot-bwrap заменяет bwrap для pressure-vessel и steamwebhelper: user namespaces в контейнере нет.
# proot из apt (5.4.0) не годится — старый оставляет свой файл в AT_EXECFN, и многофункциональные
# coreutils Ubuntu 25.10+ не узнают себя; нужен ≥ 5.5.0. proot-bwrap ищет proot рядом с собой.
COPY --chmod=0755 vendor/proot vendor/proot-bwrap /usr/local/bin/

# python3-gi — для cg-nm-stub; libfakechroot (обе архитектуры) — запасной режим proot-bwrap, им идёт
# steamwebhelper; libtalloc2 — для proot. steam и steamdeps уводятся dpkg-divert: steam — с
# BWRAP=proot-bwrap, steamdeps — exit 0 (ставить зависимости некому). xterm — зависимость
# steam-launcher, удаляется с --force-depends: apt в готовом образе никто не запускает.
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
         steam-launcher steam-libs-amd64 steam-libs-i386:i386 \
         python3-gi gir1.2-glib-2.0 \
         libfakechroot:amd64 libfakechroot:i386 libtalloc2 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && dpkg --purge --force-depends xterm \
    && ! command -v xterm >/dev/null && ! command -v x-terminal-emulator >/dev/null \
    && dpkg-divert --local --rename --add /usr/bin/steam \
    && dpkg-divert --local --rename --add /usr/bin/steamdeps \
    && ln -sfn bin_steam.sh /usr/lib/steam/steam \
    && /usr/local/bin/proot --version >/dev/null
COPY --chmod=0755 vendor/steam vendor/steamdeps /usr/bin/

# Клиент Steam 32-битный, а NVIDIA Container Toolkit прокидывает только 64-битные библиотеки.
# Версия должна совпадать с драйвером хоста.
COPY nv/x/32/libGLX_nvidia.so.${NV_VER} \
     nv/x/32/libEGL_nvidia.so.${NV_VER} \
     nv/x/32/libGLESv1_CM_nvidia.so.${NV_VER} \
     nv/x/32/libGLESv2_nvidia.so.${NV_VER} \
     nv/x/32/libnvidia-glcore.so.${NV_VER} \
     nv/x/32/libnvidia-glsi.so.${NV_VER} \
     nv/x/32/libnvidia-tls.so.${NV_VER} \
     nv/x/32/libnvidia-eglcore.so.${NV_VER} \
     nv/x/32/libnvidia-glvkspirv.so.${NV_VER} \
     nv/x/32/libnvidia-gpucomp.so.${NV_VER} \
     nv/x/32/libnvidia-allocator.so.${NV_VER} \
     nv/x/32/libnvidia-ml.so.${NV_VER} \
     nv/x/32/libcuda.so.${NV_VER} \
     /usr/lib/i386-linux-gnu/
COPY nv/x/32/libvdpau_nvidia.so.${NV_VER} /usr/lib/i386-linux-gnu/vdpau/
RUN ldconfig && ls -l /usr/lib/i386-linux-gnu/libGLX_nvidia.so.0

# Игра стартует из автостарта labwc: только там есть LD_PRELOAD интерпозера ввода Selkies (без него
# Steam не видит геймпад) и DISPLAY Xwayland. Сессионная шина — по фиксированному адресу
# ${XDG_RUNTIME_DIR}/bus, его же ставит cg-session-exec. Конфиг — в /etc/xdg, ~/.config — профиль игрока.
COPY --chmod=0755 cg-launch /usr/local/bin/cg-launch
COPY --chmod=0755 labwc/autostart /etc/xdg/labwc/autostart
COPY --chmod=0644 labwc/rc.xml /etc/xdg/labwc/rc.xml

# Агент зовёт их `docker exec`: штатное закрытие Steam, затем снятие профиля.
COPY --chmod=0755 cg-profile-pack cg-steam-shutdown cg-session-exec /usr/local/bin/

# Этап запуска для экрана загрузки — агент зовёт `docker exec` раз в 2 с.
COPY --chmod=0755 cg-session-stage /usr/local/bin/

# Код выхода игры → /tmp/cg-game-exit; Steam зовёт обёртку через LaunchOptions из localconfig.vdf.
COPY --chmod=0755 cg-game-exit /usr/local/bin/

# steamrt64 под fakechroot зовёт steam-runtime-launch-client через execvpe по PATH=/usr/bin:/bin,
# а execvpe libfakechroot не перехватывает — ядро ищет в настоящем корне. Без ссылки игра сразу
# закрывается: «Failed to execute process: 2» в logs/console-linux.txt. Висящая ссылка безвредна.
RUN ln -s /home/ubuntu/.local/share/Steam/steamrt64/pv-runtime/steam-runtime-steamrt/pressure-vessel/bin/steam-runtime-launch-client \
        /usr/bin/steam-runtime-launch-client

# Заглушка NetworkManager: без неё Steam перед каждым входом ждёт сеть 20 с. Служба s6 — от
# ubuntu, как службы базы.
COPY --chmod=0755 cg-nm-stub /usr/local/bin/cg-nm-stub
COPY --chmod=0644 cg-nm-stub.conf /etc/dbus-1/system.d/cg-nm-stub.conf
COPY --chown=1000:1000 --chmod=0755 cg-nm-stub.run /etc/service/cg-nm-stub/run
COPY --chown=1000:1000 --chmod=0755 cg-nm-stub.finish /etc/service/cg-nm-stub/finish

# Каталоги дома заранее, владелец ubuntu: недостающие точки монтирования и родителей записей архива
# профиля Docker создаёт от root, и Steam молча выходит (`bin_steam.sh: ln: Permission denied`).
# install -d даёт владельца только последнему каталогу пути — родители перечислены по одному.
RUN install -d -o 1000 -g 1000 \
      /home/ubuntu/.local \
      /home/ubuntu/.local/share \
      /home/ubuntu/.local/share/Steam \
      /home/ubuntu/.local/share/Steam/steamapps \
      /home/ubuntu/.steam

# EGS: Legendary + GE-Proton для Windows-игр без Steam. Контракт путей — в cg-egs-launch.
COPY --from=ge-proton-builder /opt/ge-proton /opt/ge-proton

# Ссылка сразу на legendary-gl/legendary: со старого derrod/ GitHub отвечает 301, а ADD редиректы
# не читает. Готовый бинарник — без Python в образе.
ADD --chmod=0755 --checksum=sha256:dbed33bbe96031e65858233e4badf0a1d401bb6cb0cc995d1237cf3a0c826a45 \
    https://github.com/legendary-gl/legendary/releases/download/${LEGENDARY}/legendary_linux_x64 \
    /usr/local/bin/legendary

# Код обмена Epic и состояние Legendary — вне дома, чтобы не попасть в снимок профиля.
RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/cg-egs

COPY --chmod=0755 cg-egs-launch cg-egs-install cg-egs-close cg-egs-meta /usr/local/bin/

# PATH с тем же хвостом, что у selkies-egl-desktop:26.04 (в base его нет).
ENV PATH="${PATH}:/usr/local/games:/usr/games"

# Слотовые SELKIES_WEBRTC_UDP_MUX_PORT и SELKIES_WEBRTC_PUBLIC_IP задаёт агент.
# SELKIES_ENABLE_DUAL_MODE=false — клиент не может переключить медиа на websockets (TCP), только WebRTC/UDP.
# SELKIES_WAYLAND_X11_FALLBACK=false — без nvidia-drm modeset=1 не уходить молча на X11. База при
# этом не падает, а композитит программно («compositing in software»); здоровая сессия — в логе
# «Zero-copy capture ... encoded in place on NVENC».
# Битрейт: `SELKIES_CONGESTION_CONTROL=true` — подстройка под сеть по отчётам WebRTC, цена —
# постоянный потолок из меню сессии; «Авто» устанавливает фиксированные 20 Мбит/с.
ENV TZ=Europe/Moscow \
    NVIDIA_VISIBLE_DEVICES=all \
    NVIDIA_DRIVER_CAPABILITIES=all \
    DISPLAY_SIZEW=1920 \
    DISPLAY_SIZEH=1080 \
    SELKIES_MODE=webrtc \
    SELKIES_WAYLAND=true \
    SELKIES_WAYLAND_COMPOSITOR=labwc \
    SELKIES_ENCODER=h264enc \
    SELKIES_RATE_CONTROL_MODE=cbr \
    SELKIES_VIDEO_BITRATE=10000,2000-40000 \
    SELKIES_CONGESTION_CONTROL=true \
    SELKIES_FRAMERATE=60,30-120 \
    SELKIES_KEYFRAME_INTERVAL=2 \
    SELKIES_WEBRTC_ICE_LITE=true \
    SELKIES_ENABLE_HTTPS=false \
    SELKIES_ENABLE_BASIC_AUTH=false \
    SELKIES_UI_SHOW_SIDEBAR=false \
    SELKIES_ENABLE_DUAL_MODE=false \
    SELKIES_WAYLAND_X11_FALLBACK=false

# Разрешение фиксировано: иначе Selkies меняет экран под окно браузера, и Unity-игры падают на
# смене выходов XRandR («BadRROutput»). Это умолчание, на сессию размер задаёт агент.
ENV SELKIES_MANUAL_WIDTH=1920 \
    SELKIES_MANUAL_HEIGHT=1080

# Буфер обмена, передача файлов и печать в base включены по умолчанию — выключаем.
ENV SELKIES_ENABLE_CLIPBOARD=false \
    SELKIES_FILE_TRANSFERS=none \
    SELKIES_PRINTING_ENABLED=false

USER 1000
