#!/usr/bin/env node
// wiki-station: центр вики по схеме Karpathy LLM Wiki + OKF-frontmatter (как в Wiki VibeCoding).
// Корень станции вычисляется от самого файла: абсолютных путей здесь нет.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, symlinkSync, rmSync, lstatSync, cpSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DZDZ = process.env.WIKI_STATION_ROOT ? resolve(process.env.WIKI_STATION_ROOT) : resolve(ROOT, "..");
const HOME = process.env.WIKI_STATION_HOME || homedir();
const WIKIS_FILE = process.env.WIKI_STATION_REGISTRY || join(ROOT, "wikis.json");
const SKILL_SRC = join(ROOT, "skills", "wiki");
const SKILL_LINK = join(HOME, ".agents", "skills", "wiki");
const OPENCODE_LINK = join(HOME, ".config", "opencode", "skills", "wiki");

const SKIP_FILES = new Set(["README.md", "index.md", "log.md"]);
const SKIP_DIRS = new Set(["_templates", "db", "db-tools", ".git", "node_modules"]);
const REQUIRED_FIELDS = ["type", "title", "description", "date", "tags"];

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));
const command = positional[0] ?? "list";
const flagValue = (name) => (args.find((a) => a.startsWith(`--${name}=`)) ?? "").split("=")[1];
const DRY = flags.has("--dry-run");

const out = (line = "") => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

const today = () => new Date().toISOString().slice(0, 10);
const now = () => new Date().toISOString().slice(0, 16).replace("T", " ");

function readWikis() {
  if (!existsSync(WIKIS_FILE)) return [];
  try {
    return JSON.parse(readFileSync(WIKIS_FILE, "utf8")).wikis ?? [];
  } catch {
    return [];
  }
}

function writeWikis(wikis) {
  writeFileSync(WIKIS_FILE, `${JSON.stringify({ wikis }, null, 2)}\n`);
}

function findWiki(name) {
  const wikis = readWikis();
  if (!name) return wikis[0] ?? null;
  return wikis.find((w) => w.name === name) ?? wikis.find((w) => w.name.toLowerCase() === name.toLowerCase()) ?? null;
}

const wikiDir = (wiki) => resolve(DZDZ, wiki.path);

function articleFiles(dir) {
  const found = [];
  const walk = (current, depth) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(path, depth + 1);
      } else if (entry.name.endsWith(".md") && depth >= 1 && !SKIP_FILES.has(entry.name)) {
        found.push(path);
      }
    }
  };
  if (existsSync(dir)) walk(dir, 0);
  return found.sort();
}

