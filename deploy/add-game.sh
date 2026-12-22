#!/usr/bin/env bash
# Сборка пакета своей игры games/<slug> на сервере сборки и выкладка новой версией в «Из ящика».
#   ./deploy/add-game.sh <slug> [--input <name>=<путь>]... [--host <ssh-хост сборки>]
#     [--main <ssh-хост главного, как его видит хост сборки>] [--forward-agent] [--session-image <образ>]
# Игра уже должна быть в админке: скрипт добавляет ей версию через cg-app own-games в cg-api, и версия сразу
# становится текущей. Файлов Nintendo (ROM, .o2r) не должно быть ни в git, ни в слоях образа, ни в
# пакете: ROM на хосте живёт только во временном каталоге и в /input сборщика (bind) и удаляется на
# любом выходе. Сборка на хосте стартует (setsid nohup) до передачи входных файлов: каталог входа
# создаёт и удаляет её ловушка — даже если мак пропал посреди передачи.
# На хосте сборки меняет только свои каталоги и образ сборщика; sudo не нужен.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_HOST="brofrong"
MAIN_HOST="srv5"
SRC_DIR="cg-games-src"

usage() {
  echo "usage: $0 <slug> [--input <name>=<путь>]... [--host <ssh-хост>] [--main <ssh-хост>] [--forward-agent] [--session-image <образ>]" >&2
  exit 2
}

slug=""
session_image=""
forward=()
# Параллельные массивы: на маке bash 3.2, без declare -A.
input_names=()
input_paths=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --host)
      [ "$#" -ge 2 ] || usage
      REMOTE_HOST="$2"
      shift 2
      ;;
    --main)
      [ "$#" -ge 2 ] || usage
      MAIN_HOST="$2"
      shift 2
      ;;
    --forward-agent)
      forward=(-A)
      shift
      ;;
    --session-image)
      [ "$#" -ge 2 ] || usage
      session_image="$2"
      shift 2
      ;;
    --input)
      [ "$#" -ge 2 ] || usage
      case "$2" in
        *=*) ;;
        *) usage ;;
      esac
      input_names+=("${2%%=*}")
      input_paths+=("${2#*=}")
      shift 2
      ;;
    -*) usage ;;
    *)
      [ -z "${slug}" ] || usage
      slug="$1"
      shift
      ;;
  esac
done
[ -n "${slug}" ] || usage

# Как OwnGameSlug в @cg/rpc: значения идут в пути, bind и команды на хостах.
if ! [[ "${slug}" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]]; then
  echo "ОШИБКА: slug — строчные буквы, цифры и «-», до 32 символов: '${slug}'" >&2
  exit 1
fi
# Хост главного вставляется в команду на хосте сборки без кавычек.
if ! [[ "${MAIN_HOST}" =~ ^[A-Za-z0-9._@-]+$ ]]; then
  echo "ОШИБКА: --main — ssh-хост (буквы, цифры, «.», «_», «-», «@»): '${MAIN_HOST}'" >&2
  exit 1
fi
if [ -n "${session_image}" ] && ! [[ "${session_image}" =~ ^[A-Za-z0-9._/:@-]+$ ]]; then
  echo "ОШИБКА: --session-image — имя образа: '${session_image}'" >&2
  exit 1
fi
GAME_DIR="${REPO_ROOT}/games/${slug}"
for f in build.json builder.Dockerfile build.sh; do
  if [ ! -f "${GAME_DIR}/${f}" ]; then
    echo "ОШИБКА: нет games/${slug}/${f}" >&2
    exit 1
  fi
done

