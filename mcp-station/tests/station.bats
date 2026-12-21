#!/usr/bin/env bats
# Тесты станции поставки MCP: каталог с тирами → конфиги omp/pi и opencode, состояние, update/rollback.
# Домашний каталог подменяется (MCP_STATION_HOME), реальные конфиги и секреты не трогаются.
# Запуск: bats tests/station.bats

setup() {
  STATION="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  export STATION
  export MCP_STATION_HOME="$BATS_TEST_TMPDIR/home"
  export SECRETS_FILE="$MCP_STATION_HOME/.config/opencode/secrets/env"
  export STATE_FILE="$MCP_STATION_HOME/.local/state/mcp-station/installed.json"
  unset XDG_CONFIG_HOME PI_CODING_AGENT_DIR MCP_STATION_SECRETS MCP_STATION_OPENCODE_HEADERS MCP_STATION_CATALOG
  mkdir -p "$(dirname "$SECRETS_FILE")"
  cat >"$SECRETS_FILE" <<'ENV'
OPENROUTER_API_KEY=test-openrouter
FIRECRAWL_API_KEY=test-firecrawl
TAVILY_API_KEY=test-tavily
SERPER_API_KEY=test-serper
EXA_API_KEY=test-exa
LAZYWEB_TOKEN=test-lazyweb
ENV
  # станция проверяет, что файлы MCP-серверов существуют: делаем заглушку skills-hub
  mkdir -p "$MCP_STATION_HOME/.agents/skills/skills-ops/mcp"
  printf '// заглушка\n' >"$MCP_STATION_HOME/.agents/skills/skills-ops/mcp/server.mjs"
  # и заглушку stealth-browser (он собирается локально, см. bin/stealth-setup.sh)
  mkdir -p "$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/venv/bin" \
           "$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/src"
  printf '#!/bin/sh\n' >"$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/venv/bin/python"
  chmod +x "$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/venv/bin/python"
  printf '# заглушка\n' >"$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/src/server.py"
  # и заглушку MCP-сервера вики (его ставит wiki-station)
  mkdir -p "$MCP_STATION_HOME/.agents/wiki-station/mcp"
  printf '// заглушка\n' >"$MCP_STATION_HOME/.agents/wiki-station/mcp/server.mjs"
  cd "$BATS_TEST_TMPDIR"
}

# Копия каталога, в которую тест может внести правку: станция видит её через MCP_STATION_CATALOG.
catalog_copy() {
  CATALOG_TWIN="$BATS_TEST_TMPDIR/catalog-twin"
  rm -rf "$CATALOG_TWIN"
  cp -r "$STATION/catalog" "$CATALOG_TWIN"
  export CATALOG_TWIN
}

