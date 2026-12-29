# check=skip=SecretsUsedInArgOrEnv
# (SELKIES_ENABLE_BASIC_AUTH=false — не секрет, а выключатель)
# Общий ARG для стадии ge-proton-builder и основного образа объявляется до первого FROM.
ARG GE_PROTON=GE-Proton11-17
ARG LEGENDARY=0.21.1
# Сервер Selkies с нашими патчами, собирается отдельно (images/selkies-server/README.md).
ARG SELKIES_SERVER=registry.imtechnologies.ru/gamecrate/imt-cloud-gaming/selkies-server:2.3.1-cg1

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

# fontconfig из Steam Runtime: 32-битный steam читает шрифты им, а не системным, и формат кеша у
# него свой. Без готового кеша клиент на каждом старте ~5 с сканирует все шрифты образа.
FROM debian:bookworm-slim AS steamrt-fontconfig
ADD --checksum=sha256:5c471b52cba73eaaa7789a17de2b38c78bf34965e25388406134315d9a819be3 \
    https://repo.steampowered.com/steamrt/pool/main/f/fontconfig/fontconfig_2.8.0-3ubuntu9.2+steamrt1.3+srt1_i386.deb /deb/
ADD --checksum=sha256:590357b27761c4fecf5614461d6677bdbb54d593f2a2b1cf78ab527b8ec6fd83 \
    https://repo.steampowered.com/steamrt/pool/main/f/fontconfig/libfontconfig1_2.8.0-3ubuntu9.2+steamrt1.3+srt1_i386.deb /deb/
ADD --checksum=sha256:1095df27bc6519bf43def1629e909fa341d624b5181d76059e49f7f71b0373dd \
    https://repo.steampowered.com/steamrt/pool/main/f/freetype/libfreetype6_2.4.8-1ubuntu2.7+steamrt1.1+srt1_i386.deb /deb/
ADD --checksum=sha256:184ad1a503a125fa1ca1c785f558c5c107dd807e7a2023a18d9fa09720eac58d \
    https://repo.steampowered.com/steamrt/pool/main/e/expat/libexpat1_2.0.1-7.2ubuntu1.7+steamrt1.1+srt1_i386.deb /deb/
ADD --checksum=sha256:998b190f03be3de22d1e4822bb0b6e77db15a90321b4ae51abf1f0bd5b9f9190 \
    https://repo.steampowered.com/steamrt/pool/main/z/zlib/zlib1g_1.2.3.4.dfsg-3ubuntu4+srt7_i386.deb /deb/
