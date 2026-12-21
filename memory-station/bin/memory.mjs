#!/usr/bin/env node
// memory-station: центр памяти агента (basic-memory) — установка, состояние, записи, проверки.
// Корень станции вычисляется от самого файла: абсолютных путей здесь нет.
import { existsSync, mkdirSync, readdirSync, symlinkSync, rmSync, lstatSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DZDZ = resolve(ROOT, "..");
const HOME = process.env.MEMORY_STATION_HOME || homedir();
const NOTES = process.env.BASIC_MEMORY_HOME || join(HOME, "basic-memory");
const CONF = process.env.BASIC_MEMORY_CONFIG_DIR || join(HOME, ".basic-memory");
const MCP_DIR = process.env.MCP_STATION_DIR || join(DZDZ, "mcp-station");
const SKILL_LINK = join(HOME, ".agents", "skills", "memory");
const OPENCODE_LINK = join(HOME, ".config", "opencode", "skills", "memory");
const SKILL_SRC = join(ROOT, "skills", "memory");
const FOLDERS = ["code", "life", "projects"];
const PROJECT = "memory";

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const rest = args.filter((a) => !a.startsWith("--"));
const command = rest[0] ?? "status";
const DRY = flags.has("--dry-run");

const out = (line = "") => process.stdout.write(`${line}\n`);
const err = (line) => process.stderr.write(`${line}\n`);
// вывод часто читают через | head — не падаем трейсбеком на закрытом потоке
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

function bm(bmArgs, { quiet = false } = {}) {
  const res = spawnSync("basic-memory", bmArgs, { encoding: "utf8", env: { ...process.env, BASIC_MEMORY_HOME: NOTES, BASIC_MEMORY_CONFIG_DIR: CONF } });
  if (res.error || res.status !== 0) {
    if (!quiet) err((res.stderr || res.error?.message || "").trim());
    return { ok: false, stdout: res.stdout ?? "" };
  }
  return { ok: true, stdout: res.stdout ?? "" };
}

function hasBinary(name) {
  return spawnSync("bash", ["-lc", `command -v ${name}`], { stdio: "ignore" }).status === 0;
}

function noteCount(dir = NOTES) {
  if (!existsSync(dir)) return 0;
  let n = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    n += entry.isDirectory() ? noteCount(join(dir, entry.name)) : entry.name.endsWith(".md") ? 1 : 0;
  }
  return n;
}

function clientsWithMemory() {
  const checks = [
    ["omp", join(HOME, ".omp", "agent", "mcp.json"), ".mcpServers"],
    ["pi", join(HOME, ".pi", "agent", "mcp.json"), ".mcpServers"],
    ["opencode", join(HOME, ".config", "opencode", "opencode.json"), ".mcp"],
  ];
  const found = [];
  for (const [name, path, key] of checks) {
    if (!existsSync(path)) continue;
    const probe = spawnSync("bash", ["-lc", `jq -e '${key}["basic-memory"]' ${JSON.stringify(path)}`], { stdio: "ignore" });
    found.push([name, probe.status === 0]);
  }
  return found;
}

function link(target, source) {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  if (stat) {
    if (stat.isSymbolicLink()) {
      const current = spawnSync("readlink", [target], { encoding: "utf8" }).stdout.trim();
      if (resolve(dirname(target), current) === resolve(source)) return "уже стоит";
      rmSync(target);
    } else {
      return "пропуск: не ссылка, не трогаю";
    }
  }
  mkdirSync(dirname(target), { recursive: true });
  const rel = resolve(source);
  symlinkSync(rel.startsWith(dirname(target) + "/") ? rel.slice(dirname(target).length + 1) : rel, target);
  return "поставлено";
}