core_count() {
  jq -r 'select(.tier == "core") | .name' "$STATION"/catalog/*.json | wc -l
}

keyed_count() {
  jq -r 'select(.tier == "keyed") | .name' "$STATION"/catalog/*.json | wc -l
}

@test "list показывает каталог с тирами" {
  run bash "$STATION/bin/mcp-station.sh" list
  [ "$status" -eq 0 ]
  # число строк равно числу файлов каталога: новый сервер в каталоге не ломает тест
  [ "${#lines[@]}" -eq "$(ls "$STATION"/catalog/*.json | wc -l)" ]
  [[ "$output" == *"skills-hub"* ]]
  [[ "$output" == *"lazyweb"* ]]
  [[ "$output" == *"core"* ]]
  [[ "$output" == *"keyed"* ]]
}

@test "тир каталога согласован с ключами: keyed тогда и только тогда, когда есть ключ" {
  local file tier vars
  for file in "$STATION"/catalog/*.json; do
    tier="$(jq -r .tier "$file")"
    # сколько переменных требует запись: requiresEnv у stdio + env у http-заголовков
    vars="$(jq -r '[(.requiresEnv // [])[], ((.headers // {}) | to_entries[] | .value.env)] | map(select(. != null)) | length' "$file")"
    case "$tier" in
      core|keyed) ;;
      *) echo "$file: tier=$tier (нужен core или keyed)"; false ;;
    esac
    if [ "$vars" -eq 0 ]; then
      [ "$tier" = "core" ] || { echo "$file: tier=$tier, но ключей не требует — сервер уедет в базовый набор"; false; }
    else
      [ "$tier" = "keyed" ] || { echo "$file: tier=$tier, но требует ключ ($vars) — ключ ставился бы по умолчанию"; false; }
    fi
  done
}

@test "install без аргументов ставит только core и не ставит keyed" {
  run bash "$STATION/bin/mcp-station.sh"
  [ "$status" -eq 0 ]
  local n
  n="$(core_count)"
  run bash -c 'jq -r ".mcpServers | keys | length" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "$n" ]
  run bash -c 'jq -r ".mcp | keys | length" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "$n" ]
  run bash -c 'jq -r ".mcpServers | keys | length" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "$n" ]
  # ни одного сервера с ключом
  run bash -c 'jq -r "[.mcpServers | keys[] | select(. == \"exa\" or . == \"tavily\" or . == \"firecrawl\")] | length" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "0" ]
}

@test "install --profile keyed без ключей не ставит и говорит одной строкой, что делать" {
  rm -f "$SECRETS_FILE"
  run bash "$STATION/bin/mcp-station.sh" install --profile keyed
  [ "$status" -eq 1 ]
  [[ "$output" == *"нужен ключ EXA_API_KEY"* ]]
  [[ "$output" == *"bin/keys.sh add exa"* ]]
  [[ "$output" == *"повтори mcp-station install exa"* ]]
  # строка про ключ — одна на сервер, а не на каждого клиента
  [ "$(printf '%s\n' "$output" | grep -c 'нужен ключ EXA_API_KEY')" -eq 1 ]
  [ ! -e "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
  [ ! -e "$MCP_STATION_HOME/.local/state/mcp-station/installed.json" ]
}

@test "install --profile keyed с ключами ставит все keyed-серверы" {
  run bash "$STATION/bin/mcp-station.sh" install --profile keyed
  [ "$status" -eq 0 ]
  local n
  n="$(keyed_count)"
  run bash -c 'jq -r ".mcpServers | keys | length" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "$n" ]
  run bash -c 'jq -r ".mcpServers.tavily.command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "bash" ]
  run bash -c 'jq -r ".mcp.exa.type" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "remote" ]
}

@test "install --profile all ставит весь каталог в оба клиента в их формате" {
  run bash "$STATION/bin/mcp-station.sh" install --profile all
  [ "$status" -eq 0 ]
  [ -f "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
  [ -f "$MCP_STATION_HOME/.config/opencode/opencode.json" ]

  run bash -c 'jq -r ".mcpServers[\"skills-hub\"].command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "bash" ]
  run bash -c 'jq -r ".mcp[\"skills-hub\"].type" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "local" ]
  run bash -c 'jq -r ".mcpServers.exa.type" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "http" ]
  run bash -c 'jq -r ".mcp.exa.type" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "remote" ]
  run bash -c 'jq -r ".mcpServers | keys | length" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "$(ls "$STATION"/catalog/*.json | wc -l)" ]
}

@test "install идемпотентен" {
  bash "$STATION/bin/mcp-station.sh" --profile all >/dev/null
  local before
  before="$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json")"

  run bash "$STATION/bin/mcp-station.sh" --profile all
  [ "$status" -eq 0 ]
  [[ "$output" == *"уже стоит"* ]]
  [[ "$output" != *"записан"* ]]
  [ "$before" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json")" ]
}

@test "dry-run не пишет ничего" {
  run bash "$STATION/bin/mcp-station.sh" --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"dry-run"* ]]
  [ ! -e "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
  [ ! -e "$MCP_STATION_HOME/.config/opencode/opencode.json" ]
}

@test "remove снимает сервер у обоих клиентов" {
  bash "$STATION/bin/mcp-station.sh" >/dev/null
  run bash "$STATION/bin/mcp-station.sh" remove skills-hub
  [ "$status" -eq 0 ]
  run bash -c 'jq -r ".mcpServers | has(\"skills-hub\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "false" ]
  run bash -c 'jq -r ".mcp | has(\"skills-hub\")" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "false" ]
  run bash -c 'jq -r ".mcpServers | has(\"wiki\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "true" ]
}

@test "camoufox: ставится во все три клиента, повтор не меняет, remove снимает" {
  run bash "$STATION/bin/mcp-station.sh" install camoufox
  [ "$status" -eq 0 ]

  run bash -c 'jq -r ".mcpServers[\"camoufox\"].command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "bash" ]
  run bash -c 'jq -r ".mcpServers[\"camoufox\"].args[0]" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "-lc" ]
  run bash -c 'jq -r ".mcp[\"camoufox\"].type" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "local" ]
  run bash -c 'jq -r ".mcp[\"camoufox\"].command | length" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "3" ]

  # окружение в рантайме ставится отдельно: установка записи его не требует
  [ ! -e "$MCP_STATION_HOME/.venvs/camoufox-research" ]

  local before
  before="$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.pi/agent/mcp.json" \
    "$MCP_STATION_HOME/.config/opencode/opencode.json")"
  run bash "$STATION/bin/mcp-station.sh" install camoufox
  [ "$status" -eq 0 ]
  [[ "$output" == *"уже стоит"* ]]
  [ "$before" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.pi/agent/mcp.json" \
    "$MCP_STATION_HOME/.config/opencode/opencode.json")" ]

  run bash "$STATION/bin/mcp-station.sh" remove camoufox
  [ "$status" -eq 0 ]
  run bash -c 'jq -r ".mcp | has(\"camoufox\")" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "false" ]
  run bash -c 'jq -r ".mcpServers | has(\"camoufox\")" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "false" ]
  run bash -c 'jq -r ".mcpServers | length" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "0" ]
}

@test "camoufox: без окружения в рантайме подсказывает установщик, с окружением — стартует" {
  bash "$STATION/bin/mcp-station.sh" install camoufox >/dev/null
  local script
  script="$(jq -r '.mcpServers["camoufox"].args[1]' "$MCP_STATION_HOME/.omp/agent/mcp.json")"

  # venv нет — клиент получает внятную причину и шаг установки, а не молчание
  run env HOME="$MCP_STATION_HOME" bash -c "$script"
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет окружения в рантайме"* ]]
  [[ "$output" == *"scripts/install.sh"* ]]

  # появилось окружение — запускается консольный скрипт с профилем по умолчанию
  mkdir -p "$MCP_STATION_HOME/.venvs/camoufox-research/bin"
  cat >"$MCP_STATION_HOME/.venvs/camoufox-research/bin/camoufox-research" <<'SH'
#!/usr/bin/env bash
printf 'caps=%s\n' "${CAMOUFOX_CAPS:-}"
SH
  chmod +x "$MCP_STATION_HOME/.venvs/camoufox-research/bin/camoufox-research"

  run env HOME="$MCP_STATION_HOME" bash -c "$script"
  [ "$status" -eq 0 ]
  # дефолт записи — профиль агента целиком: ресёрч, чтение страниц, живая вкладка, картинки
  [ "$output" = "caps=research,browser,session,vision" ]

  # заданный снаружи профиль станция не перетирает
  run env HOME="$MCP_STATION_HOME" CAMOUFOX_CAPS=probe bash -c "$script"
  [ "$status" -eq 0 ]
  [ "$output" = "caps=probe" ]
}

@test "check: файлы и ключи на месте, пропажа — сообщается" {
  run bash "$STATION/bin/mcp-station.sh" check
  [ "$status" -eq 0 ]

  mv "$MCP_STATION_HOME/.agents/skills/skills-ops/mcp/server.mjs" "$BATS_TEST_TMPDIR/keep.mjs"
  run bash "$STATION/bin/mcp-station.sh" check skills-hub
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет файла"* ]]

  # сервер с локальной сборкой проверяется так же: пропал файл — check ругается
  mv "$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/src/server.py" "$BATS_TEST_TMPDIR/keep.py"
  run bash "$STATION/bin/mcp-station.sh" check stealth-browser
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет файла"* ]]
  mv "$BATS_TEST_TMPDIR/keep.py" "$MCP_STATION_HOME/.agents/mcp/stealth-browser-mcp/src/server.py"

  mv "$SECRETS_FILE" "$SECRETS_FILE.gone"
  run bash "$STATION/bin/mcp-station.sh" check firecrawl
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет файла ключей"* ]]
}

@test "ключи не утекают в конфиг omp, а opencode получает их из файла" {
  bash "$STATION/bin/mcp-station.sh" install lazyweb >/dev/null
  run bash -c 'jq -r ".mcpServers.lazyweb.headers.Authorization" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == '!set -a;'* ]]
  [[ "$output" != *"test-lazyweb"* ]]
  run bash -c 'jq -r ".mcp.lazyweb.headers.Authorization" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "Bearer test-lazyweb" ]
}

@test "keyed без ключа не ставится, а после keys.sh add ставится по повторной команде" {
  rm -f "$SECRETS_FILE"
  run bash "$STATION/bin/mcp-station.sh" install exa
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет ключа"* ]] || [[ "$output" == *"нужен ключ EXA_API_KEY"* ]]
  [ ! -e "$MCP_STATION_HOME/.config/opencode/opencode.json" ]

  # ключ завели — та же команда ставит запись, opencode получает значение из файла
  printf 'EXA_API_KEY=test-exa\n' >"$SECRETS_FILE"
  run bash "$STATION/bin/mcp-station.sh" install exa
  [ "$status" -eq 0 ]
  [[ "$output" == *"записан"* ]]
  run bash -c 'jq -r ".mcp.exa.headers[\"x-api-key\"]" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "test-exa" ]
  # omp подставляет значение на старте сервера, ключа в конфиге нет
  run bash -c 'jq -r ".mcpServers.exa.headers[\"x-api-key\"]" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == '!set -a;'* ]]
}

@test "dry-run без ключей ничего не пишет и говорит, чего не хватает" {
  rm -f "$SECRETS_FILE"
  run bash "$STATION/bin/mcp-station.sh" install exa --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"EXA_API_KEY"* ]]
  [ ! -e "$MCP_STATION_HOME/.config/opencode/opencode.json" ]
  [ ! -e "$STATE_FILE" ]
}

@test "status показывает тир и свежесть" {
  bash "$STATION/bin/mcp-station.sh" install skills-hub >/dev/null
  run bash "$STATION/bin/mcp-station.sh" status
  [ "$status" -eq 0 ]
  [[ "$output" == *"нет из каталога"* ]]
  [[ "$output" == *"core"* ]]
  [[ "$output" == *"актуально"* ]]

  # расхождение видно сразу: испортили запись — «устарело», подложили чужую — «чужое»
  jq '.mcpServers["skills-hub"].args[1] = "подменено"' "$MCP_STATION_HOME/.omp/agent/mcp.json" >"$BATS_TEST_TMPDIR/j.json"
  mv "$BATS_TEST_TMPDIR/j.json" "$MCP_STATION_HOME/.omp/agent/mcp.json"
  jq '.mcpServers["manual-thing"] = {command: "nope"}' "$MCP_STATION_HOME/.omp/agent/mcp.json" >"$BATS_TEST_TMPDIR/j.json"
  mv "$BATS_TEST_TMPDIR/j.json" "$MCP_STATION_HOME/.omp/agent/mcp.json"
  run bash "$STATION/bin/mcp-station.sh" status
  [ "$status" -eq 0 ]
  [[ "$output" == *"устарело"* ]]
  [[ "$output" == *"чужое"* ]]
  [[ "$output" == *"вне каталога: manual-thing (чужое, не трогаю)"* ]]
}

@test "outdated: пустой HOME — всё missing, сводка и JSON по контракту" {
  run bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$status" -eq 0 ]
  local total
  total="$(ls "$STATION"/catalog/*.json | wc -l)"
  [ "$(jq -r .ok <<<"$output")" = "true" ]
  [ "$(jq -r .schema <<<"$output")" = "1" ]
  [ "$(jq -r .catalog <<<"$output")" = "$total" ]
  [ "$(jq -r .state_file <<<"$output")" = "$STATE_FILE" ]
  [ "$(jq -r .summary.missing <<<"$output")" = "$total" ]
  [ "$(jq -r .summary.current <<<"$output")" = "0" ]
  # форма записи сервера — как в контракте
  [ "$(jq -r '.servers[0] | keys | sort | join(",")' <<<"$output")" = "clients,name,status,tier,why" ]
  [ "$(jq -r '.servers[] | select(.name == "exa") | .tier' <<<"$output")" = "keyed" ]
  [ "$(jq -r '.servers[] | select(.name == "exa") | .status' <<<"$output")" = "missing" ]
  [ "$(jq -r '.servers[] | select(.name == "exa") | .clients | map(.client + ":" + .state) | join(",")' <<<"$output")" = "omp:absent,opencode:absent,pi:absent" ]
}

@test "outdated ловит missing, changed, orphan и foreign" {
  bash "$STATION/bin/mcp-station.sh" >/dev/null                     # core
  run bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r .summary.current <<<"$output")" = "$(core_count)" ]
  [ "$(jq -r .summary.missing <<<"$output")" = "$(keyed_count)" ]

  # чужая запись: так пишет camoufox установщик проекта — абсолютным путём к venv
  jq --arg exe "$BATS_TEST_TMPDIR/venvs/camoufox-research/bin/camoufox-research" \
    '.mcpServers.camoufox = {command: $exe}' "$MCP_STATION_HOME/.omp/agent/mcp.json" >"$BATS_TEST_TMPDIR/j.json"
  mv "$BATS_TEST_TMPDIR/j.json" "$MCP_STATION_HOME/.omp/agent/mcp.json"
  run bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r '.servers[] | select(.name == "camoufox") | .status' <<<"$output")" = "foreign" ]
  [ "$(jq -r '.servers[] | select(.name == "camoufox") | .clients[] | select(.client == "omp") | .state' <<<"$output")" = "foreign" ]
  [[ "$(jq -r '.servers[] | select(.name == "camoufox") | .why' <<<"$output")" == *"не наша запись"* ]]

  # каталог-двойник: у wiki другой argv, inspo в каталоге больше нет
  catalog_copy
  jq '.argv[2] = "exec node \"$HOME/.agents/wiki-station/mcp/other.mjs\""' "$CATALOG_TWIN/wiki.json" >"$BATS_TEST_TMPDIR/w.json"
  mv "$BATS_TEST_TMPDIR/w.json" "$CATALOG_TWIN/wiki.json"
  rm "$CATALOG_TWIN/inspo.json"
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$status" -eq 0 ]
  [ "$(jq -r '.servers[] | select(.name == "wiki") | .status' <<<"$output")" = "changed" ]
  [[ "$(jq -r '.servers[] | select(.name == "wiki") | .why' <<<"$output")" == *"каталог изменился: argv"* ]]
  [ "$(jq -r '.servers[] | select(.name == "inspo") | .status' <<<"$output")" = "orphan" ]
  [ "$(jq -r .summary.orphan <<<"$output")" = "1" ]
  [ "$(jq -r .summary.foreign <<<"$output")" = "1" ]
  [ "$(jq -r .summary.changed <<<"$output")" = "1" ]

  # человекочитаемый вывод говорит то же самое
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" outdated
  [[ "$output" == *"changed  wiki"* ]]
  [[ "$output" == *"orphan   inspo"* ]]
  [[ "$output" == *"foreign  camoufox"* ]]
}

@test "update: переписывает изменившееся, добавляет недостающее, идемпотентен" {
  bash "$STATION/bin/mcp-station.sh" >/dev/null
  local before
  before="$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json" "$MCP_STATION_HOME/.pi/agent/mcp.json")"

  # нечего делать — второй прогон ничего не пишет: ни конфигов, ни состояния
  local state_before
  state_before="$(md5sum "$STATE_FILE")"
  run bash "$STATION/bin/mcp-station.sh" update
  [ "$status" -eq 0 ]
  [[ "$output" == *"уже стоит"* ]]
  [ "$before" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json" "$MCP_STATION_HOME/.pi/agent/mcp.json")" ]
  [ "$state_before" = "$(md5sum "$STATE_FILE")" ]

  # каталог изменился (без semver — по содержимому записи)
  catalog_copy
  jq '.argv[2] = "exec node \"$HOME/.agents/wiki-station/mcp/other.mjs\""' "$CATALOG_TWIN/wiki.json" >"$BATS_TEST_TMPDIR/w.json"
  mv "$BATS_TEST_TMPDIR/w.json" "$CATALOG_TWIN/wiki.json"

  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" update --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"будет переписан"* ]]
  [[ "$output" == *"каталог изменился: argv"* ]]
  [ "$before" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json" "$MCP_STATION_HOME/.pi/agent/mcp.json")" ]

  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" update
  [ "$status" -eq 0 ]
  [[ "$output" == *"переписан"* ]]
  run bash -c 'jq -r ".mcpServers.wiki.args[1]" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == *"other.mjs"* ]]

  # после перезаписи состояние снова сходится с каталогом
  local after
  after="$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json" "$MCP_STATION_HOME/.pi/agent/mcp.json")"
  [ "$before" != "$after" ]
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" update
  [ "$status" -eq 0 ]
  [[ "$output" != *"переписан"* ]]
  [ "$after" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.config/opencode/opencode.json" "$MCP_STATION_HOME/.pi/agent/mcp.json")" ]
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r '.summary | .current + .changed + .missing' <<<"$output")" = "$(ls "$CATALOG_TWIN"/*.json | wc -l)" ]

  # чужая запись обновлением не перетирается, но и не мешает остальным
  jq --arg exe "$BATS_TEST_TMPDIR/venvs/camoufox-research/bin/camoufox-research" \
    '.mcpServers.camoufox = {command: $exe}' "$MCP_STATION_HOME/.omp/agent/mcp.json" >"$BATS_TEST_TMPDIR/j.json"
  mv "$BATS_TEST_TMPDIR/j.json" "$MCP_STATION_HOME/.omp/agent/mcp.json"
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" update
  [ "$status" -eq 0 ]
  [[ "$output" == *"не трогаю, это не наша запись"* ]]
  run bash -c 'jq -r ".mcpServers.camoufox.command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == *"camoufox-research"* ]]
}

@test "update --prune снимает сироту и не трогает чужие записи" {
  bash "$STATION/bin/mcp-station.sh" install inspo >/dev/null
  jq --arg exe "$BATS_TEST_TMPDIR/venvs/camoufox-research/bin/camoufox-research" \
    '.mcpServers.camoufox = {command: $exe} | .mcpServers["manual-thing"] = {command: "nope"}' \
    "$MCP_STATION_HOME/.omp/agent/mcp.json" >"$BATS_TEST_TMPDIR/j.json"
  mv "$BATS_TEST_TMPDIR/j.json" "$MCP_STATION_HOME/.omp/agent/mcp.json"

  catalog_copy
  rm "$CATALOG_TWIN/inspo.json"   # inspo больше не в каталоге — наша запись стала сиротой

  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r '.servers[] | select(.name == "inspo") | .status' <<<"$output")" = "orphan" ]
  [ "$(jq -r '.servers[] | select(.name == "manual-thing") | .status' <<<"$output")" = "foreign" ]

  # без --yes и без терминала сирот не снимаем — честный отказ
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash -c '"$1" update --prune < /dev/null' _ "$STATION/bin/mcp-station.sh"
  [ "$status" -eq 1 ]
  run bash -c 'jq -r ".mcpServers | has(\"inspo\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "true" ]

  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" update --prune --yes
  [ "$status" -eq 0 ]
  [[ "$output" == *"снят: в каталоге его больше нет"* ]]
  run bash -c 'jq -r ".mcpServers | has(\"inspo\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "false" ]
  # чужое осталось на месте — и то, что в каталоге есть, и то, чего в нём нет
  run bash -c 'jq -r ".mcpServers.camoufox.command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == *"camoufox-research"* ]]
  run bash -c 'jq -r ".mcpServers | has(\"manual-thing\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "true" ]
  run env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r .summary.orphan <<<"$output")" = "0" ]
  [ "$(jq -r .summary.foreign <<<"$output")" = "2" ]
}

@test "rollback возвращает конфиги и состояние к прошлому снимку" {
  bash "$STATION/bin/mcp-station.sh" install skills-hub >/dev/null
  bash "$STATION/bin/mcp-station.sh" install camoufox >/dev/null
  run bash "$STATION/bin/mcp-station.sh" remove camoufox
  [ "$status" -eq 0 ]
  run bash -c 'jq -r ".mcpServers | has(\"camoufox\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "false" ]

  run bash "$STATION/bin/mcp-station.sh" rollback
  [ "$status" -eq 0 ]
  [[ "$output" == *"возвращён к снимку"* ]]
  run bash -c 'jq -r ".mcpServers | has(\"camoufox\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "true" ]
  # состояние тоже вернулось: запись снова признаётся своей
  run bash "$STATION/bin/mcp-station.sh" outdated --json
  [ "$(jq -r '.servers[] | select(.name == "camoufox") | .status' <<<"$output")" = "current" ]

  # дальше откат снимает установку целиком, а когда снимков нет — честно говорит об этом
  run bash "$STATION/bin/mcp-station.sh" rollback
  [ "$status" -eq 0 ]
  run bash -c 'jq -r ".mcpServers | has(\"camoufox\")" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "false" ]
  run bash "$STATION/bin/mcp-station.sh" rollback
  [ "$status" -eq 0 ]
  [ ! -e "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
  run bash "$STATION/bin/mcp-station.sh" rollback
  [ "$status" -eq 1 ]
  [[ "$output" == *"откатывать нечего"* ]]
}

@test "состояние станции лежит в рантайме и описывает отпечатки" {
  bash "$STATION/bin/mcp-station.sh" install skills-hub >/dev/null
  [ -f "$STATE_FILE" ]
  local tier clients print
  tier="$(jq -r '.servers["skills-hub"].tier' "$STATE_FILE")"
  clients="$(jq -r '.servers["skills-hub"].clients | keys | join(",")' "$STATE_FILE")"
  print="$(jq -r '.servers["skills-hub"].clients.omp.fingerprint | length' "$STATE_FILE")"
  [ "$(jq -r .schema "$STATE_FILE")" = "1" ]
  [ "$(jq -r '.catalog_hash | length' "$STATE_FILE")" = "64" ]
  [ "$tier" = "core" ]
  [ "$clients" = "omp,opencode,pi" ]
  [ "$print" = "64" ]
  # состояние не в репозитории и не в конфигах клиентов
  [ ! -e "$STATION/installed.json" ]
  [ "$(jq -r '.mcpServers["skills-hub"] | has("fingerprint")' "$MCP_STATION_HOME/.omp/agent/mcp.json")" = "false" ]
}

@test "в проекте нет абсолютных путей" {
  local checker="$STATION/../skills-hub/contrib/check-paths.sh"
  [[ -f "$checker" ]] || skip "сканер хаба не найден"
  run bash "$checker" "$STATION"
  [ "$status" -eq 0 ]
  [[ "$output" == *"чисто"* ]]
}

@test "keys: несколько ключей на сервер, маскирование, удаление" {
  run bash "$STATION/bin/keys.sh" add exa --key exa-a
  [ "$status" -eq 0 ]
  [[ "$output" == *"EXA_API_KEY_2"* ]]

  run bash "$STATION/bin/keys.sh" add exa --key exa-b
  [[ "$output" == *"EXA_API_KEY_3"* ]]

  run bash "$STATION/bin/keys.sh" list
  [[ "$output" == *"EXA_API_KEY_3"* ]]
  [[ "$output" != *"test-exa"* ]]
  [[ "$output" != *"exa-a"* ]]

  run bash "$STATION/bin/keys.sh" remove exa
  [ "$status" -eq 0 ]
  run bash -c 'grep -c "^EXA_API_KEY_3=" "$1" || true' _ "$SECRETS_FILE"
  [ "$output" = "0" ]
  run bash -c 'grep -c "^EXA_API_KEY_2=" "$1"' _ "$SECRETS_FILE"
  [ "$output" = "1" ]
  [ "$(stat -c %a "$SECRETS_FILE")" = "600" ]
}

@test "keypool: при отказе ключа переключается на рабочий" {
  local port=$((20000 + RANDOM % 10000))
  local dir="$BATS_TEST_TMPDIR/pool"
  mkdir -p "$dir/catalog"
  cat >"$dir/fake-http.mjs" <<'JS'
import { createServer } from "node:http";
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    if (req.headers["x-api-key"] !== "good") {
      res.writeHead(401).end("nope");
      return;
    }
    const message = JSON.parse(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { ok: true, key: "good" } }));
  });
});
server.listen(Number(process.env.PORT), "127.0.0.1");
JS
  cat >"$dir/catalog/fake.json" <<JSON
{
  "name": "fake",
  "kind": "http",
  "tier": "keyed",
  "description": "фейковый http-MCP",
  "url": "http://127.0.0.1:$port/mcp",
  "headers": { "x-api-key": { "env": "FAKE_KEY" } },
  "clients": ["omp", "opencode"]
}
JSON
  printf 'FAKE_KEY=bad\nFAKE_KEY_2=good\n' >"$dir/secrets.env"
  PORT="$port" node "$dir/fake-http.mjs" &
  local server_pid=$!
  sleep 1

  run env PORT="$port" MCP_STATION_CATALOG="$dir/catalog" MCP_STATION_SECRETS="$dir/secrets.env" \
    bash -c 'printf "%s\n" "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"initialize\"}" | node "$1"/bin/keypool.mjs --server fake' _ "$STATION"
  kill "$server_pid" 2>/dev/null || true

  [ "$status" -eq 0 ]
  [[ "$output" == *'"key":"good"'* ]]
  [[ "$output" == *"пробую следующий"* ]]
}

@test "keypool round-robin: два ключа используются по кругу" {
  local port=$((30000 + RANDOM % 10000))
  local dir="$BATS_TEST_TMPDIR/rr"
  mkdir -p "$dir/catalog"
  cat >"$dir/echo-http.mjs" <<'JS'
import { createServer } from "node:http";
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const message = JSON.parse(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { seen: req.headers["x-api-key"] } }));
  });
});
server.listen(Number(process.env.PORT), "127.0.0.1");
JS
  cat >"$dir/catalog/fake.json" <<JSON
{
  "name": "fake",
  "kind": "http",
  "tier": "keyed",
  "description": "эхо ключа",
  "url": "http://127.0.0.1:$port/mcp",
  "headers": { "x-api-key": { "env": "FAKE_KEY" } },
  "clients": ["omp"]
}
JSON
  printf 'FAKE_KEY=k1\nFAKE_KEY_2=k2\n' >"$dir/secrets.env"
  PORT="$port" node "$dir/echo-http.mjs" &
  local server_pid=$!
  sleep 1

  run env MCP_STATION_CATALOG="$dir/catalog" MCP_STATION_SECRETS="$dir/secrets.env" MCP_STATION_POOL_STRATEGY=round-robin \
    bash -c 'printf "%s\n%s\n" "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"a\"}" "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"b\"}" | node "$1"/bin/keypool.mjs --server fake' _ "$STATION"
  kill "$server_pid" 2>/dev/null || true

  [ "$status" -eq 0 ]
  [[ "$output" == *'"seen":"k1"'* ]]
  [[ "$output" == *'"seen":"k2"'* ]]
}

@test "install --pool: http-серверы идут через шим пула ключей" {
  run bash "$STATION/bin/mcp-station.sh" install exa --pool
  [ "$status" -eq 0 ]
  [ -x "$MCP_STATION_HOME/.local/bin/mcp-keypool" ]

  run bash -c 'jq -r ".mcpServers.exa.command" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [ "$output" = "bash" ]
  run bash -c 'jq -r ".mcpServers.exa.args[1]" "$1"' _ "$MCP_STATION_HOME/.omp/agent/mcp.json"
  [[ "$output" == *"mcp-keypool"* ]]
  run bash -c 'jq -r ".mcp.exa.command[1]" "$1"' _ "$MCP_STATION_HOME/.config/opencode/opencode.json"
  [ "$output" = "-lc" ]
  # повтор с --pool ничего не переписывает
  local before
  before="$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json")"
  run bash "$STATION/bin/mcp-station.sh" install exa --pool
  [ "$status" -eq 0 ]
  [ "$before" = "$(md5sum "$MCP_STATION_HOME/.omp/agent/mcp.json")" ]
}

@test "install --client pi: mcp.json для pi-mcp-adapter, http без type" {
  run bash "$STATION/bin/mcp-station.sh" install --profile all --client pi
  [ "$status" -eq 0 ]
  [ -f "$MCP_STATION_HOME/.pi/agent/mcp.json" ]

  run bash -c 'jq -r ".mcpServers | keys | length" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "$(ls "$STATION"/catalog/*.json | wc -l)" ]
  run bash -c 'jq -r ".mcpServers[\"skills-hub\"].command" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "bash" ]
  run bash -c 'jq -r ".mcpServers.exa | has(\"type\")" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [ "$output" = "false" ]
  run bash -c 'jq -r ".mcpServers.exa.url" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [[ "$output" == https://mcp.exa.ai/* ]]
  run bash -c 'jq -r ".mcpServers.exa.headers[\"x-api-key\"]" "$1"' _ "$MCP_STATION_HOME/.pi/agent/mcp.json"
  [[ "$output" == '!set -a;'* ]]
  # у omp (тот же файл каталога, другой клиент) файл не тронут
  [ ! -e "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
}

@test "pi: файл принимается парсером самого адаптера" {
  local adapter="$HOME/.pi/agent/npm/node_modules/pi-mcp-adapter/dist/config.js"
  [[ -f "$adapter" ]] || skip "pi-mcp-adapter не установлен"
  bash "$STATION/bin/mcp-station.sh" install --profile all --client pi >/dev/null

  run node -e "
import('$adapter').then((m) => {
  const cfg = m.loadMcpConfig('$MCP_STATION_HOME/.pi/agent/mcp.json');
  console.log(Object.keys(cfg.mcpServers).sort().join(','));
}).catch((error) => { console.error(error.message); process.exit(1); });
"
  [ "$status" -eq 0 ]
  # ожидаемый набор берём из каталога: тест проверяет парсер, а не состав каталога
  expected="$(jq -r .name "$STATION"/catalog/*.json | sort | paste -sd, -)"
  [ "$output" = "$expected" ]
}

@test "windows: keys.ps1 и станция работают под pwsh" {
  command -v pwsh >/dev/null 2>&1 || skip "pwsh не установлен"

  run pwsh -NoProfile -File "$STATION/bin/mcp-station.ps1" list
  [ "$status" -eq 0 ]
  [[ "$output" == *"skills-hub"* ]]

  run pwsh -NoProfile -File "$STATION/bin/mcp-station.ps1" -WhatIf
  [ "$status" -eq 0 ]
  [[ "$output" == *"dry-run"* ]]
  [ ! -e "$MCP_STATION_HOME/.omp/agent/mcp.json" ]

  run pwsh -NoProfile -File "$STATION/bin/keys.ps1" add exa --key exa-win
  [ "$status" -eq 0 ]
  run pwsh -NoProfile -File "$STATION/bin/keys.ps1" list
  [ "$status" -eq 0 ]
  [[ "$output" == *"EXA_API_KEY"* ]]
}

# ---------------------------------------------------------------- verify: живое рукопожатие

# Заглушки MCP-серверов для verify. Каждая пишет свой pid (а good — ещё и pid своего ребёнка) в
# STUB_PIDS: по этим pid тест проверяет, что после прогона не осталось сирот.
stub_servers() {
  STUBS="$BATS_TEST_TMPDIR/stubs"
  export STUBS
  export STUB_PIDS="$BATS_TEST_TMPDIR/stub-pids"
  mkdir -p "$STUBS"
  : >"$STUB_PIDS"

  # отвечает по протоколу; держит внука, чтобы проверить, что гасится вся группа процессов
  cat >"$STUBS/good.mjs" <<'JS'
import { appendFileSync } from "node:fs";
import { spawn } from "node:child_process";
const child = spawn("sleep", ["300"], { stdio: "ignore" });
appendFileSync(process.env.STUB_PIDS, `${child.pid}\n`);
appendFileSync(process.env.STUB_PIDS, `${process.pid}\n`);
const reply = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString();
  let at;
  while ((at = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, at).trim();
    buffer = buffer.slice(at + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method === "initialize") {
      reply({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1.0" } } });
    } else if (message.method === "tools/list") {
      reply({ jsonrpc: "2.0", id: message.id, result: { tools: [{ name: "a" }, { name: "b" }, { name: "c" }] } });
    }
  }
});
JS

  # молчит и не умирает: так выглядит сервер, который не успел подняться
  cat >"$STUBS/silent.mjs" <<'JS'
import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_PIDS, `${process.pid}\n`);
setInterval(() => {}, 1000);
JS

  # падает с кодом 1: так выглядит несобранный сервер
  cat >"$STUBS/crash.mjs" <<'JS'
import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_PIDS, `${process.pid}\n`);
process.stderr.write("заглушка упала: нет окружения в рантайме\n");
process.exit(1);
JS

  # мусор в stdout: stdout — это протокол, посторонняя строка считается поломкой
  cat >"$STUBS/junk.mjs" <<'JS'
import { appendFileSync } from "node:fs";
appendFileSync(process.env.STUB_PIDS, `${process.pid}\n`);
process.stdout.write("это не JSON-RPC, а мусор\n");
setInterval(() => {}, 1000);
JS
}

# Конфиги трёх клиентов с записями ровно такими, какими их получит клиент: у omp и pi — command+args,
# у opencode — command массивом. Аргументы — пары «имя:скрипт».
verify_clients() {
  local dir="$MCP_STATION_HOME" omp="{}" pi="{}" oc="{}" pair name script
  mkdir -p "$dir/.omp/agent" "$dir/.pi/agent" "$dir/.config/opencode"
  for pair in "$@"; do
    name="${pair%%:*}"
    script="${pair#*:}"
    omp="$(jq -c --arg n "$name" --arg s "exec node $script" '. + {($n): {command: "bash", args: ["-lc", $s]}}' <<<"$omp")"
    pi="$(jq -c --arg n "$name" --arg s "exec node $script" '. + {($n): {command: "bash", args: ["-lc", $s]}}' <<<"$pi")"
    oc="$(jq -c --arg n "$name" --arg s "exec node $script" '. + {($n): {type: "local", command: ["bash", "-lc", $s]}}' <<<"$oc")"
  done
  printf '%s\n' "$omp" | jq '{mcpServers: .}' >"$dir/.omp/agent/mcp.json"
  printf '%s\n' "$pi" | jq '{mcpServers: .}' >"$dir/.pi/agent/mcp.json"
  printf '%s\n' "$oc" | jq '{mcp: .}' >"$dir/.config/opencode/opencode.json"
}

@test "verify: рукопожатие по каждому клиенту — connected, timeout, spawn-failed, no-handshake" {
  stub_servers
  verify_clients "good:$STUBS/good.mjs" "silent:$STUBS/silent.mjs" "crash:$STUBS/crash.mjs" "junk:$STUBS/junk.mjs"

  local out rc=0
  out="$(bash "$STATION/bin/mcp-station.sh" verify --timeout 2 --json 2>"$BATS_TEST_TMPDIR/progress.txt")" || rc=$?
  [ "$rc" -eq 1 ]
  [ "$(jq -r .ok <<<"$out")" = "false" ]
  [ "$(jq -r .schema <<<"$out")" = "1" ]
  [ "$(jq -r .timeout <<<"$out")" = "2" ]
  [ "$(jq -r '.clients | length' <<<"$out")" = "3" ]
  [ "$(jq -r '.clients[0].client' <<<"$out")" = "omp" ]
  [ "$(jq -r '.clients[0].label' <<<"$out")" = "omp/pi" ]
  [ "$(jq -r '.clients[0].file' <<<"$out")" = "$MCP_STATION_HOME/.omp/agent/mcp.json" ]
  [ "$(jq -r '.clients[0].installed | sort | join(",")' <<<"$out")" = "crash,good,junk,silent" ]
  # у каждой записи своё состояние, а у отвечающей видно сервер и число тулов
  [ "$(jq -r '.clients[0].servers[] | select(.name == "good") | .state' <<<"$out")" = "connected" ]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "good") | .tools' <<<"$out")" = "3" ]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "good") | .server' <<<"$out")" = "stub 1.0" ]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "silent") | .state' <<<"$out")" = "timeout" ]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "silent") | .error' <<<"$out")" = "нет ответа на initialize" ]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "crash") | .state' <<<"$out")" = "spawn-failed" ]
  [[ "$(jq -r '.clients[0].servers[] | select(.name == "crash") | .error' <<<"$out")" == *"кодом 1"* ]]
  [ "$(jq -r '.clients[0].servers[] | select(.name == "junk") | .state' <<<"$out")" = "no-handshake" ]
  # запись сервера — строго по контракту, и её видно у видящего клиента тоже
  [ "$(jq -r '.clients[0].servers[0] | keys | sort | join(",")' <<<"$out")" = "error,ms,name,server,state,tools" ]
  [ "$(jq -r '[.clients[].servers[] | select(.name == "good") | .state] | unique | join(",")' <<<"$out")" = "connected" ]
  [ "$(jq -c .summary <<<"$out")" = '{"total":12,"connected":3,"failed":9}' ]
  # прогресс не мешает машинному выводу: в --json он уходит в stderr, stdout остаётся чистым JSON
  [[ "$(cat "$BATS_TEST_TMPDIR/progress.txt")" == *"проверяю"* ]]

  # человекочитаемый вывод говорит то же самое, с миллисекундами и числом тулов
  run bash "$STATION/bin/mcp-station.sh" verify good --timeout 2
  [ "$status" -eq 0 ]
  [[ "$output" == *"good: connected"* ]]
  [[ "$output" == *"тулов 3"* ]]
  [[ "$output" == *"итог: проверок 3, connected 3, не поднялось 0"* ]]
}

@test "verify: имена и --exclude выбирают подмножество, отсутствующая запись видна" {
  stub_servers
  verify_clients "good:$STUBS/good.mjs" "silent:$STUBS/silent.mjs"

  # только good: всё поднялось — код возврата 0
  run bash "$STATION/bin/mcp-station.sh" verify good --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" == *"good: connected"* ]]
  [[ "$output" != *"silent"* ]]

  # --exclude выкидывает тяжёлое из полного прогона
  run bash "$STATION/bin/mcp-station.sh" verify --exclude silent --timeout 2
  [ "$status" -eq 0 ]
  [[ "$output" == *"good: connected"* ]]
  [[ "$output" != *"silent"* ]]

  # без --exclude молчащая запись упирается в таймаут, и это видно в коде возврата
  run bash "$STATION/bin/mcp-station.sh" verify --timeout 1
  [ "$status" -eq 1 ]
  [[ "$output" == *"silent: timeout"* ]]

  # на длинном ожидании видно, почему висит: сервер поднимает браузер, это долго
  run bash "$STATION/bin/mcp-station.sh" verify silent --client omp --timeout 6
  [ "$status" -eq 1 ]
  [[ "$output" == *"поднимаю браузер, это долго"* ]]

  # имени нет в конфиге — поднимать нечего, и это тоже провал, а не молчание
  run bash "$STATION/bin/mcp-station.sh" verify ghost --timeout 2
  [ "$status" -eq 1 ]
  [[ "$output" == *"ghost: spawn-failed"* ]]
  [[ "$output" == *"записи нет"* ]]
}

@test "verify: после прогона не остаётся сирот (по /proc)" {
  stub_servers
  verify_clients "good:$STUBS/good.mjs" "silent:$STUBS/silent.mjs"

  run bash "$STATION/bin/mcp-station.sh" verify --timeout 2
  [ "$status" -eq 1 ]
  # каждая заглушка записала свой pid, а good — ещё и pid своего ребёнка
  [ "$(wc -l <"$STUB_PIDS")" -ge 8 ]

  local pid left alive
  for _ in $(seq 1 30); do
    alive=0
    while read -r pid; do
      [ -e "/proc/$pid" ] && alive=1
    done <"$STUB_PIDS"
    [ "$alive" -eq 0 ] && break
    sleep 0.1
  done
  left=""
  while read -r pid; do
    [ -e "/proc/$pid" ] && left="$left $pid"
  done <"$STUB_PIDS"
  if [ -n "$left" ]; then
    printf 'остались жить после verify:%s\n' "$left"
    kill -9 $left 2>/dev/null || true
    false
  fi
}

@test "verify: запись берётся из конфига клиента, а таймаут — из verifyTimeout каталога" {
  stub_servers
  # каталог-двойник: у записи slow своё поле verifyTimeout (1 с) и ДРУГАЯ команда, чем в конфиге
  CATALOG_TWIN="$BATS_TEST_TMPDIR/catalog-verify"
  rm -rf "$CATALOG_TWIN"
  mkdir -p "$CATALOG_TWIN"
  jq -n --arg script "exec node $STUBS/good.mjs" '{
    name: "slow", kind: "stdio", tier: "core", description: "заглушка",
    argv: ["bash", "-lc", $script], verifyTimeout: 1
  }' >"$CATALOG_TWIN/slow.json"
  verify_clients "slow:$STUBS/silent.mjs"

  local out rc=0 started elapsed
  started="$(date +%s)"
  out="$(env MCP_STATION_CATALOG="$CATALOG_TWIN" bash "$STATION/bin/mcp-station.sh" verify slow --client omp --timeout 30 --json 2>/dev/null)" || rc=$?
  elapsed=$(( $(date +%s) - started ))
  # поднимаем ровно запись из конфига (она молчит), а ждём по каталогу: 30 с не выжидаем
  [ "$rc" -eq 1 ]
  [ "$(jq -r '.clients[0].servers[0].state' <<<"$out")" = "timeout" ]
  [ "$elapsed" -lt 10 ]
}

@test "verify: http-запись проверяется по протоколу, значения заголовков не печатаются" {
  local port=$((40000 + RANDOM % 10000))
  local dir="$MCP_STATION_HOME"
  mkdir -p "$dir/.omp/agent" "$dir/.pi/agent" "$dir/.config/opencode"
  cat >"$BATS_TEST_TMPDIR/http-stub.mjs" <<'JS'
import { createServer } from "node:http";
createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => { body += chunk; });
  request.on("end", () => {
    const message = JSON.parse(body || "{}");
    const key = request.headers["x-api-key"];
    const reply = (result) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    };
    if (message.method === "initialize") {
      if (key !== "test-http-key") { response.writeHead(401); response.end(); return; }
      reply({ protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "http-stub", version: "2.0" } });
    } else if (message.method === "tools/list") {
      reply({ tools: [{ name: "x" }] });
    } else {
      response.writeHead(202);
      response.end();
    }
  });
}).listen(Number(process.env.STUB_PORT), "127.0.0.1");
JS
  STUB_PORT="$port" node "$BATS_TEST_TMPDIR/http-stub.mjs" &
  local stub_pid=$!
  sleep 1

  local url="http://127.0.0.1:$port/mcp" dead="http://127.0.0.1:9/mcp"
  # omp и pi подставляют значение заголовка `!`-командой, opencode держит литерал
  jq -n --arg u "$url" --arg d "$dead" '{mcpServers: {
    exa: {type: "http", url: $u, headers: {"x-api-key": "!printf test-http-key"}},
    dead: {type: "http", url: $d, headers: {"x-api-key": "!printf test-http-key"}},
    wrong: {type: "http", url: $u, headers: {"x-api-key": "!printf nope-secret-value"}}}}' >"$dir/.omp/agent/mcp.json"
  jq -n --arg u "$url" --arg d "$dead" '{mcpServers: {
    exa: {url: $u, headers: {"x-api-key": "!printf test-http-key"}},
    dead: {url: $d, headers: {"x-api-key": "!printf test-http-key"}},
    wrong: {url: $u, headers: {"x-api-key": "!printf nope-secret-value"}}}}' >"$dir/.pi/agent/mcp.json"
  jq -n --arg u "$url" --arg d "$dead" '{mcp: {
    exa: {type: "remote", url: $u, headers: {"x-api-key": "test-http-key"}},
    dead: {type: "remote", url: $d, headers: {"x-api-key": "test-http-key"}},
    noenv: {type: "remote", url: $u, headers: {"x-api-key": "{env:MCP_STATION_MISSING_VAR}"}},
    wrong: {type: "remote", url: $u, headers: {"x-api-key": "nope-secret-value"}}}}' >"$dir/.config/opencode/opencode.json"

  run bash "$STATION/bin/mcp-station.sh" verify exa dead wrong --timeout 5
  kill "$stub_pid" 2>/dev/null || true
  [ "$status" -eq 1 ]
  [[ "$output" == *"exa: connected"* ]]
  [[ "$output" == *"http-stub 2.0"* ]]
  [[ "$output" == *"тулов 1"* ]]
  # закрытый порт — сетевая ошибка, отбитый ключ — 401: обе видны как http-error
  [[ "$output" == *"dead: http-error"* ]]
  [[ "$output" == *"wrong: http-error"* ]]
  [[ "$output" == *"HTTP 401"* ]]
  # значения заголовков в вывод не попадают
  [[ "$output" != *"test-http-key"* ]]
  [[ "$output" != *"nope-secret-value"* ]]

  # ссылка {env:VAR} без самой переменной: запись есть, а ключа для неё нет — это http-error
  run bash "$STATION/bin/mcp-station.sh" verify noenv --client opencode --timeout 3
  [ "$status" -eq 1 ]
  [[ "$output" == *"noenv: http-error"* ]]
  [[ "$output" == *"нет значения для заголовка x-api-key"* ]]
}

# ---------------------------------------------------------------- блокировка браузера

# Снимок процессов для теста: свой «/proc» (MCP_STATION_PROC_ROOT), поэтому «запись новее запуска
# клиента» проверяется без запуска настоящих клиентов. Спека — «pid:ppid:секунд-назад:командная строка».
proc_fixture() {
  local root="$1"
  shift
  mkdir -p "$root"
  printf 'cpu  1 2 3\nbtime %s\n' "$(( $(date +%s) - 100000 ))" >"$root/stat"
  printf '100000.00 1.00\n' >"$root/uptime"
  local spec pid ppid ago cmd ticks
  for spec in "$@"; do
    pid="${spec%%:*}"; spec="${spec#*:}"
    ppid="${spec%%:*}"; spec="${spec#*:}"
    ago="${spec%%:*}"; cmd="${spec#*:}"
    ticks=$(( (100000 - ago) * 100 ))
    mkdir -p "$root/$pid"
    printf '%s' "$cmd" | tr ' ' '\000' >"$root/$pid/cmdline"
    # поля stat как их читает /proc: 4-е — родитель, 22-е — время старта в тиках
    printf '%s (%s) S %s 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 %s 0 0 0\n' \
      "$pid" "${cmd%% *}" "$ppid" "$ticks" >"$root/$pid/stat"
  done
}

# Блокировка браузера живёт в рантайме центра; в тестах — в подменённом доме (MCP_STATION_HOME),
# поэтому путь считается в момент вызова, а не при чтении файла тестов.
browser_lock() { printf '%s\n' "$MCP_STATION_HOME/.local/state/command-center/browser.lock"; }

write_lock() { # $1 — pid, $2 — время старта (ISO), $3 — ttl
  mkdir -p "$(dirname "$(browser_lock)")"
  printf 'pid=%s\nowner=чужой прогон\nrun=браузерные: camoufox\nstarted=%s\nttl=%s\n' \
    "$1" "$2" "${3:-1800}" >"$(browser_lock)"
}

@test "verify берёт блокировку браузера перед браузерными серверами и снимает её после" {
  stub_servers
  # запись camoufox помечена в каталоге как браузерная: её проверка берёт блокировку
  verify_clients "camoufox:$STUBS/good.mjs"

  run bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" == *"взял блокировку браузера"* ]]
  [[ "$output" == *"camoufox: connected"* ]]
  # после прогона блокировки нет: её снимает тот, кто взял
  [ ! -e "$(browser_lock)" ]

  # небраузерные записи блокировку не трогают: обычная проверка не должна ждать чужой прогон
  write_lock 999999 "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  verify_clients "wiki:$STUBS/good.mjs"
  run bash "$STATION/bin/mcp-station.sh" verify wiki --client omp --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" != *"блокировку"* ]]
  [ -e "$(browser_lock)" ]
}

@test "verify: браузер занят — не запускает проверку, а говорит, кем занят и как снять" {
  stub_servers
  verify_clients "camoufox:$STUBS/good.mjs"
  write_lock "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  run bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5
  [ "$status" -eq 1 ]
  [[ "$output" == *"браузер занят чужой прогон (браузерные: camoufox): pid $$ с "* ]]
  [[ "$output" == *"снять принудительно: rm $(browser_lock)"* ]]
  # чужую блокировку не тронули и ничего не поднимали
  [ -e "$(browser_lock)" ]
  [[ "$output" != *"проверяю"* ]]

  # в --json отказ тоже машинный: ok:false, причина в error, серверов не проверяли
  local out rc=0
  out="$(bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5 --json 2>/dev/null)" || rc=$?
  [ "$rc" -eq 1 ]
  [ "$(printf '%s' "$out" | jq -r "[(.ok|tostring), (.error | startswith(\"браузер занят\")), (.clients|length|tostring), (.summary.total|tostring)] | join(\"|\")")" = "false|true|0|0" ]
}

@test "verify: протухшая блокировка снимается сама, и это видно в выводе" {
  stub_servers
  verify_clients "camoufox:$STUBS/good.mjs"

  # pid не жив — прогон умер, не сняв за собой блокировку
  write_lock 999999 "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  run bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" == *"блокировка протухла (pid 999999 не жив) — снимаю и беру свою"* ]]
  [[ "$output" == *"camoufox: connected"* ]]
  [ ! -e "$(browser_lock)" ]

  # pid жив, но блокировка старше TTL: тоже протухла (TTL настраиваемый, тут 60 секунд)
  write_lock "$$" "2026-01-01T00:00:00Z" 60
  run env CENTER_BROWSER_LOCK_TTL=60 bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" == *"блокировка протухла (старше TTL (1 мин)) — снимаю и беру свою"* ]]
  [ ! -e "$(browser_lock)" ]
}

@test "verify --no-lock: явный обход с предупреждением, блокировку не берёт" {
  stub_servers
  verify_clients "camoufox:$STUBS/good.mjs"
  write_lock "$$" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  run bash "$STATION/bin/mcp-station.sh" verify camoufox --client omp --timeout 5 --no-lock
  [ "$status" -eq 0 ]
  [[ "$output" == *"--no-lock: проверяю браузерные серверы (camoufox) без блокировки"* ]]
  [[ "$output" == *"столкнутся"* ]]
  [[ "$output" == *"camoufox: connected"* ]]
  # чужую блокировку обход не снимает: её владелец всё ещё работает
  [ -e "$(browser_lock)" ]
}

# ---------------------------------------------------------------- «зарегистрирован ≠ видно в сессии»

@test "verify: конфиг новее запуска клиента — session_stale, а без процесса клиента поля нет" {
  stub_servers
  verify_clients "wiki:$STUBS/good.mjs"
  # opencode стартовал час назад, omp — только что; pi не запущен
  proc_fixture "$BATS_TEST_TMPDIR/proc" \
    "101:1:7200:/usr/bin/opencode2" \
    "102:1:10:bun $MCP_STATION_HOME/.bun/bin/omp"
  touch -d '1 hour ago' "$MCP_STATION_HOME/.omp/agent/mcp.json" "$MCP_STATION_HOME/.pi/agent/mcp.json"

  run env MCP_STATION_PROC_ROOT="$BATS_TEST_TMPDIR/proc" \
      bash "$STATION/bin/mcp-station.sh" verify wiki --timeout 5
  [ "$status" -eq 0 ]
  [[ "$output" == *"opencode: запись новее запуска клиента"* ]]
  [[ "$output" == *"тулы появятся после перезапуска (opencode2 service restart / новый сеанс omp, pi)"* ]]
  [[ "$output" != *"omp/pi: запись новее запуска клиента"* ]]

  # --json: прогресс станция пишет в stderr, поэтому берём stdout напрямую (через run он бы слился)
  local out rc=0
  out="$(env MCP_STATION_PROC_ROOT="$BATS_TEST_TMPDIR/proc" \
    bash "$STATION/bin/mcp-station.sh" verify wiki --timeout 5 --json 2>/dev/null)" || rc=$?
  [ "$rc" -eq 0 ]
  # у pi процесса нет — поля нет вовсе: «не знаю» честнее выдумки
  [ "$(printf '%s' "$out" | jq -r "[(.clients[] | select(.client==\"opencode\") | .session_stale|tostring), (.clients[] | select(.client==\"omp\") | .session_stale|tostring), (.clients[] | select(.client==\"pi\") | has(\"session_stale\")|tostring)] | join(\"|\")")" = "true|false|false" ]

  # снимка процессов нет вовсе (/proc недоступен): про сессии молчим, проверка от этого не падает
  out="$(env MCP_STATION_PROC_ROOT="$BATS_TEST_TMPDIR/нет-такого" \
    bash "$STATION/bin/mcp-station.sh" verify wiki --timeout 5 --json 2>/dev/null)" || rc=$?
  [ "$rc" -eq 0 ]
  [ "$(printf '%s' "$out" | jq -r "[.clients[] | has(\"session_stale\")] | any | tostring")" = "false" ]
}
