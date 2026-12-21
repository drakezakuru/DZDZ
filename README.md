# DZDZ — установка

Версия 5.2.1 от 2026-11-23 · набор станций для агента: клиенты (omp / pi / opencode2),
MCP-серверы, память, скиллы, персоны, проверки — всё одной командой, с чистой установкой
и без секретов внутри репозитория.

## Требования

- **node 20+** (без него не работают движки станций), `npm` или `bun` для установки клиентов;
  если глобальный префикс npm недоступен без root (Fedora: `/usr/local`), станция сама поставит в `~/.local`;
- `git`, `gh`, `jq`, `bats`, `curl` — по желанию: нужны для отдельных источников и тестов;
- Linux / macOS / Windows (на Windows есть PowerShell-обёртки, Git Bash не обязателен).

## Установка

Склонируй репозиторий или распакуй архив и перейди в папку:

    cd DZDZ
    ./install.sh                          # linux / macOS

Windows — PowerShell:

    cd DZDZ
    pwsh -File install.ps1

скрипт проверит предпосылки, затем выполнит `center fresh --yes`: снос прежнего (на новой машине сносить
нечего) и установка по шагам — агенты, симлинки хаба, скиллы, MCP, персона, `/prompt`, автопроверка.

## После установки

Руками остаётся то, что нельзя положить в репозиторий:

1. **логины провайдеров** — `omp`, `pi` и `opencode2` спрашивают при первом запуске;
2. **ключи сервисов и серверы с ключами** — установщик регистрирует MCP-серверы **без ключей** (`tier=core`, 8 штук: basic-memory, camoufox, chrome-devtools, inspo, playwright, skills-hub, stealth-browser, wiki). Серверы с ключами ставятся отдельно:

       mcp-station/bin/keys.sh import                        # строки VAR=значение со stdin
       mcp-station/bin/mcp-station.sh install --profile keyed

   что попадает в ключевые: exa, firecrawl, jev, lazyweb, serper, tavily. bare `mcp-station install`
   их не поставит намеренно (без ключа бесполезны), а повторный прогон после импорта досыплет значения;
3. **перезапуск клиентов** — `opencode2 service restart`, новый сеанс omp/pi.

## Авторство и лицензия

**DZDZ** · автор — **drakezakuru**. Проект распространяется по лицензии MIT + условие
добросовестного использования — см. [LICENSE](LICENSE); дисклеймер — [DISCLAIMER.md](DISCLAIMER.md).

## Что дальше

    command-center/bin/center.sh status     состояние всех проектов
    command-center/bin/center.sh doctor     связи и регистрации
    command-center/bin/center.sh docs       документация системы (docs/ внутри центра)
    command-center/bin/center.sh check      сквозная проверка: все наборы тестов

Обновление — `git pull` и снова `./install.sh` (или `center fresh --yes`).

---

🔥 Telegram: [@antivibedrake](https://t.me/antivibedrake) · [@zakurulife](https://t.me/zakurulife)
