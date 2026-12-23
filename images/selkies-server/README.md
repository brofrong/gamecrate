# Сервер Selkies с нашими патчами: `selkies-server:<версия>-cg<ревизия>`

Образ из одного файла `/selkies` — сервер Selkies (Rust) со встроенным веб-клиентом. Его берёт
`images/session/Dockerfile` (`ARG SELKIES_SERVER`). Отдельно от образа сессии, потому что сборка с LTO
идёт долго, а меняется сервер редко: релиз ничего не компилирует.

## Патчи (`patches/`, к тегу из `version.env`)

- `0001-hidden-cursor.patch` — «игра спрятала курсор». Wine прячет его прозрачной картинкой, а другие
  клиенты — поверхностью без картинки; Selkies о таких браузеру не сообщает. Патч шлёт штатное
  сообщение «курсора нет». Сайт узнаёт сервер с патчем по `<meta name="cg-hidden-cursor">` в
  `index.html`: без сигнала он отпустил бы мышь, и камера в играх не крутилась бы.
- `0002-shared-keyboard.patch` — общая клавиатура (спека
  `docs/superpowers/specs/2026-12-09-shared-keyboard-design.md`). В таблице `/api/tokens` появляется
  `kb_control`: клавиатуру держат все токены с `kb_control: true`, держатель мыши и, пока его нет,
  `controller`; мышь, команды и буфер — один `mk_control`. `kr` (вкладка потеряла фокус) при
  нескольких держателях отбрасывается, уход гостя не отпускает клавиши хозяина. Таблица без
  `kb_control` — поведение upstream.

Тесты лежат внутри патчей, сборка запускает их первыми: упал тест или не наложился патч — образа нет.

## Сборка

```sh
TESTS_ONLY=1 images/selkies-server/build.sh   # только тесты; годится и Mac на arm64
images/selkies-server/build.sh                # тесты и образ; нужен amd64
docker push <тег из последней строки>
```

`CPUS` (4) и `MEMORY` (12g) ограничивают контейнеры сборки, `SELKIES_WORK_DIR` — где держать исходники
и кэш (`~/.cache/selkies-server`).

Изменили патч — увеличить `CG_REVISION` в `version.env` и тег в `ARG SELKIES_SERVER`.

## Новая версия Selkies

1. `git clone` Selkies, `git checkout <тег>`, `git apply` патчи по очереди, поправить, снова
   `git diff` в файл.
2. `version.env`: версия, коммит тега, `CG_REVISION=1`.
3. `images/session/Dockerfile`: digest базы той же версии и `ARG SELKIES_SERVER`; сборка сверяет версии.