RUN for deb in /deb/*.deb; do dpkg-deb -x "$deb" /out || exit 1; done

# Защита от зависания оверлея Steam. Тест без неё обязан зависнуть, с ней — пройти; иначе сборка падает.
FROM debian:bookworm-slim AS overlay-guard
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends gcc gcc-multilib libc6-dev
COPY overlay-guard/ /src/
RUN set -eu; \
    cd /src; \
    for bits in 64 32; do \
      mkdir -p "/out/$bits"; \
      gcc "-m$bits" -O2 -Wall -Wextra -Werror -shared -fPIC -o "/out/$bits/cg-overlay-guard.so" guard.c; \
      gcc "-m$bits" -O2 -Wall -Wextra -Werror -o "/tmp/test$bits" test.c; \
      sh test.sh "/tmp/test$bits" "/out/$bits/cg-overlay-guard.so"; \
    done

# Обои с анимацией (labwc/autostart). Тест рисует на тех же слоях, что идут в образ.
FROM debian:bookworm-slim AS wallpaper
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
         gcc libc6-dev libcairo2-dev libwayland-dev pkg-config wayland-protocols
COPY wallpaper/ /src/
RUN sh /src/build.sh /out/cg-wallpaper

FROM ${SELKIES_SERVER} AS selkies-server

# База Selkies 2.0.0 — только ради labwc 0.9.7 и его wlroots: в базе 2.3 композитора нет, а в Ubuntu
# 26.04 лежит 0.9.3. Ubuntu та же, поэтому остальные библиотеки даёт пакет labwc.
FROM ghcr.io/selkies-project/selkies/base@sha256:191428b47ee11e6670547a5012a2a939c1b4df257a0a5293c226ab337c8a4723 AS labwc

# Образ сессии — киоск: Selkies 2.3 base + labwc + Steam; игра стартует из автостарта labwc.
# Собирается под версию драйвера хоста (deploy/build-session-image.sh) → cg-session:<NV_VER>[-<суффикс>].
# Контекст сборки: этот каталог + nv/x — распакованный NVIDIA-Linux-x86_64-<NV_VER>.run (--extract-only).
#
# Контракт окружения контейнера (задаёт агент):
#   CG_APP_ID                     appid игры для автозапуска (пусто — cg-launch ничего не запускает)
#   CG_GAME                       путь к run своей игры в /opt/cg-game (вместо CG_APP_ID, без Steam)
#   CG_MODE=install               установщик: только клиент Steam, без игры
#   SELKIES_WEBRTC_UDP_MUX_PORT   UDP-порт слота (публикуется наружу 1:1)
#   SELKIES_WEBRTC_PUBLIC_IP      публичный IP воркера
#   PASSWD                        пусто: смена пароля ubuntu при no-new-privileges только ждёт 2 с
#   SELKIES_BASIC_AUTH_PASSWORD   пароль Selkies, случайный (умолчание базы общеизвестно)
#   CG_HOME_GATE                  файл, до которого cg-launch ничего не запускает (метка home-gate)
#   CG_GPU_FACTS                  ответ пробы GPU из прошлой сессии воркера (selkies-gpu-probe)
# Дом пользователя — слой контейнера; ~/.local/share/Steam (клиент Steam) и
# ~/.local/share/Steam/steamapps (библиотека) — overlay-тома сессии; профиль (вход Steam, сохранения)
# агент кладёт в созданный контейнер до старта и снимает cg-profile-pack при остановке.
# На Debian в контейнер пробрасывается GBM-бэкенд NVIDIA (libnvidia-allocator), см. README.md.
#
# База по digest: ghcr.io/selkies-project/selkies/base:2.3.1-ubuntu26.04 — без рабочего стола и Steam.
FROM ghcr.io/selkies-project/selkies/base@sha256:970397e7e12b1cc79d9fc33a5559b0942f17989695fdebc34ac679d17a014c18
ARG NV_VER=550.163.01
# Глобальный ARG не виден стадии без повторного объявления.
ARG GE_PROTON
ARG LEGENDARY
USER root

# Сервер с нашими патчами: клавиатура у нескольких токенов (`kb_control`), мышь у одного
# (`mk_control`); сигнал клиенту «игра спрятала курсор». Версия обязана совпасть с базой: рядом
# лежат её библиотеки и скрипты запуска.
COPY --from=selkies-server --chmod=0755 /selkies /tmp/selkies
RUN set -eu; \
    base="$(selkies --version | head -n 1)"; \
    ours="$(/tmp/selkies --version | head -n 1)"; \
    [ "$base" = "$ours" ] || { echo "сервер «$ours», база «$base»" >&2; exit 1; }; \
    install -m 0755 /tmp/selkies /usr/local/bin/selkies; \
    rm /tmp/selkies; \
    ! ldd /usr/local/bin/selkies | grep 'not found'; \
    selkies --version | grep -F 'web client: embedded ('
LABEL ru.gamecrate.selkies.shared-keyboard="1"

# Композитор сессии и 32-битная графика: клиент Steam и часть игр 32-битные, в базе её нет.
# libopusfile0 и libquadmath0 — своим играм (Ship of Harkinian): собраны под библиотеки образа.
# iproute2 (ss) — агент рвёт им зависшие соединения загрузки, pigz — cg-profile-pack.
RUN dpkg --add-architecture i386 \
    && apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
         labwc xwayland libopusfile0 libquadmath0 iproute2 pigz \
         libgl1:i386 libglx-mesa0:i386 libgl1-mesa-dri:i386 \
         libegl1:i386 libgles2:i386 libglu1-mesa:i386 \
         libvulkan1:i386 mesa-vulkan-drivers:i386 \
         libva2:i386 libva-drm2:i386 libva-x11-2:i386 \
         libvdpau1:i386 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*
COPY --from=labwc /usr/bin/labwc /usr/bin/labwc
COPY --from=labwc /usr/lib/libwlroots-0.19.so /usr/lib/libwlroots-0.19.so
# База кладёт интерпозеры одним 64-битным путём. Копии по путям архитектур нужны cg-labwc: `$LIB` в
# LD_PRELOAD даёт геймпад и 32-битному Steam.
RUN set -eu; \
    labwc --version | grep -F 'labwc 0.9.7'; \
    ! ldd /usr/bin/labwc | grep 'not found'; \
    for lib in selkies_input_interposer selkies_v4l2_interposer; do \
      cp "/usr/lib/$lib.so" "/usr/lib/x86_64-linux-gnu/$lib.so"; \
      cp "/usr/lib/${lib}_32.so" "/usr/lib/i386-linux-gnu/$lib.so"; \
    done; \
    cp /opt/lib/libudev.so.1.0.0-fake /usr/lib/x86_64-linux-gnu/; \
    cp /opt/lib/libudev.so.1.0.0-fake_32 /usr/lib/i386-linux-gnu/libudev.so.1.0.0-fake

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
# libibus … libxres1 — для steamwebhelper на библиотеках образа (steamrt/_v2-entry-point).
# nftables — помощнику агента, который закрывает установке медленный сервер Steam.
# swaybg — неподвижные обои на случай, если упадёт cg-wallpaper (labwc/autostart).
# Остальное — библиотеки, которые Wine открывает по имени: Proton идёт на библиотеках образа
# (cg-proton-entry), и без них 32-битные игры теряют звук, геймпад, шрифты и видео.
RUN apt-get update -qq \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
         steam-launcher steam-libs-amd64 steam-libs-i386:i386 \
         python3-gi gir1.2-glib-2.0 \
         libfakechroot:amd64 libfakechroot:i386 libtalloc2 \
         libibus-1.0-5 libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 libxres1 \
         nftables \
         swaybg \
         libasound2t64:i386 libcups2t64:i386 libdbus-1-3:i386 libfontconfig1:i386 libfreetype6:i386 \
         libgcrypt20:i386 libglib2.0-0t64:i386 libgnutls30t64:i386 libgssapi-krb5-2:i386 \
         libgudev-1.0-0:i386 libkrb5-3:i386 libmpg123-0t64:i386 libnghttp2-14:i386 libogg0:i386 \
         libopus0:i386 libpsl5t64:i386 libpulse0:i386 libsdl2-2.0-0:i386 libsqlite3-0:i386 \
         libusb-1.0-0:i386 libvorbis0a:i386 libvorbisenc2:i386 libxcomposite1:i386 \
         libxcursor1:i386 libxi6:i386 libxrandr2:i386 libxrender1:i386 \
         libpcsclite1 libpcsclite1:i386 libtheoradec2 libtheoradec2:i386 \
         libtheoraenc2 libtheoraenc2:i386 libv4l-0t64 libv4l-0t64:i386 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/* \
    && dpkg --purge --force-depends xterm \
    && ! command -v xterm >/dev/null && ! command -v x-terminal-emulator >/dev/null \
    && dpkg-divert --local --rename --add /usr/bin/steam \
    && dpkg-divert --local --rename --add /usr/bin/steamdeps \
    && ln -sfn bin_steam.sh /usr/lib/steam/steam \
    && /usr/local/bin/proot --version >/dev/null
COPY --chmod=0755 vendor/steam vendor/steamdeps /usr/bin/

# После всех пакетов: кеш годен, пока mtime каталогов шрифтов не изменился.
RUN --mount=type=bind,from=steamrt-fontconfig,source=/out,target=/mnt/steamrt \
    LD_LIBRARY_PATH=/mnt/steamrt/usr/lib/i386-linux-gnu:/mnt/steamrt/lib/i386-linux-gnu \
      /mnt/steamrt/usr/bin/fc-cache -s \
    && ls /var/cache/fontconfig/*-le32d4.cache-3 >/dev/null

# Подмена рантайма steamwebhelper, включает её cg-launch. Остальное в ней — ссылки на stock-рантайм:
# steam.sh делает из `bin` ссылки на инструменты, которыми Steam запускает игры.
COPY --chmod=0755 steamrt/_v2-entry-point /opt/cg-steamrt/_v2-entry-point
RUN for name in bin pressure-vessel run VERSIONS.txt; do \
      ln -s "/home/ubuntu/.local/share/Steam/steamrt64/pv-runtime/steam-runtime-steamrt/$name" \
        "/opt/cg-steamrt/$name" || exit 1; \
    done

# Обёртка пробы GPU; без неё старт стола ждёт пробу каждую сессию.
COPY --chmod=0755 selkies-gpu-probe /usr/local/bin/selkies-gpu-probe
RUN sed -i 's/timeout 60 selkies gpu-probe/timeout 60 selkies-gpu-probe/' /etc/container-entrypoint.sh \
    && grep -q 'timeout 60 selkies-gpu-probe' /etc/container-entrypoint.sh
# Службы ждут друг друга опросом; на старте стола это складывается в секунды.
RUN sed -i 's/sleep 0\.5/sleep 0.05/' /etc/service/*/run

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
COPY --chmod=0755 cg-launch cg-labwc /usr/local/bin/
COPY --chmod=0755 labwc/autostart /etc/xdg/labwc/autostart
COPY --chmod=0644 labwc/rc.xml /etc/xdg/labwc/rc.xml
COPY --from=wallpaper /out/cg-wallpaper /usr/local/bin/
# Без --chmod=0644: он достался бы и созданному каталогу, и слои было бы не прочитать.
COPY wallpaper/wallpaper.png wallpaper/wallpaper-lit.png wallpaper/wallpaper-map.png \
     /usr/local/share/cg-wallpaper/