function parseFrontmatter(text) {
  if (!text.startsWith("---")) return {};
  const end = text.indexOf("\n---", 3);
  if (end === -1) return {};
  const data = {};
  let pendingKey = null;
  for (const line of text.slice(3, end).split("\n")) {
    if (!line.trim()) continue;
    // блок-список: "tags:" и следом строки "- значение"
    if (pendingKey && line.trimStart().startsWith("- ")) {
      data[pendingKey].push(line.trimStart().slice(2).trim().replace(/^["']|["']$/g, ""));
      continue;
    }
    if (line.startsWith(" ") || !line.includes(":")) continue;
    const [key, ...rest] = line.split(":");
    const value = rest.join(":").trim().replace(/^["']|["']$/g, "");
    if (value.startsWith("[") && value.endsWith("]")) {
      data[key.trim()] = value.slice(1, -1).split(",").map((v) => v.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
      pendingKey = null;
    } else if (value === "") {
      data[key.trim()] = [];
      pendingKey = key.trim();
    } else {
      data[key.trim()] = value;
      pendingKey = null;
    }
  }
  return data;
}

function articleMeta(dir, path) {
  const meta = parseFrontmatter(readFileSync(path, "utf8"));
  const rel = relative(dir, path).replace(/\\/g, "/");
  return {
    path,
    rel,
    topic: rel.split("/")[0],
    slug: basename(path, ".md"),
    title: String(meta.title ?? basename(path, ".md")),
    description: String(meta.description ?? ""),
    date: String(meta.date ?? ""),
    tags: Array.isArray(meta.tags) ? meta.tags : String(meta.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean),
    type: String(meta.type ?? ""),
    status: String(meta.status ?? ""),
    meta,
  };
}

function indexEntries(dir) {
  const path = join(dir, "index.md");
  if (!existsSync(path)) return [];
  const rows = [];
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\|\s*\[(.+?)\]\((.+?)\)\s*\|(.*)\|(.*)\|(.*)\|\s*$/);
    if (m) rows.push({ title: m[1].trim(), target: m[2].trim() });
  }
  return rows;
}

function logAdd(dir, action, what, note) {
  const path = join(dir, "log.md");
  const line = `- ${now()} — ${action} — ${what}${note ? ` — ${note}` : ""}\n`;
  if (!existsSync(path)) writeFileSync(path, "# Log — журнал изменений Wiki\n\nФормат: `YYYY-MM-DD HH:MM — действие — файл(ы) — что сделано`\n");
  writeFileSync(path, `${readFileSync(path, "utf8").replace(/\n*$/, "\n")}${line}`);
}

function bm(bmArgs, { quiet = false } = {}) {
  const res = spawnSync("basic-memory", bmArgs, { encoding: "utf8" });
  if (!res.error && res.status === 0) return { ok: true, stdout: res.stdout ?? "" };
  if (!quiet) err((res.stderr || res.error?.message || "").trim());
  return { ok: false, stdout: res.stdout ?? "" };
}

function bmProjects() {
  // basic-memory 1.x отдаёт список через `project list --json`; `tool list-projects` — старый путь.
  for (const argv of [["project", "list", "--json"], ["tool", "list-projects"]]) {
    const res = bm(argv, { quiet: true });
    if (!res.ok) continue;
    try {
      return JSON.parse(res.stdout).projects ?? [];
    } catch {
      continue;
    }
  }
  return [];
}

function slug(name) {
  const map = { а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" };
  const latin = name
    .toLowerCase()
    .split("")
    .map((ch) => map[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  // «Wiki VibeCoding» → wiki-vibecoding, а не wiki-wiki-vibecoding
  return latin.startsWith("wiki-") || latin === "wiki" ? latin : `wiki-${latin}`;
}

function linkSkill() {
  const results = [];
  // ~/.agents/wiki-station — стабильный домашний путь к станции: на него смотрит MCP-каталог
  for (const [target, source] of [[SKILL_LINK, SKILL_SRC], [OPENCODE_LINK, SKILL_LINK], [join(HOME, ".agents", "wiki-station"), ROOT]]) {
    if (target === OPENCODE_LINK && !existsSync(join(HOME, ".config", "opencode"))) {
      results.push(`${target}: пропуск (нет каталога opencode)`);
      continue;
    }
    const stat = lstatSync(target, { throwIfNoEntry: false });
    if (stat) {
      if (!stat.isSymbolicLink()) {
        results.push(`${target}: пропуск (не ссылка)`);
        continue;
      }
      const current = spawnSync("readlink", [target], { encoding: "utf8" }).stdout.trim();
      if (resolve(dirname(target), current) === resolve(source)) {
        results.push(`${target}: уже стоит`);
        continue;
      }
      rmSync(target);
    }
    mkdirSync(dirname(target), { recursive: true });
    symlinkSync(relative(dirname(target), resolve(source)), target);
    results.push(`${target}: поставлено`);
  }
  return results;
}

function ensureBmProject(wiki) {
  const dir = wikiDir(wiki);
  const existing = bmProjects().find((p) => p.name === wiki.project);
  if (existing) {
    return (existing.local_path ?? existing.path) === dir ? "уже есть" : `есть, но путь ${existing.local_path ?? existing.path}`;
  }
  if (!bm(["project", "add", wiki.project, dir], { quiet: true }).ok) return "не смог завести (есть ли basic-memory?)";
  // без reindex MCP видит проект, но поиск по нему пустой
  bm(["reindex", "--project", wiki.project, "--search"], { quiet: true });
  return "заведён + индекс собран";
}

function stepList() {
  const wikis = readWikis();
  if (wikis.length === 0) {
    out("вики нет: создай командой new \"Wiki Название\"");
    return;
  }
  const projects = bmProjects().map((p) => p.name);
  for (const wiki of wikis) {
    const dir = wikiDir(wiki);
    if (!existsSync(dir)) {
      out(`${wiki.name}: нет каталога ${wiki.path}`);
      continue;
    }
    const files = articleFiles(dir);
    const topics = [...new Set(files.map((f) => relative(dir, f).split("/")[0]))];
    out(`${wiki.name}`);
    out(`  путь: ${wiki.path}   создана: ${wiki.created ?? "?"}`);
    out(`  постов: ${files.length} в темах: ${topics.join(", ") || "—"}`);
    out(`  индекс: ${indexEntries(dir).length} записей, база: ${existsSync(join(dir, "db", "wiki.db")) ? "собрана" : "нет (build)"}`);
    out(`  mcp-проект: ${wiki.project} ${projects.includes(wiki.project) ? "(подключён)" : "(нет — install)"}`);
  }
}

function stepNew(name, pathFlag) {
  if (!name) {
    err("нужно имя: wiki-station new \"Wiki Название\" [--path=<папка>]");
    process.exit(2);
  }
  // канон: вики живут внутри станции (wiki-station/wiki/<имя>), путь можно переопределить --path=
  const path = pathFlag ?? join("wiki-station", "wiki", name);
  const dir = resolve(DZDZ, path);
  if (existsSync(dir)) {
    err(`каталог уже есть: ${path} (для подключения — add)`);
    process.exit(1);
  }
  if (DRY) {
    out(`создал бы ${path}/ (index.md, log.md, _templates/post.md)`);
    return;
  }
  mkdirSync(join(dir, "_templates"), { recursive: true });
  writeFileSync(join(dir, "index.md"), `# Index — каталог Wiki\n\nПоследнее обновление: ${today()}\n\n| Пост | Тема | Теги | Дата | Папка |\n|------|------|------|------|-------|\n`);
  writeFileSync(join(dir, "log.md"), `# Log — журнал изменений Wiki\n\nФормат: \`YYYY-MM-DD HH:MM — действие — файл(ы) — что сделано\`\n`);
  for (const [from, to] of [
    [join(ROOT, "templates", "_templates", "post.md"), join(dir, "_templates", "post.md")],
    [join(ROOT, "templates", "db-tools"), join(dir, "db-tools")],
  ]) {
    if (existsSync(from)) cpSync(from, to, { recursive: true });
  }
  const wikis = readWikis();
  wikis.push({ name, path, project: slug(name), created: today() });
  writeWikis(wikis);
  out(`создана: ${path}/ (index.md, log.md, _templates/post.md)`);
  out(`в wikis.json: ${name} → mcp-проект ${slug(name)}`);
  out(`строка для реестра центра: { "name": "${name}", "kind": "вики", "what": "вики «${name}»" }`);
}

function stepAdd(path) {
  if (!path) {
    err("нужен путь: wiki-station add <папка>");
    process.exit(2);
  }
  const dir = resolve(DZDZ, path);
  if (!existsSync(join(dir, "index.md")) || !existsSync(join(dir, "log.md"))) {
    err("не похоже на вику: нужны index.md и log.md (создать — new)");
    process.exit(1);
  }
  const name = basename(dir);
  const wikis = readWikis();
  if (wikis.some((w) => w.name === name)) {
    out("уже подключена");
    return;
  }
  wikis.push({ name, path, project: slug(name), created: today() });
  writeWikis(wikis);
  out(`подключена: ${name} (mcp-проект: ${slug(name)})`);
}

function resolvePage(dir, query) {
  const files = articleFiles(dir);
  if (!query || query === "index" || query === "index.md") return join(dir, "index.md");
  if (query === "log" || query === "log.md") return join(dir, "log.md");
  const needle = query.toLowerCase();
  return (
    files.find((p) => basename(p).toLowerCase() === needle) ??
    files.find((p) => basename(p).toLowerCase().replace(/\.md$/, "") === needle) ??
    files.find((p) => p.toLowerCase().endsWith(`${needle}.md`)) ??
    files.find((p) => basename(p).toLowerCase().includes(needle)) ??
    null
  );
}

function stepOpen(name, page) {
  const wiki = findWiki(name);
  if (!wiki) {
    err(`нет такой вики: ${name ?? "(пусто)"} (список — wiki-station list)`);
    process.exit(1);
  }
  const dir = wikiDir(wiki);
  const path = resolvePage(dir, page);
  if (!path) {
    err(`страница не найдена: ${page}`);
    process.exit(1);
  }
  const text = readFileSync(path, "utf8");
  out(`== ${relative(DZDZ, path)} (${text.split("\n").length} строк)`);
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
}

function stepSearch(query, wikiFlag) {
  if (!query) {
    err('нужен запрос: wiki-station search "..." [--wiki=<имя>] [--tags=a,b] [--topic=ai] [--limit=N] [--json]');
    process.exit(2);
  }
  const wikis = wikiFlag ? [findWiki(wikiFlag)].filter(Boolean) : readWikis();
  if (wikis.length === 0) {
    err("не нашёл вики для поиска");
    process.exit(1);
  }
  let status = 1;
  for (const wiki of wikis) {
    const dir = wikiDir(wiki);
    const tool = join(dir, "db-tools", "search.py");
    if (wikis.length > 1) out(`== ${wiki.name}`);
    if (existsSync(tool)) {
      const passed = [tool, "-r", dir, query, `--limit=${flagValue("limit") ?? 10}`];
      if (flagValue("tags")) passed.push(`--tags=${flagValue("tags")}`);
      if (flagValue("topic")) passed.push(`--topic=${flagValue("topic")}`);
      if (flags.has("--json")) passed.push("--json");
      const res = spawnSync("python3", passed, { stdio: "inherit" });
      if (res.status === 0) status = 0;
    } else {
      const needle = query.toLowerCase();
      let hits = 0;
      for (const file of articleFiles(dir)) {
        for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
          if (!line.toLowerCase().includes(needle) || hits >= 30) continue;
          hits += 1;
          out(`${relative(dir, file)}:${index + 1}: ${line.trim().slice(0, 150)}`);
        }
      }
      out(hits ? `\nсовпадений: ${hits}` : "ничего не нашлось (базы нет — собери: wiki-station build)");
      if (hits) status = 0;
    }
  }
  process.exit(status);
}

function stepBuild(name) {
  const wiki = findWiki(name);
  if (!wiki) {
    err(`нет такой вики: ${name ?? "(пусто)"}`);
    process.exit(1);
  }
  const dir = wikiDir(wiki);
  const tool = join(dir, "db-tools", "build.py");
  if (!existsSync(tool)) {
    err(`нет ${relative(DZDZ, tool)} — сборка базы доступна только у вики с db-tools`);
    process.exit(1);
  }
  if (DRY) {
    out(`собрал бы базу для ${wiki.name}`);
    return;
  }
  const res = spawnSync("python3", [tool, "-r", dir, "-o", join(dir, "db", "wiki.db")], { encoding: "utf8" });
  process.stdout.write(res.stdout ?? "");
  process.stderr.write(res.stderr ?? "");
  if (res.status !== 0) process.exit(res.status ?? 1);
  const count = articleFiles(dir).length;
  logAdd(dir, "build", "db/wiki.db", `библиотека пересобрана (всего ${count} постов)`);
  out("в log.md дописана строка build");
}

function stepIndex(name) {
  const wiki = findWiki(name);
  if (!wiki) {
    err(`нет такой вики: ${name ?? "(пусто)"}`);
    process.exit(1);
  }
  const dir = wikiDir(wiki);
  const articles = articleFiles(dir).map((p) => articleMeta(dir, p));
  articles.sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.rel.localeCompare(b.rel));
  const lines = ["# Index — каталог Wiki", "", `Последнее обновление: ${today()}`, "", "| Пост | Тема | Теги | Дата | Папка |", "|------|------|------|------|-------|"];
  for (const a of articles) {
    lines.push(`| [${a.title}](${a.rel}) | ${a.description || "(no description)"} | ${a.tags.join(", ")} | ${a.date || "?"} | ${a.topic}/ |`);
  }
  lines.push("");
  if (DRY) {
    out(`пересобрал бы index.md: записей ${articles.length}`);
    return;
  }
  writeFileSync(join(dir, "index.md"), lines.join("\n"));
  logAdd(dir, "index", "index.md", `каталог пересобран из frontmatter (${articles.length} постов)`);
  out(`index.md пересобран: ${articles.length} записей`);
}

function stepLog(name, count) {
  const wiki = findWiki(name);
  if (!wiki) {
    err(`нет такой вики: ${name ?? "(пусто)"}`);
    process.exit(1);
  }
  const path = join(wikiDir(wiki), "log.md");
  if (!existsSync(path)) {
    err("нет log.md");
    process.exit(1);
  }
  const lines = readFileSync(path, "utf8").split("\n");
  out(lines.slice(-(count ?? 20)).join("\n"));
}

function stepLint(name) {
  const wiki = findWiki(name);
  if (!wiki) {
    err(`нет такой вики: ${name ?? "(пусто)"}`);
    process.exit(1);
  }
  const dir = wikiDir(wiki);
  const articles = articleFiles(dir).map((p) => articleMeta(dir, p));
  const problems = [];
  for (const a of articles) {
    const missing = REQUIRED_FIELDS.filter((field) => {
      const value = a.meta[field];
      return value === undefined || (Array.isArray(value) ? value.length === 0 : String(value).trim() === "");
    });
    if (missing.length) problems.push(`${a.rel}: нет обязательных полей frontmatter: ${missing.join(", ")}`);
    const badTags = a.tags.filter((t) => t !== t.toLowerCase() || /\s/.test(t));
    if (badTags.length) problems.push(`${a.rel}: теги не по таксономии (нижний регистр, без пробелов): ${badTags.join(", ")}`);
  }
  const inIndex = new Set(indexEntries(dir).map((e) => e.target));
  for (const a of articles) if (!inIndex.has(a.rel)) problems.push(`${a.rel}: нет строки в index.md (index — пересобрать)`);
  const files = new Set(articles.map((a) => a.rel));
  for (const entry of indexEntries(dir)) if (!files.has(entry.target)) problems.push(`index.md: ссылка на несуществующий ${entry.target}`);
  out(`постов: ${articles.length}, записей в индексе: ${inIndex.size}`);
  if (problems.length) {
    for (const p of problems) err(`замечание: ${p}`);
    out(`замечаний: ${problems.length}`);
    return;
  }
  out("lint чистый");
}

function stepProjects() {
  const wikis = readWikis();
  if (wikis.length === 0) {
    out("вики нет — нечего подключать");
    return;
  }
  for (const wiki of wikis) out(`${wiki.name} → mcp-проект ${wiki.project}: ${DRY ? "подключил бы" : ensureBmProject(wiki)}`);
  out("");
  out('доступ для агента через MCP basic-memory: search_notes(query, project="wiki-..."), read_note, write_note, build_context');
  out("доступ через CLI: wiki-station search \"...\" (база FTS5) или open <вика> <страница>");
}

function stepInstall() {
  out("== скилл wiki");
  for (const line of DRY ? ["поставил бы ссылки на скилл"] : linkSkill()) out(`  ${line}`);
  out("== база поиска");
  for (const wiki of readWikis()) {
    const dir = wikiDir(wiki);
    const tool = join(dir, "db-tools", "build.py");
    if (!existsSync(tool)) {
      out(`  ${wiki.name}: нет db-tools — поиск будет grep-режимом`);
      continue;
    }
    const res = spawnSync("python3", [tool, "-r", dir, "-o", join(dir, "db", "wiki.db")], { encoding: "utf8" });
    out(`  ${wiki.name}: ${res.status === 0 ? (res.stdout ?? "").trim().split("\n").pop() : "не собралась"}`);
  }
  out("== mcp-проекты");
  stepProjects();
}

function stepStatus() {
  stepList();
  out("");
  out(`скилл: ${existsSync(SKILL_LINK) ? SKILL_LINK : "не поставлен (install)"}`);
  out(`basic-memory: ${spawnSync("bash", ["-lc", "command -v basic-memory"], { stdio: "ignore" }).status === 0 ? "есть" : "нет"}`);
  out(`python3: ${spawnSync("bash", ["-lc", "command -v python3"], { stdio: "ignore" }).status === 0 ? "есть" : "нет"}`);
}

function stepCheck() {
  const problems = [];
  const wikis = readWikis();
  if (wikis.length === 0) problems.push("wikis.json пуст — нет ни одной вики");
  const projects = bmProjects().map((p) => p.name);
  for (const wiki of wikis) {
    const dir = wikiDir(wiki);
    if (!existsSync(dir)) {
      problems.push(`${wiki.name}: нет каталога ${wiki.path}`);
      continue;
    }
    for (const required of ["index.md", "log.md"]) if (!existsSync(join(dir, required))) problems.push(`${wiki.name}: нет ${required}`);
    if (!projects.includes(wiki.project)) problems.push(`${wiki.name}: нет mcp-проекта ${wiki.project} (install)`);
    if (!existsSync(join(dir, "db", "wiki.db"))) problems.push(`${wiki.name}: база поиска не собрана (build)`);
  }
  if (!existsSync(SKILL_SRC)) problems.push(`нет скилла-руководства (${SKILL_SRC})`);
  if (!existsSync(SKILL_LINK)) problems.push("скилл не слинкован в ~/.agents/skills (install)");
  out(`вики: ${wikis.length}, постов всего: ${wikis.reduce((n, w) => n + articleFiles(wikiDir(w)).length, 0)}`);
  if (problems.length) {
    for (const p of problems) err(`проблема: ${p}`);
    process.exit(1);
  }
  out("проверка пройдена");
}

function stepDoctor() {
  stepCheck();
  for (const wiki of readWikis()) {
    out("");
    out(`== lint: ${wiki.name}`);
    stepLint(wiki.name);
  }
}

switch (command) {
  case "list":
    stepList();
    break;
  case "new":
    stepNew(positional[1], flagValue("path"));
    break;
  case "add":
    stepAdd(positional[1]);
    break;
  case "open":
  case "show":
    stepOpen(positional[1], positional[2]);
    break;
  case "search":
    stepSearch(positional[1], flagValue("wiki"));
    break;
  case "build":
    stepBuild(positional[1]);
    break;
  case "index":
    stepIndex(positional[1]);
    break;
  case "log":
    stepLog(positional[1], positional[2] ? Number(positional[2]) : undefined);
    break;
  case "lint":
    stepLint(positional[1]);
    break;
  case "projects":
  case "mcp":
    stepProjects();
    break;
  case "install":
    stepInstall();
    break;
  case "status":
    stepStatus();
    break;
  case "check":
  case "verify":
    stepCheck();
    break;
  case "doctor":
    stepDoctor();
    break;
  default:
    err(`wiki-station: не знаю команду «${command}»`);
    err("команды: list | new | add | open | search | build | index | log | lint | projects | install | status | check | doctor");
    process.exit(2);
}
