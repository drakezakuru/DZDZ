# command-center

Центр координации проектов на диске: знает все, проверяет связи, зовёт их команды и печатает план
установки с нуля. Карта — в `registry.json` (пути относительные, абсолютных нет).

## Команды

    bin/center.sh status      # состояние каждого проекта: файлы, тесты, git, живые ссылки
    bin/center.sh doctor      # связи: симлинки в дом, MCP-регистрации в omp/pi/opencode
    bin/center.sh links       # карта связей и цепочка активации
    bin/center.sh run <проект> [...арг]
    bin/center.sh activate [имена|all] [--dry-run]
    bin/center.sh prereqs     # предпосылки: что есть в системе и чем доставить недостающее
    bin/center.sh bootstrap   # план установки с нуля: 16 шагов + что остаётся руками
    bin/center.sh check       # сквозная проверка диска (наборы, что зовёт skills-hub-check.sh)

Windows — `pwsh -File bin/center.ps1 ...` или двойной щелчок `bin/center.cmd`.

## Проверка

    bats tests/center.bats    # 53 тестов; читает реальное дерево, но ничего не меняет

## Полнота установки

Автоматизировано: агенты (`cli-station`), симлинки хаба (`skills-hub/contrib/install-links.sh`),
коллекция скиллов (`skills-station`), MCP-регистрации (`mcp-station`), персона и смена на ходу
(`prompt-station`), `/prompt` (`sysprompt`), скилл переезда (`fedora-windows-look/install.sh`),
часовая автопроверка (`skills-hub/contrib/install-units.sh`), сквозная проверка (`center check`).

Остаётся руками и по замыслу не автоматизируется: **ключи и логины провайдеров** (на диск не пишем;
ключи сервисов вводит `mcp-station/bin/keys.sh`), первый перезапуск клиентов, шаги самого скилла
`fedora-windows-look` (он применяется по `SKILL.md`). Предпосылки (node и прочее) не ставятся
автоматически — `center prereqs` только показывает, чего не хватает и какой командой доставить.

## Грабли

- новый проект не виден центру, пока не добавлен в `registry.json`;
- `activate` дёргает чужие установщики: где нет `--dry-run` (у `sysprompt/install.sh`), режим плана
  только показывает команду, не запуская её;
- `check` — это прогон наборов, которые зовёт `skills-hub-check.sh` (11 файлов), ~1.5 минуты.