echo "==> games/${slug}/build.json"
manifest="$(bun -e '
const m = await Bun.file(process.argv[1]).json();
console.log(m.slug ?? "");
console.log(m.binary ?? "");
for (const i of m.inputs ?? []) console.log(i.name);
' "${GAME_DIR}/build.json")"
manifest_slug="$(printf '%s\n' "${manifest}" | sed -n 1p)"
binary="$(printf '%s\n' "${manifest}" | sed -n 2p)"
need_inputs="$(printf '%s\n' "${manifest}" | sed -n '3,$p')"
if [ "${manifest_slug}" != "${slug}" ]; then
  echo "ОШИБКА: slug в games/${slug}/build.json — '${manifest_slug}', а не '${slug}'" >&2
  exit 1
fi
if [ -z "${binary}" ] || [[ "${binary}" == */* ]]; then
  echo "ОШИБКА: binary в build.json — имя файла без «/»: '${binary}'" >&2
  exit 1
fi
echo "    бинарник ${binary}"

has_input() {
  local n
  for n in ${input_names[@]+"${input_names[@]}"}; do
    [ "${n}" = "$1" ] && return 0
  done
  return 1
}
missing=""
for n in ${need_inputs}; do
  if ! [[ "${n}" =~ ^[a-z0-9][a-z0-9-]{0,31}$ ]]; then
    echo "ОШИБКА: inputs[].name в build.json — как slug: '${n}'" >&2
    exit 1
  fi
  has_input "${n}" || missing="${missing} ${n}"
done
if [ -n "${missing}" ]; then
  echo "ОШИБКА: не хватает входных файлов:${missing}" >&2
  echo "Передайте каждый: --input <name>=<путь> (список — inputs в games/${slug}/build.json)." >&2
  exit 1
fi
seen=" "
for i in ${input_names[@]+"${!input_names[@]}"}; do
  n="${input_names[$i]}"
  if ! grep -qx -- "${n}" <<<"${need_inputs}"; then
    echo "ОШИБКА: --input ${n}: такого входа нет в inputs games/${slug}/build.json" >&2
    exit 1
  fi
  case "${seen}" in
    *" ${n} "*)
      echo "ОШИБКА: --input ${n} передан дважды" >&2
      exit 1
      ;;
  esac
  seen="${seen}${n} "
  if [ ! -f "${input_paths[$i]}" ]; then
    echo "ОШИБКА: --input ${n}: нет файла ${input_paths[$i]}" >&2
    exit 1
  fi
done

# Пакет едет на главный прямо с хоста сборки, мимо медленного канала мака: доступ проверяется до
# многоминутной сборки, а не после.
echo "==> ${REMOTE_HOST} -> ${MAIN_HOST}: ssh и cg-api"
if ! ssh ${forward[@]+"${forward[@]}"} "${REMOTE_HOST}" \
  "ssh -o BatchMode=yes -o ConnectTimeout=15 ${MAIN_HOST} true"; then
  echo "ОШИБКА: с ${REMOTE_HOST} нет ssh на ${MAIN_HOST} без пароля." >&2
  echo "Добавьте ключ ${REMOTE_HOST} на ${MAIN_HOST} или передайте свой агент: --forward-agent (ssh -A);" >&2
  echo "хост главного по имени из ~/.ssh/config ${REMOTE_HOST} или --main <user@host>." >&2
  exit 1
fi
api_running="$(ssh ${forward[@]+"${forward[@]}"} "${REMOTE_HOST}" \
  "ssh -o BatchMode=yes ${MAIN_HOST} \"docker inspect -f '{{.State.Running}}' cg-api\"" || true)"
if [ "${api_running}" != true ]; then
  echo "ОШИБКА: на ${MAIN_HOST} не запущен cg-api (docker inspect: '${api_running}')" >&2
  exit 1
fi

if [ -z "${session_image}" ]; then
  echo "==> ${REMOTE_HOST}: SESSION_IMAGE из окружения cg-agent"
  # С хоста уходит только строка SESSION_IMAGE: остальное окружение агента — секреты.
  session_image="$(ssh "${REMOTE_HOST}" bash -s <<'REMOTE' || true
docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' cg-agent | sed -n 's/^SESSION_IMAGE=//p'
REMOTE
)"
  if ! [[ "${session_image}" =~ ^[A-Za-z0-9._/:@-]+$ ]]; then
    echo "ОШИБКА: на ${REMOTE_HOST} нет cg-agent с SESSION_IMAGE — задайте --session-image <образ>" >&2
    exit 1
  fi
fi
echo "    SESSION_IMAGE=${session_image}"

# По размеру и SHA-256 ищутся копии входа в пакете: ROM без расширения расширением не поймать.
input_specs=()
for i in ${input_names[@]+"${!input_names[@]}"}; do
  input_specs+=("$(wc -c <"${input_paths[$i]}" | tr -d ' '):$(shasum -a 256 "${input_paths[$i]}" | cut -d ' ' -f 1)")
done

run_dir=""
input_dir=""
build_pid=""
local_log=""
# Не удалось остановить сборку на хосте — сказать, что удалить руками: там может лежать ROM.
cleanup_inputs() {
  local j
  for j in $(jobs -p); do
    pkill -P "${j}" 2>/dev/null || true
    kill "${j}" 2>/dev/null || true
  done
  [ -z "${local_log}" ] || rm -f "${local_log}"
  if [ -n "${build_pid}" ]; then
    ssh "${REMOTE_HOST}" "kill -TERM -- -${build_pid} 2>/dev/null; for i in \$(seq 60); do kill -0 ${build_pid} 2>/dev/null || break; sleep 1; done" ||
      echo "ВНИМАНИЕ: не удалось остановить сборку на ${REMOTE_HOST} (pid ${build_pid})" >&2
  fi
  if [ -n "${input_dir}" ]; then
    if ssh "${REMOTE_HOST}" "rm -rf '${input_dir}'"; then
      echo "==> удалён ${REMOTE_HOST}:${input_dir}"
    else
      echo "ВНИМАНИЕ: не удалось удалить ${REMOTE_HOST}:${input_dir} — удалите вручную:" >&2
      echo "  ssh ${REMOTE_HOST} rm -rf '${input_dir}'" >&2
    fi
  fi
}
trap cleanup_inputs EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
local_log="$(mktemp -t cg-add-game)"

run_dir="$(ssh "${REMOTE_HOST}" "mkdir -p ~/${SRC_DIR} && mktemp -d ~/${SRC_DIR}/${slug}.XXXXXX")"
if ! [[ "${run_dir}" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  echo "ОШИБКА: mktemp -d на ${REMOTE_HOST} вернул странный путь: '${run_dir}'" >&2
  exit 1
fi
echo "==> rsync games/${slug} -> ${REMOTE_HOST}:${run_dir}/src"
# Файлы Nintendo из рабочей копии на хост не едут: в /game сборщика их быть не должно.
rsync -az --delete --exclude ".DS_Store" \
  --exclude "*.z64" --exclude "*.n64" --exclude "*.v64" --exclude "*.o2r" --exclude "roms/" \
  "${GAME_DIR}/" "${REMOTE_HOST}:${run_dir}/src/"

# Канал мак → brofrong — 5–20 КиБ/с на соединение и рвётся каждые 10–20 минут: scp падал по
# таймауту, openrsync после обрыва слал файл заново. Поэтому 8 частей параллельно, каждая с
# докачкой, в конце — сверка SHA-256.
PARTS=8
# send_part <файл> <смещение> <длина> <путь части на хосте>
send_part() {
  local src="$1" off="$2" len="$3" dst="$4" have attempt
  # head закрывает канал раньше tail — без pipefail код конвейера равен коду ssh.
  set +o pipefail
  for attempt in $(seq 1 30); do
    have="$(ssh "${REMOTE_HOST}" "stat -c %s '${dst}' 2>/dev/null || echo 0")" || have=""
    if [ -n "${have}" ]; then
      [ "${have}" -lt "${len}" ] || return 0
      if tail -c +"$((off + have + 1))" "${src}" 2>/dev/null | head -c "$((len - have))" |
        ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "${REMOTE_HOST}" "cat >> '${dst}'"; then
        continue
      fi
    fi
    sleep 5
  done
  echo "ОШИБКА: часть ${dst##*/} не передана за 30 попыток" >&2
  return 1
}
# send_file <локальный файл> <путь на хосте> <SHA-256 файла>
send_file() {
  local src="$1" dst="$2" sum_local="$3" size chunk k pids="" pid failed="" parts="" sum_remote
  size="$(wc -c <"${src}" | tr -d ' ')"
  chunk="$(((size + PARTS - 1) / PARTS))"
  for k in $(seq 0 $((PARTS - 1))); do
    [ "$((k * chunk))" -lt "${size}" ] || break
    len="${chunk}"
    [ "$((k * chunk + len))" -le "${size}" ] || len="$((size - k * chunk))"
    send_part "${src}" "$((k * chunk))" "${len}" "${dst}.part${k}" &
    pids="${pids} $!"
    parts="${parts} '${dst}.part${k}'"
  done
  for pid in ${pids}; do
    wait "${pid}" || failed=1
  done
  [ -z "${failed}" ] || return 1
  sum_remote="$(ssh "${REMOTE_HOST}" "cat ${parts} > '${dst}' && rm -f ${parts} && sha256sum '${dst}'" |
    cut -d ' ' -f 1)" || true
  if [ "${sum_local}" != "${sum_remote}" ]; then
    echo "ОШИБКА: ${dst} на ${REMOTE_HOST} не совпал с ${src} (SHA-256) — передача не удалась" >&2
    return 1
  fi
}