# Агент зовёт их `docker exec`: штатное закрытие Steam, затем снятие профиля.
COPY --chmod=0755 cg-profile-pack cg-steam-shutdown cg-session-exec /usr/local/bin/

# Этап запуска для экрана загрузки — агент зовёт `docker exec` раз в секунду.
COPY --chmod=0755 cg-session-stage /usr/local/bin/

# Список окон и переключение между ними для меню сайта — тоже `docker exec`.
COPY --chmod=0755 cg-session-windows /usr/local/bin/

# FPS игры для диагностики лагов — агент зовёт `docker exec` раз в 5 с, пока идёт игра.
COPY --chmod=0755 cg-game-fps /usr/local/bin/

# Код выхода игры → /tmp/cg-game-exit; Steam зовёт обёртку через LaunchOptions из localconfig.vdf.
COPY --chmod=0755 cg-game-close cg-game-exit cg-redist-fit cg-redist-ready cg-proton-entry /usr/local/bin/
# Подключает её cg-game-exit.
COPY --from=overlay-guard /out/64/cg-overlay-guard.so /usr/lib/x86_64-linux-gnu/
COPY --from=overlay-guard /out/32/cg-overlay-guard.so /usr/lib/i386-linux-gnu/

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

# Файл-ворота CG_HOME_GATE. По метке агент узнаёт, что cg-launch его ждёт: старый образ запустил бы
# Steam без профиля.
RUN install -d -o 1000 -g 1000 -m 0700 /var/lib/cg-home
LABEL ru.gamecrate.home-gate="1"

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
# `SELKIES_VIDEO_STREAMING_MODE=true` — кодировать каждый кадр, даже повторный. Иначе на неподвижной
# картинке кадров почти нет, и диагностика лагов на сайте (`lag.ts`) считает это тормозами сервера.
ENV TZ=Europe/Moscow \
    NVIDIA_VISIBLE_DEVICES=all \
    NVIDIA_DRIVER_CAPABILITIES=all \
    DISPLAY_SIZEW=1920 \
    DISPLAY_SIZEH=1080 \
    SELKIES_MODE=webrtc \
    SELKIES_WAYLAND=true \
    SELKIES_WAYLAND_COMPOSITOR=cg-labwc \
    SELKIES_ENCODER=h264enc \
    SELKIES_RATE_CONTROL_MODE=cbr \
    SELKIES_VIDEO_BITRATE=10000,2000-40000 \
    SELKIES_CONGESTION_CONTROL=true \
    SELKIES_FRAMERATE=60,30-120 \
    SELKIES_KEYFRAME_INTERVAL=2 \
    SELKIES_VIDEO_STREAMING_MODE=true \
    SELKIES_WEBRTC_ICE_LITE=true \
    SELKIES_ENABLE_HTTPS=false \
    SELKIES_ENABLE_BASIC_AUTH=false \
    SELKIES_UI_SHOW_SIDEBAR=false \
    SELKIES_ENABLE_DUAL_MODE=false \
    SELKIES_WAYLAND_X11_FALLBACK=false

# Сокеты геймпада: явно, хотя каталог тот же, что и без переменной. Игру для Linux Steam запускает в
# своём рантайме, а он подменяет XDG_RUNTIME_DIR на /run/user/<uid>: интерпозер искал бы сокеты там, и
# игра осталась бы без геймпада. /tmp у рантайма общий с контейнером.
ENV SELKIES_JS_SOCKET_PATH="${XDG_RUNTIME_DIR}"

# Разрешение фиксировано: иначе Selkies меняет экран под окно браузера, и Unity-игры падают на
# смене выходов XRandR («BadRROutput»). Это умолчание, на сессию размер задаёт агент.
ENV SELKIES_MANUAL_WIDTH=1920 \
    SELKIES_MANUAL_HEIGHT=1080

# Буфер обмена, передача файлов и печать в base включены по умолчанию — выключаем.
ENV SELKIES_ENABLE_CLIPBOARD=false \
    SELKIES_FILE_TRANSFERS=none \
    SELKIES_PRINTING_ENABLED=false

USER 1000
