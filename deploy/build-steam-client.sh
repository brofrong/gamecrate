#!/usr/bin/env bash
# Запуск deploy/worker/build-steam-client.sh на brofrong по ssh с машины разработчика.
#   ./deploy/build-steam-client.sh [ssh-хост=brofrong]
# На brofrong .env лежит в ~/cloud-gaming/ и sudo не нужен (всё от uid 1000); --default — пути,
# которых в том .env нет.
set -euo pipefail

REMOTE_HOST="${1:-brofrong}"
SCRIPT="$(dirname "${BASH_SOURCE[0]}")/worker/build-steam-client.sh"

ssh "${REMOTE_HOST}" bash -s -- \
  --env-file cloud-gaming/.env \
  --default STEAM_CLIENT_DIR=/home/brofrong/cloud-gaming-steam/client \
  --default GBM_ALLOCATOR_PATH=/usr/lib/x86_64-linux-gnu/nvidia/current/libnvidia-allocator.so.550.163.01 \
  <"${SCRIPT}"
