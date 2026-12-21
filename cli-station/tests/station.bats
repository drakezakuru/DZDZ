#!/usr/bin/env bats
# Тесты станции установки CLI: каталог → выбор метода → запуск → проверка.
# Сеть и пакетные менеджеры подменены заглушками, PATH сужается — реальные установки не идут.
# Запуск: bats tests/station.bats

setup() {
  STATION="$(cd "$BATS_TEST_DIRNAME/.." && pwd)"
  export STATION
  export STUB_LOG="$BATS_TEST_TMPDIR/stub.log"
  : >"$STUB_LOG"

  # отдельный PATH для станции: заглушки вместо пакетных менеджеров.
  # Сам bats работает с обычным PATH — узкий отдаём только движку через env.
  export BIN="$BATS_TEST_TMPDIR/bin"
  mkdir -p "$BIN"
  local tool
  for tool in bash sh node jq grep sed ln rm cat mkdir cut tr readlink dirname basename; do
    [[ -n "$(command -v "$tool" 2>/dev/null)" ]] && ln -sf "$(command -v "$tool")" "$BIN/$tool"
  done
  for tool in npm bun curl; do
    cat >"$BIN/$tool" <<EOS
#!/usr/bin/env bash
printf '%s %s\n' "$tool" "\$*" >>"\$STUB_LOG"
exit 0
EOS
    chmod +x "$BIN/$tool"
  done
  cd "$BATS_TEST_TMPDIR"
}

@test "list показывает три CLI и их методы" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" list
  [ "$status" -eq 0 ]
  [[ "$output" == *"omp"* ]]
  [[ "$output" == *"pi"* ]]
  [[ "$output" == *"opencode"* ]]
  [[ "$output" == *"методы"* ]]
}

@test "каталог покрывает linux, macOS и Windows" {
  run node -e '
const { readdirSync, readFileSync } = require("node:fs");
const dir = process.argv[1];
const rows = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`${dir}/${f}`, "utf8")));
for (const row of rows) {
  for (const platform of ["linux", "darwin", "win32"]) {
    if (!row.methods[platform] || row.methods[platform].length === 0) throw new Error(`${row.name}: нет методов для ${platform}`);
  }
  if (!row.verify?.command) throw new Error(`${row.name}: нет verify.command`);
}
console.log(`проверено CLI: ${rows.length}`);
' "$STATION/catalog"
  [ "$status" -eq 0 ]
  [[ "$output" == *"проверено CLI: 3"* ]]
}

@test "status: ставит ok и версию, отсутствующий — говорит нет" {
  cat >"$BIN/omp" <<'EOS'
#!/usr/bin/env bash
echo "omp/9.9.9"
EOS
  chmod +x "$BIN/omp"

  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" status
  [ "$status" -eq 1 ]          # pi и opencode в PATH нет
  [[ "$output" == *"omp/9.9.9"* ]]
  [[ "$output" == *"pi"*"нет"* ]]
}

@test "авто-выбор уважает requires: без curl берётся bun" {
  rm -f "$BIN/curl"
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install omp --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"метод bun"* ]]
  [[ "$output" != *"метод script"* ]]
}

@test "install --method npm запускает нужную команду пакетного менеджера" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install pi --method npm
  [ "$status" -eq 1 ]          # заглушка ничего не поставила, значит проверка честно падает
  grep -q "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" "$STUB_LOG"
  [[ "$output" == *"ведёт"* || "$output" == *"PATH не найден"* ]]
}

@test "npm с недоступным глобальным префиксом ставится в домашний ~/.local (без root)" {
  cat >"$BIN/npm" <<'EOS'
#!/usr/bin/env bash
printf 'npm %s\n' "$*" >>"$STUB_LOG"
printf 'prefix=%s\n' "$npm_config_prefix" >>"$STUB_LOG"
if [ "$1 $2" = "prefix -g" ]; then printf '%s\n' "$UNWRITABLE"; exit 0; fi
exit 0
EOS
  chmod +x "$BIN/npm"

  run env PATH="$BIN" UNWRITABLE="$BATS_TEST_TMPDIR/no-such-prefix" bash "$STATION/bin/cli-station.sh" install pi --method npm
  [ "$status" -eq 1 ]          # заглушка ничего не поставила — проверка после установки честно падает
  [[ "$output" == *"недоступен на запись"* ]]
  grep -q "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" "$STUB_LOG"
  grep -q "prefix=$HOME/.local" "$STUB_LOG"
}

@test "канал opencode: dev по умолчанию, latest по флагу, неизвестный — ошибка" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install opencode --dry-run
  [[ "$output" == *"метод npm-dev"* ]]

  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install opencode --dry-run --channel latest
  [[ "$output" == *"метод npm-latest"* ]]

  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install opencode --dry-run --channel bogus
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет канала bogus"* ]]
  [[ "$output" == *"dev, latest"* ]]
}

@test "dry-run ничего не запускает" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" --dry-run
  [ "$status" -eq 0 ]
  [[ "$output" == *"dry-run"* ]]
  [ ! -s "$STUB_LOG" ]
}

@test "неизвестный метод — понятная ошибка" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" install pi --method не-тот
  [ "$status" -eq 1 ]
  [[ "$output" == *"нет метода"* ]]
}

@test "doctor показывает инструменты и доступные методы" {
  run env PATH="$BIN" bash "$STATION/bin/cli-station.sh" doctor
  [ "$status" -eq 0 ]
  [[ "$output" == *"платформа"* ]]
  [[ "$output" == *"pi: доступно"* ]]
}

@test "в проекте нет абсолютных путей" {
  local checker="$STATION/../skills-hub/contrib/check-paths.sh"
  [[ -f "$checker" ]] || skip "сканер хаба не найден"
  run bash "$checker" "$STATION"
  [ "$status" -eq 0 ]
  [[ "$output" == *"чисто"* ]]
}

@test "windows: PowerShell-обёртка работает и -WhatIf ничего не запускает" {
  command -v pwsh >/dev/null 2>&1 || skip "pwsh не установлен"

  run env PATH="$BIN:$PATH" pwsh -NoProfile -File "$STATION/bin/cli-station.ps1" status --json
  [ "$status" -eq 0 ]
  [[ "$output" == *'"name": "omp"'* ]]

  : >"$STUB_LOG"
  run env PATH="$BIN:$PATH" pwsh -NoProfile -File "$STATION/bin/cli-station.ps1" -WhatIf
  [ "$status" -eq 0 ]
  [[ "$output" == *"dry-run"* ]]
  # ни одна установочная команда не должна была выполниться (в лог пишут только заглушки)
  ! grep -q "install -g" "$STUB_LOG"
}
