#!/usr/bin/env bash
# Сборка cg-session на воркере под версию драйвера его хоста (nvidia-smi).
#   ./deploy/build-session-image.sh [ssh-хост=brofrong] [суффикс тега]
# Суффикс даёт образ рядом с рабочим, не подменяя тот, что агент берёт по SESSION_IMAGE.
# Библиотеки распаковываются в nv/x, как в deploy/ci/build-session-images.sh — Dockerfile ждёт их там.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="${1:-brofrong}"
TAG_SUFFIX="${2:-}"
REMOTE_DIR="cg-session-image"

if [ -n "${TAG_SUFFIX}" ] && ! [[ "${TAG_SUFFIX}" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]]; then
  echo "ОШИБКА: суффикс тега — буквы, цифры, «_», «.», «-»: '${TAG_SUFFIX}'" >&2
  exit 1
fi

echo "==> rsync images/session -> ${REMOTE_HOST}:~/${REMOTE_DIR}"
ssh "${REMOTE_HOST}" "mkdir -p ~/${REMOTE_DIR}"
rsync -az --delete --exclude "/nv/" --exclude ".DS_Store" \
  "${REPO_ROOT}/images/session/" "${REMOTE_HOST}:${REMOTE_DIR}/"

echo "==> версия драйвера на ${REMOTE_HOST}"
NV_VER="$(ssh "${REMOTE_HOST}" "nvidia-smi --query-gpu=driver_version --format=csv,noheader" | head -n 1 | tr -d '[:space:]')"
if ! [[ "${NV_VER}" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
  echo "ОШИБКА: не удалось определить версию драйвера NVIDIA: '${NV_VER}'" >&2
  exit 1
fi
echo "    ${NV_VER}"
IMAGE_TAG="cg-session:${NV_VER}${TAG_SUFFIX:+-${TAG_SUFFIX}}"

ssh "${REMOTE_HOST}" bash -s -- "${REMOTE_DIR}" "${NV_VER}" "${IMAGE_TAG}" <<'REMOTE'
set -euo pipefail
cd ~/"$1"
ver="$2"
tag="$3"
run="nv/NVIDIA-Linux-x86_64-${ver}.run"
mkdir -p nv

if [ -f "nv/x/32/libGLX_nvidia.so.${ver}" ]; then
  echo "==> библиотеки NVIDIA ${ver} уже распакованы (nv/x)"
else
  if [ ! -f "${run}" ]; then
    echo "==> скачивание ${run##*/}"
    curl -fL --retry 3 -o "${run}.part" \
      "https://us.download.nvidia.com/XFree86/Linux-x86_64/${ver}/NVIDIA-Linux-x86_64-${ver}.run"
    mv "${run}.part" "${run}"
  fi
  echo "==> распаковка ${run##*/} (--extract-only)"
  rm -rf nv/x
  sh "${run}" --extract-only --target nv/x
fi

echo "==> docker build ${tag}"
docker build --build-arg NV_VER="${ver}" -t "${tag}" .
docker images "${tag}"
REMOTE

echo "==> готово: ${IMAGE_TAG} на ${REMOTE_HOST}"