# В своей сессии (setsid nohup): обрыв ssh сборку не убивает, мак переподключается к логу.
#   build.sh <slug> <binary> <session_image> <input_dir> <run_dir> <размер:sha256>...
# Итог — <run_dir>/package.tar.gz и package.sha256; пакет без ROM, его можно хранить и выкладывать.
ssh "${REMOTE_HOST}" "cat > '${run_dir}/build.sh'" <<'REMOTE'
set -euo pipefail
slug="$1"
binary="$2"
session_image="$3"
input_dir="$4"
run_dir="$5"
shift 5
# Размер и SHA-256 входных файлов: копии входа в пакете быть не должно.
input_specs=("$@")
src="${run_dir}/src"
lock="${run_dir%/*}/${slug}.lock"
builder="cg-game-builder-${slug}"
container="cg-game-build-${slug}"
out="${run_dir}/out"
# Сколько ждать входные файлы с мака, с (ADD_GAME_READY_TIMEOUT на маке — для проверки обрыва).
READY_TIMEOUT="${READY_TIMEOUT:-3600}"
locked=""

# Второй рубеж к ловушке на маке: входные файлы и дерево пакета удаляются и здесь, даже если связь
# с маком пропала. Сигналы превращаем в exit, чтобы сработал EXIT. Контейнер — только свой (после
# замка): чужую идущую сборку не трогаем. Код выхода — в build.rc для мака.
cleanup() {
  local rc=$?
  rm -rf "${input_dir}" "${out}"
  if [ -n "${locked}" ]; then
    docker rm -f "${container}" >/dev/null 2>&1 || true
  fi
  if [ "${rc}" != 0 ]; then
    rm -f "${run_dir}/package.tar.gz" "${run_dir}/package.sha256"
  fi
  echo "${rc}" >"${run_dir}/build.rc"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Сборщик пишет в out от uid 1000; другой владелец не смог бы ни упаковать, ни удалить его файлы.
if [ "$(stat -c %u "${run_dir}")" != 1000 ]; then
  echo "ОШИБКА: владелец ${run_dir} — не uid 1000 ($(stat -c %U "${run_dir}")); собирайте пользователем с uid 1000." >&2
  exit 1
fi
# Одна сборка игры за раз: вторая затёрла бы контейнер и образ сборщика первой.
exec 9>"${lock}"
if ! flock -n 9; then
  echo "ОШИБКА: ${slug} уже собирается (занят ${lock})" >&2
  exit 1
fi
locked=1
# Каталоги прошлых запусков этой игры (лог и пакет неудачной выкладки остаются для разбора) — старше суток.
find "${run_dir%/*}" -mindepth 1 -maxdepth 1 -type d -name "${slug}.*" ! -path "${run_dir}" \
  -mtime +1 -exec rm -rf {} +

# Мак передаёт входные файлы, когда видит waiting, и сообщает об окончании файлом ready.
touch "${run_dir}/waiting"
echo "==> ждём входные файлы (не дольше ${READY_TIMEOUT} с)"
for _ in $(seq "${READY_TIMEOUT}"); do
  [ ! -f "${run_dir}/ready" ] || break
  sleep 1
done
if [ ! -f "${run_dir}/ready" ]; then
  echo "ОШИБКА: входные файлы не пришли за ${READY_TIMEOUT} с — удалены" >&2
  exit 1
fi

echo "==> docker build ${builder}"
docker build --build-arg SESSION_IMAGE="${session_image}" -f "${src}/builder.Dockerfile" \
  -t "${builder}" "${src}"

echo "==> сборка ${slug} -> ${out}"
rm -rf "${out}"
mkdir -p "${out}"
# --init: сигнал (связь с маком пропала, Ctrl-C) доходит до build.sh, и его ловушка убирает копию
# ROM в дереве сборки. Дерево сборки — во временном каталоге контейнера, уходит вместе с --rm.
# --no-healthcheck: проверка Selkies из образа сессии сборщику не нужна.
docker run --rm --init --no-healthcheck --name "${container}" --user 1000:1000 \
  -v "${src}:/game:ro" -v "${input_dir}:/input:ro" -v "${out}:/out" \
  "${builder}" /game/build.sh /input /out
# Входные файлы больше не нужны — не ждём конца скрипта.
rm -rf "${input_dir}"

echo "==> библиотеки, которых нет в ${session_image}"
# not_found — чего не находит ldd бинарника в образе сессии (с уже собранным lib/ пакета).
not_found() {
  docker run --rm --user 1000:1000 --entrypoint bash -v "${out}:/opt/cg-game:ro" "${session_image}" \
    -c 'LD_LIBRARY_PATH=/opt/cg-game/lib ldd "/opt/cg-game/$1" | awk "/not found/ { print \$1 }" | sort -u' \
    _ "${binary}"
}
libs_ok=""
for pass in 1 2 3 4 5 6; do
  missing="$(not_found)"
  if [ -z "${missing}" ]; then
    libs_ok=1
    break
  fi
  [ "${pass}" -le 5 ] || break
  echo "    проход ${pass}:" ${missing}
  # shellcheck disable=SC2086 # список имён библиотек — отдельными аргументами
  docker run --rm --user 1000:1000 -v "${out}:/out" "${builder}" bash -c '
    set -euo pipefail
    mkdir -p /out/lib
    for so in "$@"; do
      # Первое совпадение — флагом, без exit: awk, вышедший раньше, оборвал бы пайп, и ldconfig
      # с длинным выводом упал бы от SIGPIPE (141) — при pipefail молча обрывая скрипт.
      p="$(ldconfig -p | awk -v n="${so}" "!found && \$1 == n && /x86-64/ { found = 1; print \$NF }")"
      if [ -z "${p}" ]; then
        echo "ОШИБКА: ${so} нет и в сборщике" >&2
        exit 1
      fi
      cp -L "${p}" /out/lib/
    done
  ' _ ${missing}
done
if [ -z "${libs_ok}" ]; then
  echo "ОШИБКА: после 5 проходов ldd всё ещё не находит:" ${missing} >&2
  exit 1
fi
if [ -d "${out}/lib" ]; then
  echo "    lib/: $(ls "${out}/lib" | tr '\n' ' ')"
fi

test -x "${out}/run" || { echo "ОШИБКА: в пакете нет исполняемого run" >&2; exit 1; }
test -f "${out}/${binary}" || { echo "ОШИБКА: в пакете нет ${binary}" >&2; exit 1; }
roms="$(find "${out}" -iname '*.z64' -o -iname '*.n64' -o -iname '*.v64')"
# Копия входного файла под любым именем: тот же размер и SHA-256.
for spec in ${input_specs[@]+"${input_specs[@]}"}; do
  while IFS= read -r f; do
    if [ "$(sha256sum "${f}" | cut -d ' ' -f 1)" = "${spec#*:}" ]; then
      roms="${roms:+${roms}
}${f}"
    fi
  done < <(find "${out}" -type f -size "${spec%%:*}c")
