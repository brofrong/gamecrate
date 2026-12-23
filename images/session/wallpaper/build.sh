#!/bin/sh
# build.sh <куда положить cg-wallpaper> — тест и сборка обоев, стадия wallpaper в Dockerfile.
set -eu
src="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
xdg_shell="$(pkg-config --variable=pkgdatadir wayland-protocols)/stable/xdg-shell/xdg-shell.xml"
for name in wlr-layer-shell wlr-foreign-toplevel; do
  xml="$(echo "${src}/${name}"-*.xml)"
  wayland-scanner client-header "${xml}" "${work}/${name}-client.h"
  wayland-scanner private-code "${xml}" "${work}/${name}.c"
done
# layer-shell ссылается на xdg_popup.
wayland-scanner private-code "${xdg_shell}" "${work}/xdg-shell.c"

flags="-O2 -Wall -Wextra -Werror -I${work}"
libs="$(pkg-config --cflags --libs cairo) -lm"
# shellcheck disable=SC2086
gcc ${flags} -o "${work}/test" "${src}/test.c" "${src}/picture.c" ${libs}
"${work}/test" "${src}"
mkdir -p "$(dirname "$1")"
# shellcheck disable=SC2086
gcc ${flags} -s -o "$1" "${src}/cg-wallpaper.c" "${src}/picture.c" \
  "${work}/wlr-layer-shell.c" "${work}/wlr-foreign-toplevel.c" "${work}/xdg-shell.c" ${libs} $(pkg-config --libs wayland-client)
