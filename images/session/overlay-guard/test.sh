#!/bin/sh
# test.sh <тест> <библиотека> — в сборке образа, для каждой разрядности.
set -eu
LD_PRELOAD="$2" "$1"
if "$1" >/dev/null 2>&1; then
  echo "FAIL the test passes without the library: it no longer checks the hang" >&2
  exit 1
fi
