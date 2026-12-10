#!/usr/bin/env bash
# Сборка и пуш cg-session на каждую версию из images/session/drivers.txt (CI, тег релиза).
# Версии строго по очереди: nv/x — общий путь распаковки, параллельная сборка его затрёт.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TAG="${1:?использование: build-session-images.sh <тег>}"
SESSION_DIR="${REPO_ROOT}/images/session"
DRIVERS_FILE="${SESSION_DIR}/drivers.txt"
REGISTRY_IMAGE="${CI_REGISTRY_IMAGE:?переменная CI_REGISTRY_IMAGE не задана}"

mkdir -p "${SESSION_DIR}/nv"

while IFS= read -r ver || [ -n "${ver}" ]; do
  # `|| [ -n "${ver}" ]` — иначе read молча теряет последнюю строку файла без завершающего \n.
  case "${ver}" in
    "" | "#"*) continue ;;
  esac
  if ! [[ "${ver}" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
    echo "ОШИБКА: в drivers.txt не похоже на версию драйвера: '${ver}'" >&2
    exit 1
  fi

  run="${SESSION_DIR}/nv/NVIDIA-Linux-x86_64-${ver}.run"
  if [ -f "${SESSION_DIR}/nv/x/32/libGLX_nvidia.so.${ver}" ]; then
    echo "==> библиотеки NVIDIA ${ver} уже распакованы (nv/x)"
  else
    if [ ! -f "${run}" ]; then
      echo "==> скачивание ${run##*/}"
      curl -fL --retry 3 -o "${run}.part" \
        "https://us.download.nvidia.com/XFree86/Linux-x86_64/${ver}/NVIDIA-Linux-x86_64-${ver}.run"
      mv "${run}.part" "${run}"
    fi
    echo "==> распаковка ${run##*/} (--extract-only)"
    rm -rf "${SESSION_DIR}/nv/x"
    sh "${run}" --extract-only --target "${SESSION_DIR}/nv/x"
  fi

  tag="${REGISTRY_IMAGE}/cg-session:${ver}-${TAG}"
  echo "==> docker build ${tag}"
  docker build --build-arg NV_VER="${ver}" -t "${tag}" "${SESSION_DIR}"
  echo "==> docker push ${tag}"
  docker push "${tag}"
done <"${DRIVERS_FILE}"

echo "==> готово: образы cg-session собраны и запушены для тега ${TAG}"