done
if [ -n "${roms}" ]; then
  echo "ОШИБКА: в пакете ROM или копия входного файла — пакет удалён:" >&2
  printf '%s\n' "${roms}" | sed 's/^/  /' >&2
  exit 1
fi

echo "==> ${run_dir}/package.tar.gz"
du -sh "${out}"
ls -la "${out}"
# Архив файлом, а не трубой в ssh: его SHA-256 сверяет cg-api, и выкладку можно повторить без пересборки.
tar -C "${out}" -czf "${run_dir}/package.tar.gz" .
sha256sum "${run_dir}/package.tar.gz" | cut -d ' ' -f 1 >"${run_dir}/package.sha256"
du -h "${run_dir}/package.tar.gz"
REMOTE

# Сборка стартует до передачи: каталог входных файлов создаёт и удаляет она.
ready_timeout="${ADD_GAME_READY_TIMEOUT:-3600}"
[[ "${ready_timeout}" =~ ^[0-9]+$ ]] || { echo "ОШИБКА: ADD_GAME_READY_TIMEOUT — число секунд" >&2; exit 1; }
launch="$(ssh "${REMOTE_HOST}" "cd ~ || exit 1; d=\$(mktemp -d) || exit 1; READY_TIMEOUT=${ready_timeout} setsid nohup bash '${run_dir}/build.sh' \
  '${slug}' '${binary}' '${session_image}' \"\$d\" '${run_dir}' \
  ${input_specs[*]+${input_specs[*]}} >'${run_dir}/build.log' 2>&1 </dev/null & echo \"\$! \$d\"")"
