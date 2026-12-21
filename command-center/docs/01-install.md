# Установка с нуля

Порядок, который проверен на этой машине:

    center prereqs      # что есть в системе; node обязателен — на нём движки станций
    center bootstrap    # полный план: 16 шагов с точными командами
    center fresh        # если ставим начисто: снос прежнего и сразу установка одной командой

`prereqs` на linux/macOS не требует `pwsh`: обёртки на PowerShell нужны только Windows, где хватает
встроенного PowerShell 5.1 (`pwsh` показывается справочной строкой «—»). `npm`, если его глобальный
префикс недоступен без root (Fedora: `/usr/local`), станция сама уводит в `~/.local` — см.
`cli-station doctor`.

шаги: предпосылки → `cli-station install` (агенты) → `skills-hub/contrib/install-links.sh` (симлинки хаба)
→ `skills-station install all` (коллекция скиллов) → `spec-station install` (спек-режим: скилл `spec-mode`
и команды `/spec*`) → `pi-plugins-station install all` (сторонние плагины pi) → `mcp-station install` (регистрации) → ключи
(`mcp-station/bin/keys.sh import`, затем повторный `mcp-station install`, чтобы opencode получил значения
из файла) → `prompt-station flash duck` и `install-ext` → `sysprompt install.sh all`
→ `fedora-windows-look/install.sh` → `omp-zen-free/install.sh` (расширение для omp/pi: бесплатный тариф
OpenCode Go/Zen вне клиента OpenCode) → `skills-hub/contrib/install-units.sh` (часовая автопроверка)
→ `center verify` (живая проверка MCP: стоят ли харнессы и отвечают ли серверы во всех трёх средах —
спавнит настоящие серверы, часть поднимает браузер, поэтому шаг отдельный и с таймаутом)
→ `center check` (сквозная проверка).

Отдельно от цепочки: `camoufox-research` (MCP-сервер веб-ресёрча) ставится своим установщиком из клона —
`center run camoufox-research` или `center activate camoufox-research`. В шаги `fresh` он не входит:
установка тянет браузер (~663 МБ), а регистрацию сервера `mcp-station install` сделает и до неё
(сервер скажет в stderr, что окружения нет, пока проект не поставлен).

Что ставится автоматически: бинарники клиентов, все ссылки в домашнем каталоге, скиллы, MCP-регистрации,
прошивка персоны, расширения, память (`memory-station install` — basic-memory + MCP) и вики
(`wiki-station install` — поисковая база + проект в basic-memory). Что остаётся руками: логины провайдеров, ключи сервисов
и повторный `mcp-station install` после импорта, первый перезапуск
клиентов (`opencode2 service restart`, новый сеанс omp/pi), шаги самого скилла `fedora-windows-look`,
и **предпосылки** — `center prereqs` их только диагностирует.

Проверка после установки: `center doctor` (связи), `center check` (все наборы тестов), затем в клиенте —
`/persona` и `/prompt` (если ставили).

**Готовый архив для чужой машины** собирается из диска скриптом `../dist/build.sh` (если он есть в
релизном дереве; параметры шифрования задаются локально и в репозиторий не попадают). Внутри архива
та же система и точка входа `./install.sh` (Windows — `install.ps1`), которая делает `center prereqs` и
`center fresh --yes`.