function projectsList() {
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

// Путь проекта из basic-memory: `~/basic-memory` — с тильдой, сравниваем развёрнутым.
function projectPath(project) {
  const raw = project.local_path ?? project.path ?? "";
  return resolve(raw.startsWith("~") ? join(HOME, raw.slice(1)) : raw);
}

// Свежий конфиг объявляет проект «main» в config.json, но в базе его нет:
// project add main отказывается («уже существует»), а записи падают с «no projects are set up».
// Лечится регистрацией проекта с любым другим именем и назначением его по умолчанию.
// Обратный случай — проект «main» уже смотрит в наш каталог заметок: второй проект на том же
// дереве basic-memory не даёт («nested within existing project»), и заводить его не нужно.
function ensureProject() {
  const projects = projectsList();
  if (projects.length > 0) {
    const same = projects.find((project) => projectPath(project) === resolve(NOTES));
    return same ? `проект уже есть (${same.name})` : "проект уже есть";
  }
  const added = bm(["project", "add", PROJECT, NOTES], { quiet: true });
  if (!added.ok && !/already exists/i.test(added.stdout)) {
    const nested = /nested within existing project/i.test(added.stdout);
    return nested ? "проект уже есть (каталог занят существующим проектом)" : "не смог завести проект";
  }
  bm(["project", "default", PROJECT], { quiet: true });
  return `завёл проект ${PROJECT}`;
}

function stepStatus() {
  out(`== данные`);
  out(`  заметки: ${NOTES}`);
  out(`  индекс:  ${CONF}`);
  out(`  заметок: ${noteCount()}`);
  const projects = projectsList();
  out(`  проект: ${projects.length ? projects.map((p) => p.name).join(", ") : "не заведён (install)"}`);
  const status = bm(["status"], { quiet: true });
  if (status.ok) {
    const lines = status.stdout.split("\n").filter((l) => l.includes("│") && !l.includes("╭") && !l.includes("╰"));
    for (const line of lines.slice(0, 6)) out(`  ${line.replace(/[│╭╰]/g, " ").trim()}`);
  } else {
    out("  basic-memory не отвечает — запусти install");
  }
  out(`== клиенты`);
  for (const [name, ok] of clientsWithMemory()) out(`  ${name}: ${ok ? "память подключена" : "нет basic-memory в конфиге"}`);
}

function stepCheck() {
  const problems = [];
  if (!hasBinary("basic-memory")) problems.push("нет команды basic-memory (install)");
  if (!existsSync(join(MCP_DIR, "catalog", "basic-memory.json"))) problems.push(`нет записи в каталоге MCP (${MCP_DIR}/catalog/basic-memory.json)`);
  if (!existsSync(SKILL_SRC)) problems.push(`нет скилла-руководства (${SKILL_SRC})`);
  if (hasBinary("basic-memory") && projectsList().length === 0) problems.push("память не инициализирована (нет проекта) — запусти install");
  const clients = clientsWithMemory();
  if (clients.length === 0) problems.push("не нашёл ни одного конфига клиента");
  for (const [name, ok] of clients) if (!ok) problems.push(`в конфиге ${name} нет basic-memory`);
  out(`заметки: ${notesExists() ? "есть" : "нет каталога"}, заметок ${noteCount()}, память в клиентах: ${clients.filter(([, ok]) => ok).map(([n]) => n).join(", ") || "нет"}`);
  if (problems.length) {
    for (const p of problems) err(`проблема: ${p}`);
    process.exit(1);
  }
  out("проверка пройдена");
}

function notesExists() {
  return existsSync(NOTES);
}

function stepInstall() {
  if (!hasBinary("basic-memory")) {
    if (!hasBinary("uv")) {
      err("нет uv — поставь его (curl -fsSL https://astral.sh/uv/install.sh | sh), затем повтори");
      process.exit(1);
    }
    out("== ставлю basic-memory (uv tool)");
    const res = spawnSync("uv", ["tool", "install", "basic-memory", "--prerelease=allow"], { stdio: "inherit" });
    if (res.status !== 0) {
      err("не удалось поставить basic-memory");
      process.exit(1);
    }
  } else {
    out("== basic-memory уже стоит");
  }

  out("== раскладываю структуру заметок");
  mkdirSync(NOTES, { recursive: true });
  for (const folder of FOLDERS) {
    const path = join(NOTES, folder);
    if (existsSync(path)) {
      out(`  ${folder}/ уже есть`);
      continue;
    }
    if (DRY) {
      out(`  создал бы ${folder}/`);
      continue;
    }
    mkdirSync(path, { recursive: true });
    out(`  создал ${folder}/`);
  }

  out(`== ссылка на скилл-руководство`);
  for (const link_path of [SKILL_LINK, OPENCODE_LINK]) {
    if (link_path === OPENCODE_LINK && !existsSync(join(HOME, ".config", "opencode"))) continue;
    const result = DRY ? "поставил бы" : link(link_path, link_path === SKILL_LINK ? SKILL_SRC : SKILL_LINK);
    out(`  ${link_path}: ${result}`);
  }

  out("== проект памяти");
  out(`  ${DRY ? "завёл бы проект " + PROJECT : ensureProject()}`);

  out("== MCP-сервер в клиентах");
  const station = join(MCP_DIR, "bin", "mcp-station.sh");
  if (!existsSync(station)) {
    err(`не нашёл станцию MCP (${station}) — память не подключится к клиентам`);
    process.exit(1);
  }
  const res = spawnSync("bash", [station, "install", "basic-memory", ...(DRY ? ["--dry-run"] : [])], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
  out("готово: перезапусти клиенты, в сессии появится инструмент write_note / search_notes");
}

function stepNote(text, folder, title) {
  if (!text) {
    err("нужен текст: memory-station note \"...\" [--folder code|life|projects] [--title \"...\"]");
    process.exit(2);
  }
  const dir = folder ?? "code";
  const name = title ?? text.split("\n")[0].slice(0, 60);
  // basic-memory 1.x: `tool write --directory`; старые сборки знали `tool write-note --folder`.
  const variants = [
    ["tool", "write", "--title", name, "--directory", dir, "--content", text],
    ["tool", "write-note", "--title", name, "--folder", dir, "--content", text],
  ];
  let res = { ok: false };
  for (const argv of variants) {
    res = bm(argv);
    if (res.ok) break;
    if (ensureProject().startsWith("завёл")) res = bm(argv);
    if (res.ok) break;
  }
  if (!res.ok) {
    err("не записалось: проверь, что basic-memory установлен и запущен install");
    process.exit(1);
  }
  out(`записано: ${dir}/${name}`);
}

function stepSearch(query) {
  if (!query) {
    err("нужен запрос: memory-station search \"...\"");
    process.exit(2);
  }
  // basic-memory 1.x: `tool search`; старые сборки — `tool search-notes`.
  let res = { ok: false };
  for (const argv of [["tool", "search", query, "--json"], ["tool", "search-notes", query]]) {
    res = bm(argv);
    if (res.ok) break;
    if (ensureProject().startsWith("завёл")) res = bm(argv);
    if (res.ok) break;
  }
  if (!res.ok) {
    err("поиск не сработал: проверь install");
    process.exit(1);
  }
  let data;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    process.stdout.write(res.stdout);
    return;
  }
  const results = data.results ?? [];
  if (results.length === 0) {
    out("ничего не нашлось");
    return;
  }
  for (const r of results.slice(0, 10)) {
    const head = (r.matched_chunk ?? r.content ?? "").replace(/\s+/g, " ").slice(0, 110);
    // 1.x не отдаёт title в выдаче: заголовок берём из сущности (permalink), иначе — путь файла.
    const title = r.title ?? r.entity ?? r.permalink ?? r.file_path ?? "";
    out(`• ${title} [${r.file_path ?? ""}]\n  ${head}`);
  }
}

function stepDoctor() {
  out("== basic-memory doctor");
  const res = bm(["doctor"], { quiet: true });
  if (res.ok) out(res.stdout.trim().split("\n").slice(0, 12).join("\n"));
  else out("doctor не прошёл (возможно, индекс ещё пуст)");
  out("");
  stepCheck();
}

switch (command) {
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
  case "note":
    stepNote(rest[1], (args.find((a) => a.startsWith("--folder=")) ?? "").split("=")[1], (args.find((a) => a.startsWith("--title=")) ?? "").split("=")[1]);
    break;
  case "search":
    stepSearch(rest.slice(1).join(" "));
    break;
  default:
    err(`memory-station: не знаю команду «${command}»`);
    err("команды: install | status | check | doctor | note <текст> | search <запрос>");
    process.exit(2);
}