build_pid="${launch%% *}"
input_dir="${launch#* }"
if ! [[ "${build_pid}" =~ ^[0-9]+$ ]] || ! [[ "${input_dir}" =~ ^/[A-Za-z0-9._/-]+$ ]]; then
  echo "ОШИБКА: сборка на ${REMOTE_HOST} не запустилась: '${launch}'" >&2
  build_pid=""
  input_dir=""
  exit 1
fi
echo "==> сборка на ${REMOTE_HOST} (pid ${build_pid}, лог ${run_dir}/build.log)"
state="$(ssh "${REMOTE_HOST}" "for i in \$(seq 120); do [ -f '${run_dir}/waiting' ] && { echo waiting; exit; }; [ -f '${run_dir}/build.rc' ] && { echo done; exit; }; sleep 1; done; echo timeout")"
if [ "${state}" != waiting ]; then
  ssh "${REMOTE_HOST}" "cat '${run_dir}/build.log'" >&2 || true
  echo "ОШИБКА: сборка на ${REMOTE_HOST} не дошла до приёма входных файлов (${state})" >&2
  exit 1
fi
for i in ${input_names[@]+"${!input_names[@]}"}; do
  echo "==> --input ${input_names[$i]} -> ${REMOTE_HOST}:${input_dir}/${input_names[$i]} (${PARTS} частей)"
  send_file "${input_paths[$i]}" "${input_dir}/${input_names[$i]}" "${input_specs[$i]#*:}"
