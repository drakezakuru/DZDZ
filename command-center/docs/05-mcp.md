# MCP

`mcp-station` держит каталог серверов (`catalog/*.json`, без секретов и без путей) и раскладывает их в
клиентов: omp/pi — `mcpServers` со `command`/`args` (http — `url`+`headers`), opencode — `mcp` со
`type: local`/`remote`. Один каталог на три клиента: `mcp-station install` ставит всё, `status` показывает
расхождение, `check` — чего не хватает (файлы серверов, файл ключей, переменные).

Ключи живут в одном файле `~/.config/opencode/secrets/env` (права 600), в конфиги клиентов не попадают:
у omp/pi значение подставляется на старте сервера (`bash -lc` + `printf`), у opencode — при установке.
Установка без ключей не падает: сервер регистрируется, а заголовок opencode получает заглушкой
`{env:VAR}` (формат сохраняется, `Bearer` остаётся). После `keys.sh import` повторный
`mcp-station install` подставляет значения из файла. Управление: `mcp-station/bin/keys.sh list|add|import|remove`
(сколько угодно ключей на провайдера: `VAR`, `VAR_2`, …).

Пул ключей с переключением: `mcp-station install exa lazyweb --pool` — сервер идёт через шим
`~/.local/bin/mcp-keypool`, который при 401/403/429/5xx молча берёт следующий ключ и запоминает рабочий
(`MCP_STATION_POOL_STRATEGY=round-robin` — по кругу). Для stdio-серверов (`npx`) перебора нет: они читают
ключ на старте.

У pi MCP нет из коробки: работает через расширение `pi-mcp-adapter` (`pi install npm:pi-mcp-adapter`).

## Память и вики через MCP

Два сервера каталога дают агенту долговременную память и доступ к вики — оба локальные, без ключей:

- `basic-memory` (`memory-station`) — заметки `~/basic-memory/{code,life,projects}` + SQLite-индекс:
  `write_note`, `search_notes`, `read_note`, `build_context`;
- тот же `basic-memory` обслуживает вики: каждая вика из `wiki-station/wikis.json` заводится отдельным
  проектом (`wiki-vibecoding`), поэтому `search_notes(query, project="wiki-...")` ищет по постам вики.

Ставится и то, и другое станциями: `memory-station install`, `wiki-station install` (обе идемпотентны,
обе зовут `mcp-station install <сервер>` — каталог MCP остаётся один).

## Кто ждёт сервер в клиентах

Проект вне каталога станции тоже бывает с MCP: `camoufox-research` ставит свой сервер сам (в
`opencode.json`, функции `scripts/install_mcp.py`), а его окружение живёт в рантайме
(`$HOME/.venvs/camoufox-research`, браузер — `$HOME/.cache/camoufox`), не в клоне. Штатная регистрация
во всех трёх клиентах идёт через каталог `mcp-station` (`catalog/camoufox.json`). Чтобы центр это
видел, в реестре есть поле `expectMcp` — список имён серверов, которые проект ждёт у клиентов
(`camoufox-research` объявляет `camoufox` — так его регистрирует и установщик проекта, и станция).

`center doctor` читает конфиги всех трёх клиентов и печатает отдельной строкой, у кого из них сервер
заведён, а у кого нет:

    —    camoufox (camoufox-research): есть у omp, opencode; нет у pi

Строка помечена `—`, а не `ok`/`FAIL`: она справка, а не приговор. Код возврата `doctor` держат связи
(`expectLinks`) и каталоги, а сама регистрация — шаг `mcp-station install` (у станции свой `check`).
Заведён ли сервер в каждом клиенте, видно и в `center status` — в строке проекта как `mcp 2/3`.

## Живая проверка: `center verify`

Запись в конфиге ещё не значит рабочее соединение. Отвечает ли сервер по протоколу — проверяет
`center verify`: он берёт ту самую запись, что лежит в конфиге клиента (у omp/pi ключи подставляются на
старте через `!`-команду, у opencode — литералом при установке), поднимает сервер и ждёт `initialize`.

    center verify                                   # все три среды, таймаут 20 с
    center verify --client omp wiki basic-memory     # одна среда, два сервера
    center verify --exclude playwright,chrome-devtools,stealth-browser,camoufox

Разделение простое: `doctor` — «есть ли запись» (статика, дёшево, читает файлы), `verify` — «работает ли
соединение» (живой хендшейк, спавнит настоящие серверы, часть поднимает браузер). Состояния сервера:
`connected`, `no-handshake`, `spawn-failed`, `timeout`, `http-error` — что каждый значит, в
[07-verify](07-verify.md). Код возврата 1, если сервер не ответил или харнесса (omp/opencode/pi) нет;
подробности и разбор провалов — [08-troubleshooting](08-troubleshooting.md).

## Браузер: блокировка и «запись новее запуска»

Два браузерных сервера на одной машине дерутся за профиль, поэтому тяжёлые браузерные прогоны
(`camoufox`, `playwright`, `chrome-devtools`, `stealth-browser`) ходят через один замок —
`~/.local/state/command-center/browser.lock` (переопределяется `CENTER_BROWSER_LOCK`): в нём pid, команда
и время. Протухшую блокировку (pid мёртв или старше TTL, по умолчанию 30 минут — `CENTER_BROWSER_LOCK_TTL`)
снимает следующий пришедший и говорит об этом. Кто держит сейчас — `center ps`, взять и снять — сама
`mcp-station verify`; центр замок только читает и никого не поднимает.

Второе — `session_stale`: клиент читает конфиг на старте, поэтому свежая запись в уже идущей сессии не
видна («тулы есть в конфиге, а агент их не видит»). `center verify --json` и `center ps --json` помечают
такую среду полем `session_stale` и зовут перезапуск клиента; нет процесса клиента — поля нет вовсе,
«не знаю» честнее выдумки.
