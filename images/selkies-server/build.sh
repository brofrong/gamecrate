#!/usr/bin/env bash
# Сервер Selkies с нашими патчами → образ selkies-server:<версия>-cg<ревизия> из одного файла
# /selkies. Dockerfile сессии берёт его готовым: сборка Rust с LTO слишком долгая для каждого релиза.
#   images/selkies-server/build.sh [репозиторий]   — тесты патчей, сборка, образ (без push)
#   TESTS_ONLY=1 images/selkies-server/build.sh   — только тесты (годится и arm64)
# Нужны docker, git и ~15 ГБ. CPUS и MEMORY ограничивают сборку: воркер занят и чужими службами.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=version.env
. "${HERE}/version.env"
REPOSITORY="${1:-registry.imtechnologies.ru/gamecrate/imt-cloud-gaming/selkies-server}"
WORK="${SELKIES_WORK_DIR:-${HOME}/.cache/selkies-server}"
SRC="${WORK}/src"
LIMITS=(--cpus "${CPUS:-4}" --cpu-shares 256 --memory "${MEMORY:-12g}")
NODE_IMAGE="node:26-alpine"

ARCH="$(docker info --format '{{.Architecture}}')"
[ "${ARCH}" = arm64 ] && ARCH=aarch64

echo "==> исходники Selkies ${SELKIES_VERSION} (${SELKIES_COMMIT})"
mkdir -p "${WORK}"
if [ ! -d "${SRC}/.git" ]; then
  git clone -q --filter=blob:none --no-checkout https://github.com/selkies-project/selkies.git "${SRC}"
fi
git -C "${SRC}" cat-file -e "${SELKIES_COMMIT}^{commit}" 2>/dev/null || git -C "${SRC}" fetch -q origin "${SELKIES_COMMIT}"
git -C "${SRC}" checkout -q --force "${SELKIES_COMMIT}"
git -C "${SRC}" clean -qfd
for patch in "${HERE}"/patches/*.patch; do
  echo "==> патч ${patch##*/}"
  git -C "${SRC}" apply "${patch}"
done

TOOLCHAIN="ghcr.io/selkies-project/selkies/bundle-toolchain:glibc-${ARCH}-$(sh "${SRC}/infra/bundle/toolchain.sh" key)"
mkdir -p "${WORK}/build" "${WORK}/test" "${WORK}/cargo" "${WORK}/cargo-git" "${WORK}/out" "${WORK}/sources"

in_toolchain() {
  local build="$1"
  shift
  docker run --rm "${LIMITS[@]}" -v "${SRC}:/repo:ro" -v "${build}:/build" -v "${WORK}/out:/out" \
    -v "${WORK}/cargo:/opt/rust/cargo/registry" -v "${WORK}/cargo-git:/opt/rust/cargo/git" \
    -v "${WORK}/sources:/sources" \
    -e SELKIES_SOURCE_CACHE=/sources -e SELKIES_VERSION="${SELKIES_VERSION}" \
    "${TOOLCHAIN}" sh -euc "$1"
}

echo "==> тесты патчей"
in_toolchain "${WORK}/test" '
  export SELKIES_CODECS="${SELKIES_TOOLCHAIN}/codecs" CARGO_TARGET_DIR=/build/target
  export PATH="/opt/rust/cargo/bin:${PATH}" RUSTUP_HOME=/opt/rust/rustup CARGO_HOME=/opt/rust/cargo
  . "${SELKIES_CODECS}/env.sh"
  . /repo/infra/packaging/xkbcommon.sh
  # libclang этого образа — без своих заголовков, bindgen берёт их у GCC (как infra/packaging/server.sh).
  export BINDGEN_EXTRA_CLANG_ARGS="-isystem $(gcc -print-file-name=include)"
  cd /repo
  cargo test --locked -p selkies --lib -- authority tokens gates_ peer_gone
  cargo test --locked -p pixelflux --lib -- wayland::cursor
'
[ -z "${TESTS_ONLY:-}" ] || exit 0

if [ "${ARCH}" != x86_64 ]; then
  echo "ОШИБКА: образ сессии — amd64, сборка на ${ARCH} не подойдёт" >&2
  exit 1
fi

echo "==> веб-клиент"
docker run --rm "${LIMITS[@]}" -v "${SRC}:/build" -w /build "${NODE_IMAGE}" sh scripts/ci/build-web.sh
grep -q 'name="cg-hidden-cursor"' "${SRC}/dist/web/index.html"

echo "==> сервер"
in_toolchain "${WORK}/build" 'sh /repo/infra/bundle/build-in-image.sh /out'
rm -rf "${WORK}/image"
mkdir -p "${WORK}/image"
tar -xzf "${WORK}/out/selkies-${SELKIES_VERSION}-x86_64-linux-gnu.tar.gz" -C "${WORK}/image" \
  --strip-components=2 "selkies-${SELKIES_VERSION}-x86_64-linux-gnu/bin/selkies"

TAG="${REPOSITORY}:${SELKIES_VERSION}-cg${CG_REVISION}"
echo "==> ${TAG}"
printf 'FROM scratch\nCOPY selkies /selkies\n' | docker build -q -t "${TAG}" -f - "${WORK}/image"