done
sent=""
for attempt in 1 2 3 4 5; do
  if ssh "${REMOTE_HOST}" "touch '${run_dir}/ready'"; then
    sent=1
    break
  fi
  sleep 5
done
[ -n "${sent}" ] || { echo "ОШИБКА: не удалось сообщить сборке на ${REMOTE_HOST}, что файлы переданы" >&2; exit 1; }

# Лог — с уже показанного байта, чтобы после переподключения не повторять.
followed=""
for attempt in $(seq 1 60); do
  shown="$(wc -c <"${local_log}" | tr -d ' ')"
  if ssh -o ServerAliveInterval=15 -o ServerAliveCountMax=4 "${REMOTE_HOST}" \
    "tail -c +$((shown + 1)) --pid=${build_pid} -f '${run_dir}/build.log'" | tee -a "${local_log}"; then
    followed=1
    break
  fi
  echo "    связь оборвалась, переподключаемся (${attempt}/60)" >&2
  sleep 10
done
if [ -z "${followed}" ]; then
  echo "ОШИБКА: связь с ${REMOTE_HOST} потеряна, сборка (pid ${build_pid}) продолжается там:" >&2
  echo "  ssh ${REMOTE_HOST} tail -f ${run_dir}/build.log" >&2
  # Ловушка не должна останавливать сборку: входные файлы она удалит сама.
  build_pid=""
  input_dir=""
  exit 1
