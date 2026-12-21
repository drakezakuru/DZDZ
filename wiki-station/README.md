# wiki-station

Центр вики: одна или несколько библиотек знаний в схеме **Karpathy LLM Wiki + OKF-frontmatter**
(как `Wiki VibeCoding`), с поиском, каталогом, журналом и доступом для агента — и через CLI, и через MCP.

    bin/wiki-station.sh list                     что за вики, сколько постов, собрана ли база
    bin/wiki-station.sh open <вика> [страница]   показать пост, index или log
    bin/wiki-station.sh search "запрос"          поиск: база FTS5, фолбэк — grep
    bin/wiki-station.sh build [вика]             пересобрать базу поиска (db/wiki.db)
    bin/wiki-station.sh index [вика]             пересобрать каталог index.md из frontmatter
    bin/wiki-station.sh log [вика] [N]           хвост журнала
    bin/wiki-station.sh lint [вика]              обязательные поля, теги, расхождения с индексом
    bin/wiki-station.sh new "Wiki Название"      новая вика (index.md, log.md, _templates/post.md)
    bin/wiki-station.sh add <папка>              подключить существующую вику
    bin/wiki-station.sh install                  скилл + база + MCP-проект в basic-memory
    bin/wiki-station.sh status | check | doctor

На Windows — `bin/wiki-station.cmd` или `pwsh -File bin/wiki-station.ps1`; движок один (`bin/wiki.mjs`).

## Реестр вики

Библиотека лежит внутри станции (`wiki/<название>`), реестр `wikis.json` — какие папки считаются вики и под каким именем видно их в MCP:

```json
{ "wikis": [ { "name": "Wiki VibeCoding", "path": "Wiki VibeCoding", "project": "wiki-vibecoding", "created": "2026-09-20" } ] }
```

Вики расширяется двумя способами: `new` заводит новую папку **внутри станции** (`wiki-station/wiki/<имя>`,
переопределяется `--path=`), `add` подключает уже существующую. Ограничений на число вики нет — `list` и `search` работают по всем сразу.

## Что такое вика (конвенции, которые станция проверяет)

- посты — `<тема>/<slug>.md`, обязательный frontmatter: `type`, `title`, `description`, `date`, `tags`;
- теги — нижний регистр, без пробелов, первый тег — категория (`ai`, `coding`, `tools`, …);
- `index.md` — таблица `| Пост | Тема | Теги | Дата | Папка |` (Тема = description);
- `log.md` — append-only строки `- YYYY-MM-DD HH:MM — действие — файл — что сделано`;
- `_templates/post.md` — шаблон поста;
- `db-tools/build.py` + `db-tools/search.py` — поисковая база (SQLite + FTS5), контракт из README вики.

## Два доступа: человеку и агенту

| кому | чем | что даёт |
|---|---|---|
| человеку | `wiki-station open/search/log` | читать и искать из терминала, без клиентов и MCP |
| человеку | `python3 db-tools/search.py -r <вики> "запрос"` | поиск по базе с тегами и сниппетами |
| агенту | **MCP-инструменты вики** (эта станция) | `wiki_find` — поиск + тела постов одним вызовом; `wiki_stats`, `wiki_search`, `wiki_read`, `wiki_index`, `wiki_add_post`, `wiki_build`, `wiki_log`, `wiki_lint`, `wiki_list` |
| агенту | MCP `basic-memory` (`search_notes`, `read_note`, `write_note`, `build_context`) | вика подключена как проект `wiki-...`, семантический поиск и запись из любого клиента |
| агенту | скилл `wiki` | правила: где искать, как добавить пост, как не наплодить дублей |

`install` собирает базу и заводит MCP-проект для каждой вики — после этого `search_notes(..., project="wiki-...")`
работает в omp, pi и opencode.

## MCP-сервер: один вопрос — один вызов

`mcp/server.mjs` — stdio-сервер без зависимостей (`initialize` → `tools/list` → `tools/call`).
Он рассчитан на то, что типовой вопрос «что у меня есть про X» закрывается **одним** вызовом,
а не цепочкой «поиск → чтение → ещё поиск»:

- **`wiki_find`** — главный инструмент: поиск и топ-N постов **с телом** (по умолчанию 1200 символов),
  описанием, тегами и сниппетом. Пачку формулировок можно отдать сразу (`queries: [...]`) — всё ещё один вызов.
- **`wiki_stats`** — вся картина библиотеки: список вики (дефолтная помечена), посты по темам, топ тегов,
  покрытие `index.md`, возраст базы. Дефолт — первая вика в реестре, поэтому в ответе всегда видно, где искали.
- **`wiki_search`** — машинный ответ ровно в контракте `search.py --json` (`mode`, `wiki`, `root`, `queries`,
  `count`, `index`, `results`, `suggestions`, `notes`).
- **`wiki_index`** — пересобрать `index.md` из frontmatter (то же, что `wiki-station index`, но из агента).
- **`wiki_read`** — полный текст поста; при промахе показывает ближайшие похожие названия.
- **`wiki_add_post`** — пост по конвенциям, с проверкой тегов и `type`, предупреждением о **дубле по заголовку**
  и пересборкой базы. **`wiki_build`**, **`wiki_log`**, **`wiki_lint`**, **`wiki_list`** — обслуживание.

Договорённости, которые сервер соблюдает:

- **пустой результат — это ответ, не ошибка**: `count: 0` плюс `suggestions` и `notes` (что близко и где искали);
- **ошибка** — `isError: true`, одна человеческая строка и что делать дальше, без сырого stdout движка;
- **каждый ответ несёт контекст**: `wiki` (имя), `root`, `mode` (`db` или `files`), `posts`, `index_age`, `stale`;
- **свежесть**: если база старше самого нового поста, сервер пересобирает её сам один раз; не вышло —
  честно отвечает `stale: true` и ищет по файлам;
- разбор frontmatter в сервере понимает блоки `>`/`|`/`>-`, многострочные кавычечные описания, инлайн-и списки
  строк и не портит верхние поля вложенными блоками (`generated:`).

Проверить руками (JSON-RPC построчно в stdin):

    printf '%s\n' \
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
      '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"wiki_find","arguments":{"query":"vpn клиент"}}}' \
      | node mcp/server.mjs

## Проверено на этой машине

- `Wiki VibeCoding`: **298 постов** в темах ai/coding/tools, индекс 271 запись, база собрана ✓;
- поиск по базе находит по описанию и тегам, не только по телу поста ✓;
- `wiki_stats` из MCP показывает 271 из 298 и честно говорит «нет 27 — пересобери wiki_index»;
- `wiki_find` с запросом `сеть tunnel vpn клиент` за ОДИН вызов возвращает `tools/clash-plus.md` в топе вместе с телом поста;
- пустой запрос — `count: 0` и подсказки, без `isError` ✓;
- `lint` показал 27 постов, которых нет в `index.md` — это реальный долг вики, лечится `wiki_index` (или `wiki-station index`).

## Грабли

- `db/` (база) — генерируемая: в архив не кладётся, собирается `build` или `install`;
- `index` пересобирает каталог **целиком** из frontmatter: ручные правки строк в `index.md` пропадут,
  порядок станет по дате (свежие сверху). Если это не нужно — правь индекс руками;
  `wiki_index` в MCP делает то же, но сохраняет ведущий frontmatter `index.md` и не портит многострочные описания;
- теги сравниваются строго: `AI` и `ai` — разные, `machine learning` и `machine-learning` тоже.

---

🔥 Telegram: [@antivibedrake](https://t.me/antivibedrake) · [@zakurulife](https://t.me/zakurulife)