fi
build_pid=""
rc="$(ssh "${REMOTE_HOST}" "cat '${run_dir}/build.rc' 2>/dev/null" || true)"
if [ "${rc}" != 0 ]; then
  echo "ОШИБКА: сборка на ${REMOTE_HOST} завершилась с кодом ${rc:-?} (лог: ${run_dir}/build.log)" >&2
  exit 1
fi

sum="$(ssh "${REMOTE_HOST}" "cat '${run_dir}/package.sha256'" || true)"
if ! [[ "${sum}" =~ ^[0-9a-f]{64}$ ]]; then
  echo "ОШИБКА: на ${REMOTE_HOST} нет SHA-256 пакета (${run_dir}/package.sha256)" >&2
  exit 1
fi
# Загрузку ведёт мак, а не фоновая сборка: проброшенный агент (--forward-agent) живёт, пока жив этот
# ssh. Без повторов: оборванная загрузка могла уже стать версией — повтор создал бы вторую.
upload="ssh -o BatchMode=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=4 ${MAIN_HOST} \
docker exec -i cg-api cg-app own-games add-version --slug ${slug} --format tar.gz \
--sha256 ${sum} < '${run_dir}/package.tar.gz'"
echo "==> ${REMOTE_HOST} -> ${MAIN_HOST}: новая версия ${slug} (SHA-256 ${sum})"
if ! added="$(ssh ${forward[@]+"${forward[@]}"} "${REMOTE_HOST}" "${upload}")"; then
  echo "ОШИБКА: выкладка на ${MAIN_HOST} не удалась. Пакет остаётся на ${REMOTE_HOST} сутки:" >&2
  echo "  ${run_dir}/package.tar.gz" >&2
  echo "Сначала проверьте версии игры в админке, потом повторите выкладку без пересборки:" >&2
  echo "  ssh ${forward[*]+${forward[*]} }${REMOTE_HOST} \"${upload}\"" >&2
  exit 1
fi
# own-games add-version печатает «appId версия sha256 размер».
version="$(printf '%s\n' "${added}" | tail -n 1 | cut -d ' ' -f 2)"
echo "    ${added}"
ssh "${REMOTE_HOST}" "rm -rf '${run_dir}'" || true

echo "==> Версия ${version} загружена и стала текущей; серверы разложат её сами (админка, «Из ящика»)."
