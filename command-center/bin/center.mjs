#!/usr/bin/env node
// command-center — центр координации: знает все проекты на диске, их связи, умеет спросить каждого
// о состоянии, активировать их и провести установку с нуля на новой машине.
//
// Вся карта — в registry.json: пути в нём относительные (от каталога центра), поэтому абсолютных
// путей нет и переезд диска ничего не ломает. Общение с проектами — через их собственные команды.
import { existsSync, readFileSync, readdirSync, lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HOME = process.env.CENTER_HOME || homedir();
const PLATFORM = process.env.CENTER_PLATFORM || process.platform;
/** Реестр: по умолчанию рядом с центром. CENTER_REGISTRY — хук для тестов (там команды проектов подменяются заглушками). */
const REGISTRY = process.env.CENTER_REGISTRY ? resolve(process.env.CENTER_REGISTRY) : join(ROOT, "registry.json");
/** Проекты — соседи центра внутри DZDZ: путь считается от центра, абсолютных путей не пишем. */
const PROJECTS_ROOT = process.env.CENTER_PROJECTS_ROOT ? resolve(process.env.CENTER_PROJECTS_ROOT) : resolve(ROOT, "..");
/** Версия набора — осознанная: правило бампа и ритуал релиза описаны в docs/09-release.md. */
const VERSION_POLICY = {
  patch: "правки внутри станций: те же команды, те же контракты",
  minor: "новый проект, новая команда центра или новое поле реестра",
  major: "смена контракта между станциями (несовместимая: стороны обновляются вместе)",
};
/** Таймаут живой проверки MCP по умолчанию (секунды): столько ждём ответа сервера на initialize. */
const VERIFY_TIMEOUT = 20;

function usage() {
  process.stdout.write(`command-center — центр координации проектов на диске

  center status [--json]        что с каждым проектом: файлы, git, тесты, ссылки
  center ps [--json]            кто что держит сейчас: серверы MCP, браузеры, прогоны, тесты, клиенты
  center logs <проект> [--tail N]  где лежат логи проекта и их хвост (нет своих — говорит, где смотреть)
  center doctor                 проверить связи: симлинки, MCP-регистрации, целостность каталогов
  center verify [имена…]        живая проверка MCP: стоят ли харнессы и отвечают ли серверы (все три среды)
  center links                  карта связей: кто кого питает
  center run <проект> [...арг]  позвать проект его же командой
  center activate [имена|all]   активировать: поставить скиллы, расширения, MCP
  center outdated [--json]      что устарело: зовёт объявленные сверки проектов и сводит ответ
  center update [имена|all]     обновить проекты их же командами, потом перепроверить связи
  center version [--json]       из чего складывается версия набора и как её бампают
  center prereqs                что должно стоять в системе до всего остального
  center bootstrap              план установки с нуля на новой машине
  center fresh [--yes] [--deep] снос и сразу установка: одна команда на «поставить начисто»
  center docs [тема] [--path]   документация системы: индекс, тема целиком или путь к файлу
  center check                  прогнать сквозную проверку диска (набор тестов и doctor хаба)

Флаги:
  --dry-run    показать, что будет сделано, и ничего не менять (у activate/update/bootstrap)
  --json       машинный вывод там, где он есть (для docs — печатать путь вместо текста)
  --tail N     (logs) сколько строк хвоста показать (по умолчанию ${LOG_TAIL})

Флаги verify:
  --timeout СЕК  сколько секунд ждать ответа сервера (по умолчанию ${VERIFY_TIMEOUT})
  --client К     какую среду проверять: omp|pi|opencode|all (по умолчанию all)
  --exclude a,b  пропустить серверы по имени (тяжёлые поднимают браузер: playwright, chrome-devtools,
                 stealth-browser, camoufox) — проверка не бесплатна: она спавнит настоящие серверы

Блокировка браузера: браузерных прогонов на машине может быть один за раз, и это правило держит
механизм, а не память агента. Владельца показывает center ps, берёт и снимает — mcp-station verify
перед проверкой браузерных серверов (файл и формат — те же, что у станции):
  файл: ${BROWSER_LOCK}
  TTL:  ${Math.round(lockTtl() / 60)} мин (CENTER_BROWSER_LOCK_TTL, секунды); протухшую снимает следующий пришедший

«Зарегистрирован ≠ видно в сессии»: если конфиг клиента новее запуска самого клиента, запись в нём есть,
а тулов в текущей сессии нет — verify говорит об этом строкой (session_stale в --json) и зовёт перезапуск.

Команды обновления берутся из реестра (поле update): центр не дублирует установку, а зовёт проект.
Флаг «ничего не менять» центр передаёт только тем, у кого он объявлен в самой команде (см. --dry-run
у update): остальные в плане просто показываются.

doctor и verify — разное: doctor статический, читает конфиги и ссылки и отвечает на вопрос «есть ли
запись в клиенте»; verify живой, поднимает серверы по протоколу MCP и отвечает «работает ли соединение».
Проверяет центр не сам: харнессы — у cli-station (реестр, поле harnessStatus), соединения — у
mcp-station (поле mcpVerify).

Реестр: ${REGISTRY}
`);
}

const projects = JSON.parse(readFileSync(REGISTRY, "utf8")).projects;

function projectPath(project) {
  return join(PROJECTS_ROOT, project.name);
}

// Платформы проекта: реестр либо называет их прямо (поле platforms), либо проект работает везде.
// Так у честно Unix-only станции (fedora-windows-look) на Windows не спрашивают точку входа,
// которой там нет: строка говорит «не поддерживается на этой ОС», и это не ошибка диска.
const ALL_PLATFORMS = ["linux", "darwin", "win32"];

function projectPlatforms(project) {
  const list = project.platforms;
  return Array.isArray(list) && list.length > 0 ? list : ALL_PLATFORMS;
}

function platformSupported(project) {
  return projectPlatforms(project).includes(PLATFORM);
}

/** Честная строка про чужую ОС — одна на весь центр (её же печатают status, run, update). */
function platformNote(platforms) {
  return `не поддерживается на этой ОС (platforms: ${platforms.join(", ")})`;
}

function unsupportedNote(project) {
  return platformNote(projectPlatforms(project));
}

function expand(path) {
  return path.replaceAll("$HOME", HOME);
}

/**
 * Куда ведёт ссылка — как её поймёт шелл.
 *
 * Смотрим ПЕРВЫЙ симлинк в пути, а не только последний компонент: ссылкой бывает
 * и каталог (`~/.agents/skills/скилл -> коллекция`), и файл внутри него
 * (`.../скилл/SKILL.md -> исходник`). Раньше проверка делала один lstat по
 * указанному пути, поэтому форма с каталогом-ссылкой молча давала undefined и
 * doctor падал на живых, рабочих скиллах (багрепорт 5.1.0, Fedora 44).
 */
function linkTarget(path) {
  const chain = [];
  let current = resolve(path);
  while (true) {
    chain.unshift(current);
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  for (const candidate of chain) {
    try {
      if (!lstatSync(candidate).isSymbolicLink()) continue;
      const target = readlinkSync(candidate);
      const absolute = target.startsWith("/") || /^[A-Za-z]:[\\/]/.test(target);
      return absolute ? target : resolve(dirname(candidate), target);
    } catch {
      return undefined; // компонент не существует — ссылки нет
    }
  }
  return undefined;
}

/** Ожидаемые цели ссылки: `into` — имя проекта (строка) или несколько допустимых. */
function expectedTargets(into) {
  return (Array.isArray(into) ? into : [into]).map((name) => {
    try {
      return realpathSync(join(PROJECTS_ROOT, name));
    } catch {
      return join(PROJECTS_ROOT, name);
    }
  });
}

/**
 * Цель ссылки с учётом формы записи: ссылкой бывает сам каталог скилла
 * (`~/.agents/skills/скилл -> коллекция`) или файл внутри него
 * (`.../скилл/SKILL.md -> исходник`). Второй вариант — рабочее состояние
 * (так скиллы подключены на машине разработки), поэтому проверяем и его.
 */
function linkTargetDeep(path) {
  return linkTarget(path) ?? linkTarget(join(path, "SKILL.md"));
}

/** Ссылка ведёт в одного из ожидаемых хозяев? */
function linkPointsTo(target, into) {
  if (!target) return false;
  try {
    if (!existsSync(target)) return false;
    const real = realpathSync(target);
    return expectedTargets(into).some((expected) => real.includes(expected));
  } catch {
    return false;
  }
}

/** Конфиги MCP у трёх клиентов: у omp и pi — секция mcpServers, у opencode — mcp. */
function mcpClients() {
  return [
    { client: "omp", file: join(HOME, ".omp/agent/mcp.json"), key: "mcpServers" },
    { client: "pi", file: join(HOME, ".pi/agent/mcp.json"), key: "mcpServers" },
    { client: "opencode", file: join(process.env.XDG_CONFIG_HOME || join(HOME, ".config/opencode"), "opencode.json"), key: "mcp" },
  ];
}

/** Что видно в конфиге клиента: серверы (по имени) или причина, по которой их не видно. */
function readMcpServers({ file, key }) {
  if (!existsSync(file)) return { file, servers: {}, error: "конфига нет" };
  try {
    return { file, servers: JSON.parse(readFileSync(file, "utf8"))[key] ?? {}, error: null };
  } catch (error) {
    return { file, servers: {}, error: `не разобрать (${error.message})` };
  }
}

/** Ожидания реестра: какие MCP-серверы проекты ждут в клиентах (поле expectMcp). */
function expectedMcp() {
  return projects.flatMap((project) => (project.expectMcp ?? []).map((server) => ({ server, project: project.name })));
}

function run(argv, timeout = 600_000) {
  const result = spawnSync(argv[0], argv.slice(1), { encoding: "utf8", timeout });
  return { code: result.status ?? -1, out: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim() };
}

function runnerFor(project) {
  if (PLATFORM === "win32") {
    if (project.runWindows) {
      return project.runWindowsShell === "pwsh" || project.runWindows.endsWith(".ps1")
        ? ["pwsh", "-NoProfile", "-File", join(projectPath(project), project.runWindows)]
        : ["bash", join(projectPath(project), project.runWindows)];
    }
    return undefined;
  }
  if (!project.run) return undefined;
  return ["bash", join(projectPath(project), project.run)];
}

/** Команда проекта из реестра: первое слово — путь от каталога проекта, дальше её аргументы. */
function parseCommand(project, text) {
  const [file, ...args] = String(text).trim().split(/\s+/);
  const path = join(projectPath(project), file);
  const argv = file.endsWith(".ps1")
    ? ["pwsh", "-NoProfile", "-File", path, ...args]
    : file.endsWith(".mjs")
      ? ["node", path, ...args]
      : ["bash", path, ...args];
  return { path, argv };
}

/** Текст команды: её точка входа и, если это тонкая обёртка, движок, который она запускает. */
function commandText(project, path) {
  const read = (file) => {
    try {
      return readFileSync(file, "utf8");
    } catch {
      return "";
    }
  };
  const own = read(path);
  const texts = [own];
  const wrapper = own.match(/exec\s+node\s+"?([^"\s]+\.mjs)"?/);
  if (wrapper) texts.push(read(join(projectPath(project), wrapper[1].replace(/^\$\{?ROOT\}?\/?/, ""))));
  return texts.join("\n");
}

/**
 * Флаг «ничего не менять» для команды обновления. Запускать её с --help нельзя: у части установщиков
 * (fedora-windows-look/install.sh) он всё равно создаёт ссылки, поэтому читаем текст самой команды и
 * ищем объявленный флаг. Не нашли — проекта в режиме плана только покажем, всерьёз звать не будем.
 */
function dryRunFlag(project, command) {
  if (project.dryRunFlag === "none") return undefined;
  const flag = command.path.endsWith(".ps1") ? "-WhatIf" : project.dryRunFlag ?? "--dry-run";
  const text = commandText(project, command.path);
  const supported = flag === "-WhatIf"
    ? text.includes("-WhatIf") || text.includes("WhatIfPreference") || text.includes("SupportsShouldProcess")
    : text.includes(flag);
  return supported ? flag : undefined;
}

/** Чем проект обновляется сам: на Windows — своя команда (updateWindows), если она объявлена. */
function updateCommand(project) {
  const text = PLATFORM === "win32" ? project.updateWindows : project.update;
  if (!text) return undefined;
  const command = { text, ...parseCommand(project, text) };
  return { ...command, dryRun: dryRunFlag(project, command) };
}

/** Почему проект не обновляется сам — одной строкой: реестр говорит прямо, по умолчанию команды нет. */
function unavailableNote(project) {
  if (!platformSupported(project)) return unsupportedNote(project);
  if (project.update && !updateCommand(project)) {
    return `для платформы ${PLATFORM} команды обновления в реестре нет (unix: ${project.update})`;
  }
  return project.updateNote ?? "не обновляется сам: команды обновления в реестре нет";
}

function firstLine(text) {
  const line = String(text).split("\n").map((row) => row.trim()).find(Boolean) ?? "";
  return line.length > 100 ? `${line.slice(0, 100)}…` : line;
}

function safeJson(text) {
  const trimmed = String(text).trim();
  const inner = trimmed.slice(trimmed.indexOf("{"), trimmed.lastIndexOf("}") + 1);
  for (const candidate of [trimmed, inner]) {
    try {
      return JSON.parse(candidate);
    } catch {
      // пробуем следующий вариант: у части команд перед JSON бывают строки-объяснения
    }
  }
  return undefined;
}

/**
 * Что говорит объявленная сверка проекта (поле outdated реестра): статус по контракту и одна строка
 * почему. Сводка — в формате mcp-station: ненулевое значение любого ключа кроме `current` = устарело.
 */
function outdatedStatus(project) {
  const probe = parseCommand(project, project.outdated);
  const result = run(probe.argv, 120_000);
  const data = safeJson(result.out);
  if (!data?.summary) {
    return { status: "unknown", failed: true, detail: `сверка не разобрана (код ${result.code}): ${firstLine(result.out)}` };
  }
  const drift = Object.entries(data.summary).filter(([key, count]) => key !== "current" && Number(count) > 0);
  if (drift.length === 0) return { status: "current", detail: "изменений нет" };
  const detail = drift
    .map(([key, count], index) => `${count}${index === 0 && project.outdatedUnit ? ` ${project.outdatedUnit}` : ""} ${key}`)
    .join(", ");
  return { status: "updates", detail };
}

function gitState(path) {
  if (!existsSync(join(path, ".git"))) return undefined;
  const ahead = run(["git", "-C", path, "rev-list", "--count", "@{u}..HEAD"], 30_000);
  const dirty = run(["git", "-C", path, "status", "--short"], 30_000);
  return {
    ahead: ahead.code === 0 ? Number(ahead.out || "0") : null,
    dirty: dirty.code === 0 ? dirty.out.split("\n").filter(Boolean).length : null,
  };
}

/**
 * Строка про обновление проекта: если сверка объявлена (поле outdated), зовём её и берём ответ; если
 * нет — показываем команду обновления или честную причину, почему её нет. Тем же пользуется `outdated`.
 */
function statusUpdate(project) {
  if (!platformSupported(project)) {
    return { command: "", status: "unsupported", label: "не поддерживается", detail: unsupportedNote(project) };
  }
  const command = updateCommand(project);
  if (!project.outdated) {
    if (!command) return { command: "", status: "unknown", label: "не обновляется", detail: unavailableNote(project) };
    return { command: command.text, status: "unknown", label: "без сверки", detail: `машинной сверки устаревания нет (обновление: ${command.text})` };
  }
  const probe = outdatedStatus(project);
  const label = probe.status === "updates" ? "обновить" : probe.status === "current" ? "свежо" : "сверка не удалась";
  return { command: command ? command.text : "", status: probe.status, label, detail: probe.detail };
}

function cmdStatus(asJson) {
  const clients = mcpClients().map((client) => ({ client: client.client, ...readMcpServers(client) }));
  const rows = projects.map((project) => {
    const path = projectPath(project);
    const exists = existsSync(path);
    const entry = project.run || project.runWindows;
    const entryExists = exists && (!entry || existsSync(join(path, entry)));
    const tests = project.tests ? existsSync(join(path, project.tests)) : false;
    const links = (project.expectLinks ?? []).map(({ link, into, allowCopy }) => {
      const expanded = expand(link);
      const target = linkTargetDeep(expanded);
      const points = linkPointsTo(target, into);
      const copy = Boolean(allowCopy) && !target && existsSync(expanded);
      return { link: expanded, ok: points || copy, copy };
    });
    const mcp = (project.expectMcp ?? []).map((server) => ({
      server,
      clients: clients.filter((entry) => Object.hasOwn(entry.servers, server)).map((entry) => entry.client),
    }));
    const update = statusUpdate(project);
    return { name: project.name, kind: project.kind, optional: Boolean(project.optional), platforms: projectPlatforms(project), supported: platformSupported(project), exists, entryExists, tests, git: exists ? gitState(path) : undefined, links, mcp, update };
  });

  const broken = rows.filter((row) => !row.exists || !row.entryExists);
  const mandatories = broken.filter((row) => !projects.find((p) => p.name === row.name)?.optional);
  if (asJson) {
    process.stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
    return mandatories.length === 0 ? 0 : 1;
  }

  process.stdout.write(`диск: ${ROOT}\nплатформа: ${PLATFORM}\n\n`);
  for (const { name, kind, exists, entryExists, tests, git, links, mcp, update, supported, platforms } of rows) {
    const bits = !supported
      ? [platformNote(platforms)]
      : [
          exists ? "есть" : "НЕТ",
          entryExists ? "" : "нет точки входа",
          tests ? "тесты" : "",
          git ? `git ${git.dirty ?? "?"}Δ${git.ahead ? ` +${git.ahead}` : ""}` : "",
          links.length ? `ссылки ${links.filter((l) => l.ok).length}/${links.length}` : "",
          mcp.length ? `mcp ${mcp.map(({ clients: have }) => `${have.length}/${clients.length}`).join(", ")}` : "",
          update.label === "обновить" ? `↻ обновить (${update.detail})` : update.label === "свежо" ? "обновлено" : update.label === "сверка не удалась" ? `↻ ${update.detail}` : "",
          platforms.length < ALL_PLATFORMS.length ? `только ${platforms.join("/")}` : "",
        ].filter(Boolean);
    process.stdout.write(`${name.padEnd(20)} ${(kind ?? "").padEnd(9)} ${bits.join(", ")}\n`);
  }
  const optionalMissing = broken.filter((row) => projects.find((p) => p.name === row.name)?.optional).length;
  const versionFile = join(PROJECTS_ROOT, "VERSION");
  const version = existsSync(versionFile) ? readFileSync(versionFile, "utf8").trim() : "";
  process.stdout.write(`\nвсего проектов: ${rows.length}, проблемных: ${mandatories.length}${optionalMissing ? `, необязательных нет: ${optionalMissing}` : ""}${version ? `, версия набора: ${version}` : ""}\n`);
  process.stdout.write(`обновление: команда есть у ${rows.filter((row) => row.update.command).length} проектов, машинная сверка у ${projects.filter((project) => project.outdated).length} — что устарело: center outdated, обновить: center update, из чего версия: center version\n`);
  return mandatories.length === 0 ? 0 : 1;
}

/**
 * Проверка связей. Тем же кодом пользуется `update`: после обновления связи перепроверяются этим же
 * doctor, а не второй проверкой рядом.
 */
function doctorRun() {
  const lines = [];
  let problems = 0;
  const say = (ok, text) => {
    lines.push(`${ok ? "ok  " : "FAIL"} ${text}`);
    if (!ok) problems += 1;
  };

  for (const project of projects) {
    const path = projectPath(project);
    if (!existsSync(path) && project.optional) {
      lines.push(`—    ${project.name}: нет (необязательный, данные машины)`);
      continue;
    }
    say(existsSync(path), `${project.name}: каталог на месте`);
    if (project.run && existsSync(path)) say(existsSync(join(path, project.run)), `${project.name}: точка входа ${project.run}`);
    if (project.tests && existsSync(path)) say(existsSync(join(path, project.tests)), `${project.name}: набор тестов ${project.tests}`);
    if (project.expectLinks) {
      for (const { link, into, allowCopy } of project.expectLinks) {
        const expanded = expand(link);
        const target = linkTargetDeep(expanded);
        const who = (Array.isArray(into) ? into : [into]).join("|");
        if (linkPointsTo(target, into)) {
          say(true, `${expanded} → ${who}`);
        } else if (allowCopy && !target && existsSync(expanded)) {
          // установщик положил копию, а не ссылку — это рабочее состояние, но не то,
          // что ждёт реестр: показываем нейтрально, проблемой не считаем
          say(true, `${expanded} → ${who} (копия, не ссылка)`);
        } else {
          say(false, `${expanded} → ${who}`);
        }
      }
    }
  }

  // MCP-регистрации: чем ходят клиенты и живы ли пути
  const clients = mcpClients().map((client) => ({ client: client.client, ...readMcpServers(client) }));
  for (const { file, servers, error } of clients) {
    if (error) {
      say(false, `${file}: ${error}`);
      continue;
    }
    say(Object.keys(servers).length > 0, `${file}: серверов ${Object.keys(servers).length}`);
  }

  // Ожидания реестра (expectMcp): у кого из клиентов сервер есть. Регистрирует mcp-station, у неё
  // свой check, поэтому отсутствие здесь — справка, а не проблема doctor: код возврата не меняется.
  const expected = expectedMcp();
  if (expected.length) {
    lines.push(`MCP-ожидания реестра (ставит mcp-station install):`);
    for (const { server, project } of expected) {
      const have = clients.filter((entry) => Object.hasOwn(entry.servers, server)).map((entry) => entry.client);
      const miss = clients.filter((entry) => !Object.hasOwn(entry.servers, server)).map((entry) => entry.client);
      lines.push(`—    ${server} (${project}): есть у ${have.length ? have.join(", ") : "никого"}${miss.length ? `; нет у ${miss.join(", ")}` : ""}`);
    }
  }

  lines.push("");
  lines.push(problems === 0 ? "doctor: связи в порядке" : `doctor: проблем ${problems}`);
  return { problems, code: problems === 0 ? 0 : 1, text: lines.join("\n") };
}

function cmdDoctor() {
  const report = doctorRun();
  process.stdout.write(`${report.text}\n`);
  return report.code;
}

/** Проект, объявивший поле реестра (например, команду живой проверки): реестр знает, кто это умеет. */
function projectDeclaring(field) {
  const project = projects.find((item) => item[field]);
  if (!project) throw new Error(`в реестре никто не объявил поле ${field}`);
  return project;
}

/**
 * Команда живой проверки из реестра: точка входа проекта (на Windows — его обёртка) плюс объявленная
 * подкоманда. Флаги (--timeout/--client/--exclude) добавляет центр — проект их не знает.
 */
function probeCommand(field, args) {
  const project = projectDeclaring(field);
  const entry = PLATFORM === "win32" ? project.runWindows ?? project.run : project.run;
  if (!entry) throw new Error(`у ${project.name} нет команды запуска в реестре`);
  return parseCommand(project, [entry, project[field], ...args].join(" "));
}

/**
 * Харнессы: спрашиваем cli-station (её `status --json` уже отдаёт name/installed/version) — центр не
 * изобретает свою проверку установки, а берёт готовую и сводит к полям контракта.
 */
function harnessProbe() {
  const probe = probeCommand("harnessStatus", []);
  const result = run(probe.argv, 120_000);
  const data = safeJson(result.out);
  if (!Array.isArray(data)) {
    return { harness: [], error: `cli-station status не разобран (код ${result.code}): ${firstLine(result.out)}` };
  }
  const harness = data.map(({ name, installed, version }) => ({ name, installed: Boolean(installed), version: version ?? "" }));
  return { harness, error: null };
}

/** Путь короче для глаза: домашний каталог — как `~` (в конфигах клиентов он так и записан). */
function tildify(path) {
  return path.startsWith(`${HOME}/`) ? `~${path.slice(HOME.length)}` : path;
}

/**
 * Живые соединения: зовём mcp-station verify — она одна спавнит серверы и говорит по протоколу,
 * отвечает ли каждый. Центр сам не спавнит ничего: он только сводит её отчёт по клиентам.
 */
function mcpProbe({ timeout, client, exclude, servers }) {
  const args = ["--timeout", String(timeout), "--client", client];
  if (exclude) args.push("--exclude", exclude);
  const probe = probeCommand("mcpVerify", [...args, ...servers]);
  // серверов бывает много и часть тяжёлая: даём станции время на все — она ждёт каждый свой таймаут
  const result = run(probe.argv, Math.max(180_000, (timeout + 20) * 1000 * 8));
  const data = safeJson(result.out);
  const entries = Array.isArray(data?.clients) ? data.clients : [];
  if (entries.length === 0) {
    // станция умеет отказать до запуска (например, браузер занят): её причину берём как есть
    return {
      clients: [],
      error: data?.error
        ? `mcp-station verify: ${data.error}`
        : `mcp-station verify не разобран (код ${result.code}): ${firstLine(result.out)}`,
    };
  }
  const clients = entries.map((entry) => {
    const list = Array.isArray(entry.servers) ? entry.servers : [];
    const bad = list.filter((server) => server.state !== "connected");
    return {
      client: entry.client,
      file: entry.file ?? "",
      connected: list.length - bad.length,
      total: list.length,
      failed: bad.length,
      failures: bad.map((server) => ({ name: server.name, state: server.state, ms: server.ms, error: server.error ?? "" })),
    };
  });
  return { clients, error: null };
}

/**
 * Живая проверка MCP: «стоят ли харнессы и отвечают ли серверы по протоколу» во всех трёх средах.
 *
 * Отличие от doctor: doctor статический — читает конфиги и ссылки и говорит, ЕСТЬ ли запись;
 * verify поднимает настоящие серверы и говорит, РАБОТАЕТ ли соединение (это долго и не бесплатно).
 * Центр не дублирует проверку: харнессы берёт у cli-station (поле реестра harnessStatus), соединения —
 * у mcp-station (поле mcpVerify). Код возврата 1, если харнесса нет или сервер не ответил.
 */
function cmdVerify(flags) {
  const timeout = flags.timeout === null ? VERIFY_TIMEOUT : Number(flags.timeout);
  if (!Number.isInteger(timeout) || timeout <= 0) throw new Error(`--timeout: нужно целое число секунд, а не «${flags.timeout}»`);
  const client = flags.client ?? "all";
  const clients = ["omp", "pi", "opencode", "all"];
  if (!clients.includes(client)) throw new Error(`--client: неизвестная среда ${client} (есть: ${clients.join(", ")})`);

  const harness = harnessProbe();
  const probe = mcpProbe({ timeout, client, exclude: flags.exclude, servers: flags.servers });
  // «зарегистрирован ≠ видно в сессии»: конфиг новее запуска клиента — новые тулы в текущей сессии не видны.
  // Процесса клиента нет — поля нет вовсе: «не знаю» честнее выдумки.
  const sessions = clientSessions()
    .filter((session) => client === "all" || session.client === client)
    .map((session) => ({ client: session.client, verdict: sessionStale(session) }));
  const stale = sessions.filter((session) => session.verdict).map((session) => ({ client: session.client, ...session.verdict }));
  const mcp = {};
  for (const entry of probe.clients) {
    const verdict = sessions.find((session) => session.client === entry.client)?.verdict;
    mcp[entry.client] = {
      connected: entry.connected,
      failed: entry.failed,
      ...(verdict === null || verdict === undefined ? {} : { session_stale: Boolean(verdict) }),
    };
  }
  const summary = {
    harness_missing: harness.harness.filter((item) => !item.installed).length,
    servers_failed: Object.values(mcp).reduce((sum, item) => sum + item.failed, 0),
    sessions_stale: stale.length,
  };
  // проверку не удалось провести — это не «всё хорошо»: говорим прямо, а не показываем нули
  const error = [harness.error, probe.error].filter(Boolean).join("; ");
  const ok = !error && summary.harness_missing === 0 && summary.servers_failed === 0;

  if (flags.json) {
    const report = { ok, harness: harness.harness, mcp, summary, ...(stale.length ? { sessions: stale } : {}), ...(error ? { error } : {}) };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return ok ? 0 : 1;
  }

  process.stdout.write(`проверка MCP: спавнит настоящие серверы — часть тяжёлая (playwright, chrome-devtools, stealth-browser, camoufox поднимают браузер); таймаут ${timeout} с\n`);
  const harnesses = harness.harness.map((item) => `${item.name} ${item.installed ? `(${item.version || "версия неизвестна"})` : "— НЕТ"}`);
  process.stdout.write(`харнессы: ${harnesses.length ? harnesses.join(" · ") : "не спросить"}\n`);
  for (const entry of probe.clients) {
    process.stdout.write(`${entry.client.padEnd(9)} ${tildify(entry.file).padEnd(42)} connected ${entry.connected}/${entry.total}${stale.some((session) => session.client === entry.client) ? "  запись новее запуска" : ""}\n`);
  }
  // зарегистрировать запись мало: клиент, стартовавший до её правки, показывает старый список тулов
  for (const session of stale) {
    process.stdout.write(`${session.client}: запись новее запуска клиента (процесс с ${session.since}, конфиг правлен ${session.modified}, pid ${session.pid}): ${STALE_HINT}\n`);
  }
  const failures = probe.clients.flatMap((entry) => entry.failures.map((failure) => ({ ...failure, client: entry.client })));
  if (failures.length) {
    process.stdout.write(`провалы:\n`);
    for (const { client: who, name, state, ms, error: why } of failures) {
      process.stdout.write(`  ${who}/${name} — ${state}${Number.isFinite(ms) ? ` (${ms} мс)` : ""}: ${why || "без объяснения"}\n`);
    }
  }
  const totals = probe.clients.reduce((acc, entry) => ({ connected: acc.connected + entry.connected, total: acc.total + entry.total }), { connected: 0, total: 0 });
  process.stdout.write(`итог: серверов ${totals.total}, connected ${totals.connected}, провалов ${summary.servers_failed}, харнессов не хватает ${summary.harness_missing}\n`);
  if (error) process.stdout.write(`проверка не удалась: ${error}\n`);
  return ok ? 0 : 1;
}

// ---------------------------------------------------------------- кто что держит: процессы, блокировка, логи

/**
 * Рантайм центра: состояние, дампы и блокировка браузера. Блокировка лежит здесь, а не на диске данных:
 * она про эту машину и этот момент, переезжать вместе с диском ей незачем.
 * Путь и формат заморожены контрактом — тот же файл читает mcp-station (`verify` берёт блокировку перед
 * проверкой браузерных серверов), поэтому формат простой: строки KEY=VALUE (читают node, bash и pwsh).
 */
const STATE_DIR = process.env.CENTER_STATE_DIR ? resolve(process.env.CENTER_STATE_DIR) : join(HOME, ".local/state/command-center");
const BROWSER_LOCK = process.env.CENTER_BROWSER_LOCK ? resolve(process.env.CENTER_BROWSER_LOCK) : join(STATE_DIR, "browser.lock");
/** Сколько живёт блокировка без обновления: старше — протухшая, её снимает тот, кто пришёл следующим. */
const LOCK_TTL = 1800;
/** Сколько строк хвоста показывать у логов по умолчанию. */
const LOG_TAIL = 40;
const SELF_PID = process.pid;
/** Откуда берём процессы: /proc на Linux. CENTER_PROC_ROOT — хук для тестов (свой снимок процессов). */
const PROC_ROOT = process.env.CENTER_PROC_ROOT ? resolve(process.env.CENTER_PROC_ROOT) : "/proc";

/** TTL блокировки: настраиваемый (CENTER_BROWSER_LOCK_TTL, секунды), по умолчанию 30 минут. */
function lockTtl() {
  const value = Number(process.env.CENTER_BROWSER_LOCK_TTL);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : LOCK_TTL;
}

/** Время для глаза: день.месяц часы:минуты:секунды по местным часам. */
function timeText(ms) {
  if (!Number.isFinite(ms)) return "?";
  const at = new Date(ms);
  const two = (value) => String(value).padStart(2, "0");
  return `${two(at.getDate())}.${two(at.getMonth() + 1)} ${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`;
}

/** Жив ли процесс. Unix — сигнал 0 (без внешних команд), Windows — tasklist по pid. */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (PLATFORM === "win32") {
    const found = run(["tasklist", "/FI", `PID eq ${pid}`, "/NH"], 20_000);
    return found.code === 0 && found.out.includes(String(pid));
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM"; // чужой процесс: он жив, просто сигналы нам не разрешены
  }
}

/** Что записано в блокировке. Пустой или битый файл — это «блокировки нет»: владельца не выдумываем. */
function readLock() {
  if (!existsSync(BROWSER_LOCK)) return null;
  const fields = {};
  for (const line of readFileSync(BROWSER_LOCK, "utf8").split("\n")) {
    const at = line.indexOf("=");
    if (at > 0) fields[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  const pid = Number(fields.pid);
  return {
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    owner: fields.owner ?? "",
    run: fields.run ?? "",
    started: fields.started ?? "",
    ttl: Number(fields.ttl) > 0 ? Number(fields.ttl) : lockTtl(),
  };
}

/**
 * Состояние блокировки: свободна, держится живым владельцем (held) или протухла (stale).
 * Протухшая — мёртвый pid или возраст больше TTL: её снимет следующий пришедший, и скажет об этом.
 */
function lockState() {
  const lock = readLock();
  if (!lock) return { state: "free", lock: null, path: BROWSER_LOCK };
  const startedAt = Date.parse(lock.started);
  const ageSeconds = Number.isFinite(startedAt) ? Math.round((Date.now() - startedAt) / 1000) : null;
  const alive = lock.pid !== null && pidAlive(lock.pid);
  const old = ageSeconds !== null && ageSeconds > lock.ttl;
  const why = !alive ? `pid ${lock.pid ?? "?"} не жив` : old ? `старше TTL (${Math.round(lock.ttl / 60)} мин)` : "";
  return { state: why ? "stale" : "held", lock, ageSeconds, why, path: BROWSER_LOCK };
}

/** Владелец блокировки одной строкой: кто её взял и чем занят. */
function lockOwnerText(lock) {
  const who = lock.owner || "неизвестный владелец";
  return lock.run ? `${who} (${lock.run})` : who;
}

/** Строка про блокировку браузера для глаза: свободна / занята / протухла. */
function lockLine(info) {
  const path = tildify(BROWSER_LOCK);
  if (info.state === "free") return `блокировка браузера: свободна (${path})`;
  const lock = info.lock;
  const startedAt = Date.parse(lock.started);
  const since = timeText(startedAt);
  const until = Number.isFinite(startedAt) ? timeText(startedAt + lock.ttl * 1000) : "?";
  if (info.state === "held") {
    return `блокировка браузера: занята — ${lockOwnerText(lock)}, pid ${lock.pid ?? "?"} с ${since} (TTL до ${until}); снять принудительно: rm ${path}`;
  }
  return `блокировка браузера: протухла (${info.why}) — файл ${path}, снимется при следующем verify`;
}

/** Блокировка машинным видом: тот же смысл, но без форматирования для глаза. */
function lockReport(info) {
  if (info.state === "free") return { state: "free", path: BROWSER_LOCK };
  const startedAt = Date.parse(info.lock.started);
  return {
    state: info.state,
    path: BROWSER_LOCK,
    owner: info.lock.owner,
    run: info.lock.run,
    pid: info.lock.pid,
    started: Number.isFinite(startedAt) ? new Date(startedAt).toISOString() : null,
    ttl: info.lock.ttl,
    age_seconds: info.ageSeconds,
    ...(info.why ? { reason: info.why } : {}),
  };
}

/** Тики часов в секунду: в них считается время старта в /proc/stat (getconf есть на любом Linux). */
function clockTicks() {
  const probe = run(["getconf", "CLK_TCK"], 10_000);
  const value = Number(probe.out.trim());
  return Number.isFinite(value) && value > 0 ? value : 100;
}

/**
 * Процессы Linux одним снимком: pid, родитель, время старта и командная строка. Читаем /proc сами —
 * внешние ps/pgrep на разных машинах разные, а раскладка /proc одна и даёт точное время старта.
 * Ядерные потоки пропускаем: у них пустая командная строка, показывать человеку нечего.
 */
function procSnapshot() {
  const hz = clockTicks();
  const stat = readFileSync(join(PROC_ROOT, "stat"), "utf8");
  const btime = /^btime\s+(\d+)/m.exec(stat);
  const boot = btime
    ? Number(btime[1]) * 1000
    : Date.now() - Number(readFileSync(join(PROC_ROOT, "uptime"), "utf8").split(" ")[0]) * 1000;
  const processes = [];
  for (const entry of readdirSync(PROC_ROOT)) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const cmd = readFileSync(join(PROC_ROOT, entry, "cmdline"), "utf8").replaceAll("\0", " ").trim();
      if (!cmd) continue;
      const line = readFileSync(join(PROC_ROOT, entry, "stat"), "utf8");
      // имя процесса бывает со скобками и пробелами: режем по последней закрывающей скобке
      const fields = line.slice(line.lastIndexOf(")") + 2).split(" ");
      const ppid = Number(fields[1]); // 4-е поле stat: родитель
      const ticks = Number(fields[19]); // 22-е поле stat: время старта в тиках после загрузки
      processes.push({
        pid: Number(entry),
        ppid: Number.isInteger(ppid) ? ppid : null,
        started: Number.isFinite(ticks) ? Math.round(boot + (ticks / hz) * 1000) : null,
        cmd,
      });
    } catch {
      // процесс успел умереть между чтениями — его в снимке просто нет
    }
  }
  return { source: tildify(PROC_ROOT), processes };
}

/** Unix без /proc (macOS): тот же снимок через ps — другой раскладки там нет. */
function psSnapshot() {
  const list = run(["ps", "-axo", "pid=,ppid=,lstart=,command="], 20_000);
  if (list.code !== 0) return { source: "ps", processes: [], note: "ps не ответил — процессов не показать" };
  const processes = [];
  for (const line of list.out.split("\n")) {
    const found = /^\s*(\d+)\s+(\d+)\s+(.{24})\s+(.*)$/.exec(line);
    if (!found) continue;
    processes.push({ pid: Number(found[1]), ppid: Number(found[2]), started: Date.parse(found[3]) || null, cmd: found[4].trim() });
  }
  return { source: "ps", processes };
}

/**
 * Процессы машины. На Linux — /proc; на Windows /proc нет вовсе, поэтому честно говорим, что показываем
 * по tasklist (там видны имя и pid, но не время старта и не аргументы) — и почему видно меньше.
 */
function processSnapshot() {
  if (PLATFORM === "win32") {
    const list = run(["tasklist", "/FO", "CSV", "/NH"], 20_000);
    if (list.code !== 0 || !list.out.trim()) {
      return { source: "tasklist", processes: [], note: "нет /proc, а tasklist/Get-CimInstance недоступны — процессов не показать" };
    }
    const processes = list.out
      .split("\n")
      .map((line) => {
        const cells = line.split('","').map((cell) => cell.replace(/^"|"$/g, ""));
        const pid = Number(cells[1]);
        return Number.isInteger(pid) && pid > 0 ? { pid, ppid: null, started: null, cmd: cells[0] ?? "" } : null;
      })
      .filter(Boolean);
    return {
      source: "tasklist",
      processes,
      note: "нет /proc: показываю по tasklist — у этих строк видны только имя и pid (время старта и аргументы там не видны)",
    };
  }
  if (existsSync(join(PROC_ROOT, "stat"))) return procSnapshot();
  return psSnapshot();
}

/** Каталог ли путь: каталог приметой быть не может (слишком широкая), файл — может. */
function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false; // пути нет: это имя пакета или чужой путь — пусть решает сравнение с командной строкой
  }
}

/**
 * Приметы записи клиента: путь к файлу (он и в процессе виден как есть) или имя пакета.
 * Каталог приметой не бывает — иначе `.venvs/camoufox-research` тянул бы к себе и драйвер playwright;
 * служебные слова оболочки (exec, node, set, /dev/null, 2>&1) тоже пропускаем.
 */
function commandTokens(command) {
  const stop = new Set(["exec", "node", "npx", "npm", "bash", "sh", "set", "test", "command", "printf", "export", "true", "false", "-lc", "-y", "-a", "."]);
  const tokens = new Set();
  for (const raw of String(command).split(/\s+/)) {
    const token = raw.replace(/^["'([{]+/, "").replace(/["')\]};,]+$/, "");
    if (token.length < 6 || stop.has(token)) continue;
    if (token.includes("/")) {
      if (!/^[/~$@A-Za-z][\w./@~$-]*$/.test(token)) continue; // >/dev/null, 2>&1 и прочий мусор
      const path = expand(token);
      if (isDirectory(path)) continue;
      tokens.add(path);
      continue;
    }
    if (!/^@?[\w][\w.@-]*$/.test(token)) continue;
    if (token.includes("-")) tokens.add(token); // firecrawl-mcp, @playwright/mcp@latest, basic-memory
  }
  return [...tokens];
}

/** Имена всех наших записей: и те, что стоят в клиентах, и те, что объявлены реестром. */
function knownServers() {
  const names = new Set(projects.flatMap((project) => project.expectMcp ?? []));
  for (const client of mcpClients()) {
    for (const name of Object.keys(readMcpServers(client).servers)) names.add(name);
  }
  return [...names];
}

/**
 * Приметы наших MCP-серверов: имя записи → подстроки, по которым её узнать в списке процессов.
 * Общая примета никого не опознаёт (путь к файлу ключей есть у четырёх записей) — оставляем уникальные.
 */
function mcpMatchers() {
  const serversWith = new Map(); // примета → записи, которые ею опознаются
  const byServer = new Map();
  for (const client of mcpClients()) {
    for (const [name, record] of Object.entries(readMcpServers(client).servers)) {
      const command = record && typeof record === "object" && !Array.isArray(record)
        ? [record.command, ...(Array.isArray(record.args) ? record.args : [])].filter((part) => typeof part === "string").join(" ")
        : "";
      const set = byServer.get(name) ?? new Set();
      for (const token of commandTokens(command)) {
        set.add(token);
        const owners = serversWith.get(token) ?? new Set();
        owners.add(name);
        serversWith.set(token, owners);
      }
      byServer.set(name, set);
    }
  }
  return [...byServer]
    .map(([name, tokens]) => ({ name, tokens: [...tokens].filter((token) => serversWith.get(token)?.size === 1) }))
    .filter((matcher) => matcher.tokens.length > 0);
}

/** Лучшее совпадение процесса с приметами: чем длиннее примета, тем она точнее. */
function bestMatch(cmd, matchers) {
  let best = null;
  for (const matcher of matchers) {
    for (const token of matcher.tokens) {
      if (!cmd.includes(token)) continue;
      if (!best || token.length > best.token.length) best = { name: matcher.name, token };
    }
  }
  return best;
}

/** Как узнаём клиента-агента в списке процессов: opencode (в т.ч. opencode2 и служба), omp, pi. */
function clientOfProcess(cmd) {
  if (/opencode/i.test(cmd)) return "opencode";
  if (/(__omp|oh-my-pi|\/\.omp\/|(^|[\s/])omp([\s/]|$))/i.test(cmd)) return "omp";
  if (/(^|[\s/])pi([\s/]|$)/.test(cmd)) return "pi";
  return null;
}

/** Браузер и его семейство. Дети (рендереры, zygote, -contentproc) не в счёт: показываем сам браузер. */
function browserKind(cmd) {
  if (isBrowserChild(cmd)) return null;
  if (/playwright\/driver|run-driver/.test(cmd)) return null; // это драйвер, а не браузер
  if (/camoufox/i.test(cmd)) return "camoufox";
  // playwright — это семейство браузера, а не процесс playwright-mcp: у браузера есть свой профиль
  if (/playwright[_-]?(chromium|chrome|firefox|webkit)/i.test(cmd) || /playwright_[a-z]*dev_profile/i.test(cmd)) return "playwright";
  if (/(^|[\s/])(chrome|chromium|msedge)([\s"']|$)/i.test(cmd)) return "chrome";
  if (/(^|[\s/])firefox([\s]|$)/i.test(cmd)) return "firefox"; // чужой браузер: показываем как есть
  return null;
}

/** Ребёнок браузера (рендерер, zygote, сетевой или аудио-сервис): сам браузер уже показан отдельной строкой. */
function isBrowserChild(cmd) {
  return /-contentproc|--type=/.test(cmd);
}

/** Драйверы прогонов: чем станции водят браузер и что запускает сами прогоны. */
function driverKind(cmd) {
  if (/playwright\/driver|run-driver/.test(cmd)) return "драйвер playwright";
  if (/camoufox_worker/.test(cmd)) return "драйвер браузера camoufox";
  if (/(mcp_drive|soak_probe|cf_drive)\b/.test(cmd)) return "прогон camoufox";
  return null;
}

/** Тесты: bats и наши прогонщики наборов. */
function isTestRun(cmd) {
  return /(^|[\s/])bats([\s]|$)/.test(cmd) || /run_bats/.test(cmd);
}

/**
 * Проект по файлу приметы: запись нередко указывает на симлинк из ~/.agents (skills-ops → skills-hub,
 * wiki-station, stealth-browser), и настоящий хозяин виден только по реальному пути файла.
 */
function projectOfToken(token) {
  if (!token.includes("/")) return null;
  try {
    return projectByPath(realpathSync(token));
  } catch {
    return null;
  }
}

/** Проект-хозяин по пути в командной строке: длиннейшее совпадение с каталогом проекта из реестра. */
function projectByPath(cmd) {
  let best = null;
  for (const project of projects) {
    const marker = `${PROJECTS_ROOT}/${project.name}`;
    if (!cmd.includes(marker)) continue;
    if (!best || marker.length > best.length) best = project.name;
  }
  return best;
}

/**
 * Имя нашей записи, которое видно в командной строке: по нему находим проект-хозяина процесса.
 * Сначала смотрим на саму программу (первое слово), и только потом на аргументы: у camoufox-bin в
 * аргументах лежит временный профиль playwright, и по аргументам он бы «стал» записью playwright.
 */
function serverNamed(cmd) {
  const hit = (text) =>
    knownServers()
      .filter((name) => new RegExp(`(^|[\\s/])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([\\s/._-]|$)`, "i").test(text))
      .sort((a, b) => b.length - a.length)[0] ?? null;
  return hit(String(cmd).split(/\s+/)[0] ?? "") ?? hit(cmd);
}

/**
 * Проект записи: объявленный в реестре (expectMcp), иначе — каталог mcp-station.
 * Реестр знает хозяев тех серверов, что принадлежат станциям; остальные записи — из каталога станции MCP.
 */
function projectOfServer(name) {
  if (!name) return null;
  const declared = projects.find((project) => (project.expectMcp ?? []).includes(name));
  return declared ? declared.name : "mcp-station";
}

/** Кто ведёт процесс: ближайший по цепочке предков наш MCP-сервер или клиент-агент. */
function heldBy(startPid, index, matchers) {
  let current = startPid;
  const seen = new Set();
  for (let depth = 0; depth < 8 && current; depth += 1) {
    if (seen.has(current)) return null;
    seen.add(current);
    const row = index.get(current);
    if (!row) return null;
    const server = bestMatch(row.cmd, matchers);
    if (server) return { kind: "mcp", name: server.name };
    const client = clientOfProcess(row.cmd);
    if (client) return { kind: "client", name: client };
    current = row.ppid;
  }
  return null;
}

/** Что сказать про владельца строки: клиент, наш сервер — или ничего. */
function ownerText(owner) {
  if (!owner) return "";
  return owner.kind === "client" ? `клиент ${owner.name}` : `MCP ${owner.name}`;
}

const ROLE_ORDER = ["mcp", "browser", "driver", "test", "station", "agent"];
const ROLE_LABEL = { mcp: "MCP-сервер", browser: "браузер", driver: "прогон", test: "тест", station: "станция", agent: "клиент" };

/**
 * Строки `ps`: наши MCP-серверы, браузеры, драйверы прогонов, тесты, движки станций и клиенты.
 * Порядок разбора — от точного к общему: запись из конфига клиента, потом браузер, потом драйвер и т.д.
 * Ни свой процесс, ни рендереры браузеров в отчёт не попадают: это шум, а не ответ на «кто что держит».
 */
function classifyProcesses(processes) {
  const matchers = mcpMatchers();
  const index = new Map(processes.map((row) => [row.pid, row]));
  const rows = [];
  for (const entry of processes) {
    if (entry.pid === SELF_PID || isBrowserChild(entry.cmd)) continue;
    const cmd = entry.cmd;
    const matched = bestMatch(cmd, matchers);
    const browser = browserKind(cmd);
    const driver = driverKind(cmd);
    const byPath = projectByPath(cmd);
    const engine = byPath && /\/bin\/[\w.-]+\.(mjs|sh|ps1|cmd)\b/.test(cmd) ? byPath : null;
    let role;
    let what;
    let owner = null;
    if (matched) {
      role = "mcp";
      owner = heldBy(entry.ppid, index, matchers);
      what = `MCP ${matched.name}${owner && owner.name !== matched.name ? ` (${ownerText(owner)})` : ""}`;
    } else if (driver) {
      // драйвер проверяем раньше браузера: worker camoufox живёт в том же venv, что и сам браузер
      role = "driver";
      owner = heldBy(entry.pid, index, matchers);
      what = driver + (owner ? ` (${ownerText(owner)})` : "");
    } else if (browser) {
      role = "browser";
      owner = heldBy(entry.pid, index, matchers);
      what = `браузер ${browser}${owner ? ` (${ownerText(owner)})` : " (не из наших станций)"}`;
    } else if ((owner = heldBy(entry.pid, index, matchers))?.kind === "mcp") {
      // Процесс запущен нашим сервером, но приметы в команде нет (node-обёртка npx-пакета): это его часть.
      role = "mcp";
      what = `MCP ${owner.name} (часть сервера)`;
    } else if (isTestRun(cmd)) {
      role = "test";
      what = `тесты: ${firstLine(cmd)}`;
    } else if (engine) {
      role = "station";
      what = `движок станции: ${firstLine(cmd)}`;
    } else {
      const client = clientOfProcess(cmd);
      if (!client) continue;
      role = "agent";
      what = `клиент ${client}`;
    }
    // Проект: путь в командной строке точнее всего, дальше — реальный путь файла записи (симлинк из
    // ~/.agents ведёт в проект), потом — хозяин записи (объявлен реестром или это каталог mcp-station).
    const named = matched?.name ?? (owner?.kind === "mcp" ? owner.name : null) ?? serverNamed(cmd);
    const project = byPath
      ?? (matched ? projectOfToken(matched.token) : null)
      ?? projectOfServer(named)
      ?? (role === "agent" ? "cli-station" : role === "test" ? "command-center" : "—");
    rows.push({
      project,
      pid: entry.pid,
      role,
      what,
      // командную строку показываем там, где имя записи её не заменяет: у MCP-сервера она лишняя
      detail: role === "mcp" ? "" : firstLine(cmd).slice(0, 120),
      started: Number.isFinite(entry.started) ? new Date(entry.started).toISOString() : null,
      since: Number.isFinite(entry.started) ? timeText(entry.started) : "?",
      cmd: firstLine(cmd),
    });
  }
  rows.sort((a, b) => (ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role)) || (String(a.started).localeCompare(String(b.started))) || a.pid - b.pid);
  return rows;
}

/** `center ps`: кто что держит прямо сейчас. Центр только читает: ни серверов, ни браузеров он не поднимает. */
function cmdPs(asJson) {
  const snapshot = processSnapshot();
  const lock = lockState();
  const rows = classifyProcesses(snapshot.processes);
  if (asJson) {
    process.stdout.write(`${JSON.stringify({
      ok: true,
      platform: PLATFORM,
      source: snapshot.source,
      ...(snapshot.note ? { note: snapshot.note } : {}),
      processes: rows,
      lock: lockReport(lock),
    }, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(`процессы (${PLATFORM}, источник: ${snapshot.source}):\n`);
  if (snapshot.note) process.stdout.write(`  ${snapshot.note}\n`);
  if (rows.length === 0) {
    process.stdout.write("  наших процессов не видно\n");
  } else {
    process.stdout.write(`  ${"проект".padEnd(20)} pid      старт            что\n`);
    for (const row of rows) {
      const tail = row.detail ? ` — ${row.detail}` : "";
      process.stdout.write(`  ${row.project.padEnd(20)} ${String(row.pid).padEnd(8)} ${row.since.padEnd(16)} ${row.what}${tail}\n`);
    }
    const counts = ROLE_ORDER.filter((role) => rows.some((row) => row.role === role)).map((role) => `${ROLE_LABEL[role]} ${rows.filter((row) => row.role === role).length}`);
    process.stdout.write(`  всего: ${rows.length} (${counts.join(", ")})\n`);
  }
  process.stdout.write(`\n${lockLine(lock)}\n`);
  return 0;
}

/** Где лежат логи проекта: файлы в рантайме (state и cache по имени проекта) и подкаталог logs. */
function projectLogSources(project) {
  const roots = [join(HOME, ".local/state", project.name), join(HOME, ".cache", project.name)];
  const sources = [];
  for (const root of roots) {
    for (const dir of [root, join(root, "logs")]) {
      if (!existsSync(dir)) continue;
      for (const file of readdirSync(dir)) {
        if (!file.endsWith(".log")) continue;
        const path = join(dir, file);
        try {
          sources.push({ path, modified: statSync(path).mtimeMs });
        } catch {
          // файл исчез между чтениями: его в списке просто нет
        }
      }
    }
  }
  sources.sort((a, b) => b.modified - a.modified);
  return { sources: sources.slice(0, 3), roots: roots.filter((root) => existsSync(root)) };
}

/** Юнит пользователя с именем проекта: логи юнита живут в журнале, а не в файле. */
function projectUnit(name) {
  const dir = join(HOME, ".config/systemd/user");
  if (!existsSync(dir)) return null;
  return readdirSync(dir).filter((file) => file.endsWith(".service") && file.startsWith(name)).sort()[0] ?? null;
}

/**
 * `center logs <проект> [--tail N]`: где лежат логи проекта и их хвост. Своих логов у станции может не
 * быть вовсе — тогда центр говорит это прямо и подсказывает, где смотреть (журнал юнита, состояние
 * станции, вывод на экран), а не показывает пустоту вместо ответа.
 */
function cmdLogs(name, tail, asJson) {
  const project = projects.find((item) => item.name === name);
  if (!project) throw new Error(`в реестре нет ${name} (есть: ${projects.map((p) => p.name).join(", ")})`);
  const lines = Number.isInteger(tail) && tail > 0 ? tail : LOG_TAIL;
  const found = projectLogSources(project);
  const unit = projectUnit(project.name);
  const hints = [];
  if (unit) hints.push(`журнал юнита: journalctl --user -u ${unit} -n ${lines}`);
  for (const root of found.roots) hints.push(`рантайм станции: ${tildify(root)} (файлов .log там нет)`);
  if (hints.length === 0) {
    hints.push(`файловых логов нет вовсе: вывод идёт на экран — повтори команду проекта (center run ${project.name} …)`);
  }
  const sources = found.sources.map((source) => {
    const text = readFileSync(source.path, "utf8").replace(/\n$/, "");
    return { path: source.path, modified: new Date(source.modified).toISOString(), tail: text ? text.split("\n").slice(-lines) : [] };
  });

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ ok: true, project: project.name, sources, hint: hints }, null, 2)}\n`);
    return 0;
  }
  if (sources.length === 0) {
    process.stdout.write(`логов нет: ${project.name} своих логов не пишет — смотри:\n`);
    for (const hint of hints) process.stdout.write(`  ${hint}\n`);
    return 0;
  }
  process.stdout.write(`логи ${project.name} (хвост по ${lines} строк):\n`);
  for (const source of sources) {
    process.stdout.write(`\n${tildify(source.path)} (изменён ${timeText(Date.parse(source.modified))})\n`);
    for (const line of source.tail) process.stdout.write(`  ${line}\n`);
  }
  return 0;
}

/** Запущенные клиенты и их конфиги: конфиг новее запуска — клиент держит старое представление о записях. */
function clientSessions() {
  const snapshot = processSnapshot();
  return mcpClients().map((client) => {
    const running = snapshot.processes.filter((row) => row.pid !== SELF_PID && clientOfProcess(row.cmd) === client.client);
    const oldest = running.filter((row) => Number.isFinite(row.started)).sort((a, b) => a.started - b.started)[0] ?? null;
    return { client: client.client, file: client.file, running, oldest };
  });
}

/**
 * «Зарегистрирован ≠ видно в сессии»: конфиг клиента новее запуска самого клиента — значит клиент читал
 * его до правки и новых тулов в текущей сессии не увидит. Процесса клиента нет — судить не о чем (null),
 * есть и он старше правки — «свежо» (false).
 */
function sessionStale(client) {
  if (!existsSync(client.file) || !client.oldest) return null;
  try {
    const modified = statSync(client.file).mtimeMs;
    if (modified <= client.oldest.started) return false;
    return { pid: client.oldest.pid, since: timeText(client.oldest.started), modified: timeText(modified) };
  } catch {
    return null;
  }
}

/** Строка про устаревшую сессию клиента — одна и та же в verify центра и в verify станции. */
const STALE_HINT = "тулы появятся после перезапуска (opencode2 service restart / новый сеанс omp, pi)";

function cmdLinks() {
  process.stdout.write("связи:\n\n");
  for (const project of projects) {
    const out = project.activate ? `→ активируется: ${project.run} ${project.activate.join(" ")}` : "";
    process.stdout.write(`${project.name.padEnd(20)} ${project.what}\n`);
    for (const { link, into } of project.expectLinks ?? []) {
      process.stdout.write(`${"".padEnd(20)}   ссылка: ${link} → ${into}\n`);
    }
    for (const server of project.expectMcp ?? []) {
      process.stdout.write(`${"".padEnd(20)}   MCP: ${server} у клиентов (проверяет doctor, ставит mcp-station)\n`);
    }
    if (out) process.stdout.write(`${"".padEnd(20)}   ${out}\n`);
  }
  process.stdout.write("\nцепочка активации: cli-station → skills-hub/skills-station → spec-station → mcp-station → memory-station/wiki-station → prompt-station (personas) → sysprompt\n");
  return 0;
}

function cmdRun(name, args) {
  const project = projects.find((item) => item.name === name);
  if (!project) throw new Error(`в реестре нет ${name} (есть: ${projects.map((p) => p.name).join(", ")})`);
  // Чужая ОС — не поломка диска: говорим прямо и не ищем точку входа, которой тут и не должно быть.
  if (!platformSupported(project)) {
    process.stdout.write(`${name}: ${unsupportedNote(project)}\n`);
    return 0;
  }
  const runner = runnerFor(project);
  if (!runner) throw new Error(`у ${name} нет команды запуска в реестре`);
  process.stderr.write(`center: ${runner.join(" ")} ${args.join(" ")}\n`);
  const result = run([...runner, ...args]);
  process.stdout.write(result.out ? `${result.out}\n` : "");
  return result.code === 0 ? 0 : 1;
}

/** Сводка устаревшего: центр не проверяет сам, а зовёт то, что объявлено у проектов (поле outdated). */
function cmdOutdated(asJson) {
  const rows = projects.map((project) => {
    const status = statusUpdate(project);
    return { name: project.name, update: status.command, status: status.status, detail: status.detail, label: status.label };
  });
  const failed = rows.filter((row) => row.label === "сверка не удалась");
  if (asJson) {
    const payload = rows.map(({ name, update, status, detail }) => ({ name, update, status, detail }));
    process.stdout.write(`${JSON.stringify({ ok: failed.length === 0, projects: payload }, null, 2)}\n`);
    return failed.length === 0 ? 0 : 1;
  }

  process.stdout.write(`сверка обновлений: команды у проектов свои, центр только зовёт и сводит\n\n`);
  printRows(rows, 20);
  const count = (label) => rows.filter((row) => row.label === label).length;
  process.stdout.write(`\nитог: обновить ${count("обновить")}, на месте ${count("свежо")}, без сверки ${count("без сверки")}, не обновляется ${count("не обновляется")}${failed.length ? `, сверка не удалась ${failed.length}` : ""}\n`);
  return failed.length === 0 ? 0 : 1;
}

/** Печать строк «имя — метка — почему» одинаково у outdated и update. */
function printRows(rows, width) {
  for (const row of rows) {
    process.stdout.write(`${row.name.padEnd(width)} ${(row.label ?? "").padEnd(18)} ${row.detail}\n`);
  }
}

/**
 * Обновление проектов их же командами. Центр не дублирует установку: берёт команду из реестра, зовёт
 * её и сводит результат. При --dry-run флаг «ничего не менять» получают только те, у кого он объявлен
 * в самой команде: у остальных центр ничего не запускает, а показывает строку плана.
 */
function cmdUpdate(names, flags) {
  const all = names.length === 0 || names[0] === "all";
  if (!all) {
    const unknown = names.filter((name) => !projects.some((project) => project.name === name));
    if (unknown.length) throw new Error(`в реестре нет ${unknown.join(", ")} (есть: ${projects.map((p) => p.name).join(", ")})`);
  }
  const target = all ? projects : projects.filter((project) => names.includes(project.name));
  const rows = [];
  let failed = 0;
  let ran = 0;
  if (!flags.json) {
    process.stdout.write(`обновление: ${flags.dryRun ? "план (командам уходит флаг «ничего не менять»)" : "выполняю команды из реестра"}\n\n`);
  }

  for (const project of target) {
    if (!platformSupported(project)) {
      rows.push({ name: project.name, command: "", status: "unsupported", code: null, detail: unsupportedNote(project) });
      continue;
    }
    const command = updateCommand(project);
    if (!command) {
      rows.push({ name: project.name, command: "", status: "no-command", code: null, detail: unavailableNote(project) });
      continue;
    }
    if (flags.dryRun && !command.dryRun) {
      rows.push({ name: project.name, command: command.text, status: "plan", code: null, detail: "команда не объявила флаг «ничего не менять» — в плане только показана" });
      continue;
    }
    const argv = flags.dryRun ? [...command.argv, command.dryRun] : command.argv;
    const result = run(argv);
    ran += 1;
    const tail = firstLine(result.out.split("\n").filter(Boolean).slice(-1)[0] ?? "");
    const ok = result.code === 0;
    if (!ok && !flags.dryRun) failed += 1;
    rows.push({
      name: project.name,
      command: command.text,
      status: ok ? "ok" : "failed",
      code: result.code,
      detail: ok ? tail : `код ${result.code}: ${tail}`,
    });
  }

  if (!flags.json) printRows(rows.map((row) => ({ ...row, label: row.status })), 20);

  // Настоящее обновление меняет установленное — связи после него перепроверяем тем же doctor.
  let doctor = null;
  if (!flags.dryRun && ran > 0) {
    const report = doctorRun();
    doctor = report.code;
    if (report.code !== 0) failed += 1;
    if (!flags.json) process.stdout.write(`\nсвязи после обновления:\n${report.text}\n`);
  }

  if (flags.json) {
    process.stdout.write(`${JSON.stringify({ ok: failed === 0, dryRun: flags.dryRun, projects: rows, doctor }, null, 2)}\n`);
    return failed === 0 ? 0 : 1;
  }
  const skipped = rows.filter((row) => row.status === "no-command").length;
  const foreign = rows.filter((row) => row.status === "unsupported").length;
  process.stdout.write(`\n${flags.dryRun ? "план: ничего не запущено всерьёз" : "обновление прошло"}; звал ${ran} из ${target.length}${skipped ? `, нечем обновлять ${skipped}` : ""}${foreign ? `, не поддерживается на этой ОС ${foreign}` : ""}${failed ? `, проблем ${failed}` : ""}\n`);
  return failed === 0 ? 0 : 1;
}

/** Состояние проекта на диске одним снимком: какой коммит лежит и есть ли правки. */
function gitSnapshot(path) {
  if (!existsSync(join(path, ".git"))) return undefined;
  const commit = run(["git", "-C", path, "rev-parse", "--short", "HEAD"], 20_000);
  const dirty = run(["git", "-C", path, "status", "--short"], 20_000);
  return {
    commit: commit.code === 0 ? commit.out.trim() : null,
    dirty: dirty.code === 0 ? dirty.out.split("\n").filter(Boolean).length : null,
  };
}

/**
 * Версия набора: единственный источник — файл VERSION в корне диска, меняется осознанно по релизу.
 * Здесь видно, из чего версия складывается (снимок проектов) и по какому правилу её бампают.
 */
function cmdVersion(asJson) {
  const file = join(PROJECTS_ROOT, "VERSION");
  const version = existsSync(file) ? readFileSync(file, "utf8").trim() : "";
  const composition = projects
    .filter((project) => existsSync(projectPath(project)))
    .map((project) => ({ name: project.name, ...(gitSnapshot(projectPath(project)) ?? { commit: null, dirty: null }) }));
  const dirtied = composition.filter((row) => row.dirty).length;
  const ritual = ["center update", "center check", "правка VERSION", "center version"];

  if (asJson) {
    process.stdout.write(`${JSON.stringify({ version, source: file, policy: VERSION_POLICY, projects: composition, ritual }, null, 2)}\n`);
    return version ? 0 : 1;
  }

  process.stdout.write(`версия набора: ${version || "НЕТ (файла VERSION нет)"}\n`);
  process.stdout.write(`источник: ${file} — единственный источник, версия меняется руками по релизу\n`);
  process.stdout.write(`правило бампа: patch — ${VERSION_POLICY.patch}; minor — ${VERSION_POLICY.minor}; major — ${VERSION_POLICY.major}\n`);
  process.stdout.write(`\nиз чего складывается (состояние проектов на диске):\n`);
  for (const row of composition) {
    const git = row.commit ? `${row.commit}  ${row.dirty ? `правок ${row.dirty}` : "чисто"}` : "не git-репозиторий";
    process.stdout.write(`  ${row.name.padEnd(20)} ${git}\n`);
  }
  process.stdout.write(`\nпроектов: ${composition.length}, с несохранёнными правками: ${dirtied}\n`);
  process.stdout.write(`ритуал релиза:\n`);
  process.stdout.write(`  1. правки в станциях — их собственные тесты зелёные (bats станции)\n`);
  process.stdout.write(`  2. center update    — догнать установленное до диска (reconcile, при нужде --prune)\n`);
  process.stdout.write(`  3. center check     — связи и сквозной прогон\n`);
  process.stdout.write(`  4. правка VERSION   — осознанно: patch/minor/major по правилу выше, автоинкремента нет\n`);
  process.stdout.write(`  5. center version   — сверить состав и версию, дальше коммит/тег\n`);
  return version ? 0 : 1;
}

function cmdActivate(names, dryRun) {
  const target = names.length === 0 || names[0] === "all" ? projects.filter((p) => p.activate) : projects.filter((p) => names.includes(p.name));
  if (target.length === 0) throw new Error("нечего активировать — проверь имена");
  let failed = 0;
  for (const project of target) {
    if (!platformSupported(project)) {
      process.stdout.write(`${project.name.padEnd(20)} ${unsupportedNote(project)}\n`);
      continue;
    }
    if (!project.activate) {
      process.stdout.write(`${project.name.padEnd(20)} активировать нечего${project.note ? ` (${project.note})` : ""}\n`);
      continue;
    }
    const activateFile = activateFileOf(project);
    const runner = activateFile
      ? scriptRunner(join(projectPath(project), activateFile))
      : runnerFor(project);
    if (!runner) {
      process.stdout.write(`${project.name.padEnd(20)} нет команды запуска\n`);
      continue;
    }
    const wantsDryRun = project.dryRunFlag !== "none";
    const argv = [...runner, ...project.activate];
    if (dryRun && wantsDryRun) argv.push(runner[0] === "pwsh" ? "-WhatIf" : "--dry-run");
    const note = dryRun && !wantsDryRun ? "   (этот скрипт dry-run не умеет — в плане только показан)" : "";
    process.stdout.write(`${project.name.padEnd(20)} ${argv.slice(1).join(" ")}${note}\n`);
    if (dryRun) continue;
    const result = run(argv);
    if (result.code !== 0) {
      failed += 1;
      process.stdout.write(`${"".padEnd(20)} не вышло (код ${result.code}): ${result.out.split("\n").slice(-2).join(" / ")}\n`);
    }
  }
  process.stdout.write(dryRun ? "\n(dry-run: ничего не запущено)\n" : failed === 0 ? "\nактивация прошла\n" : `\nактивация: ошибок ${failed}\n`);
  return failed === 0 ? 0 : 1;
}

function cmdDocs(topic, asPath) {
  const dir = join(ROOT, "docs");
  if (!existsSync(dir)) throw new Error("нет каталога docs");
  const files = readdirSync(dir).filter((file) => file.endsWith(".md")).sort();
  if (!topic) {
    const index = join(dir, "README.md");
    process.stdout.write(existsSync(index) ? readFileSync(index, "utf8") : files.map((f) => `${f}\n`).join(""));
    process.stdout.write(`\nфайлы: ${files.join(", ")}\n`);
    return 0;
  }
  const wanted = files.find((file) => file === `${topic}` || file === `${topic}.md` || file.startsWith(topic));
  if (!wanted) {
    process.stderr.write(`нет темы ${topic}. Есть: ${files.map((f) => f.replace(/\.md$/, "")).join(", ")}\n`);
    return 1;
  }
  const path = join(dir, wanted);
  process.stdout.write(asPath ? `${path}\n` : readFileSync(path, "utf8"));
  return 0;
}

/** Одна команда «поставить начисто»: сначала полный снос, потом установка по шагам. */
function cmdFresh(flags) {
  const persona = flags.persona || "duck";
  const cleanupArgs = ["clean-all", "--yes", ...(flags.deep ? ["--deep"] : [])];
  const steps = [
    { label: "снос прежнего", argv: ["bash", join(PROJECTS_ROOT, "cleanup-station/bin/cleanup.sh"), ...cleanupArgs] },
    { label: "агенты", argv: ["bash", join(PROJECTS_ROOT, "cli-station/bin/cli-station.sh"), "install"] },
    { label: "симлинки хаба", argv: ["bash", join(PROJECTS_ROOT, "skills-hub/contrib/install-links.sh")] },
    { label: "скиллы", argv: ["bash", join(PROJECTS_ROOT, "skills-station/bin/skills-station.sh"), "install", "all"] },
    { label: "спек-режим", argv: ["bash", join(PROJECTS_ROOT, "spec-station/bin/spec-station.sh"), "install"] },
    { label: "плагины pi", argv: ["bash", join(PROJECTS_ROOT, "pi-plugins-station/bin/pi-plugins-station.sh"), "install", "all"] },
    { label: "MCP", argv: ["bash", join(PROJECTS_ROOT, "mcp-station/bin/mcp-station.sh"), "install"] },
    { label: `персона ${persona}`, argv: ["bash", join(PROJECTS_ROOT, "prompt-station/bin/prompt-station.sh"), "flash", persona] },
    { label: "смена персоны на ходу", argv: ["bash", join(PROJECTS_ROOT, "prompt-station/bin/prompt-station.sh"), "install-ext"] },
    { label: "/prompt", argv: ["bash", join(PROJECTS_ROOT, "sysprompt/install.sh"), "all"] },
    { label: "free-модели opencode", argv: ["bash", join(PROJECTS_ROOT, "omp-zen-free/install.sh")] },
    { label: "скилл переезда", argv: ["bash", join(PROJECTS_ROOT, "fedora-windows-look/install.sh")] },
    { label: "часовая автопроверка", argv: ["bash", join(PROJECTS_ROOT, "skills-hub/contrib/install-units.sh")] },
  ];

  process.stdout.write(`режим: ${flags.yes ? "выполняю" : "план"}${flags.deep ? " (снос с состоянием и логинами)" : ""}\n\n`);
  if (!flags.yes) {
    process.stdout.write(`0. снос: cleanup-station ${cleanupArgs.join(" ")}\n`);
    steps.slice(1).forEach((step, index) => process.stdout.write(`${index + 1}. ${step.label}\n`));
    process.stdout.write(`${steps.length}. проверка: MCP отвечают (живой хендшейк; шаг долгий — спавнит настоящие серверы,\n`);
    process.stdout.write(`${"".padEnd(3)}часть поднимает браузер; таймаут ${VERIFY_TIMEOUT} с, быстрее — center verify --exclude playwright,chrome-devtools,stealth-browser)\n`);
    process.stdout.write(`\nMCP: шаг ставит только серверы БЕЗ ключей (tier=core, 8 штук).\n`);
    process.stdout.write(`серверы с ключами (exa, firecrawl, jev, lazyweb, serper, tavily) — после импорта ключей:\n`);
    process.stdout.write(`  mcp-station/bin/keys.sh import        # строки VAR=значение со stdin\n`);
    process.stdout.write(`  mcp-station/bin/mcp-station.sh install --profile keyed\n`);
    process.stdout.write(`\nдальше вручную: логины провайдеров,\n`);
    process.stdout.write(`перезапуск клиентов (opencode2 service restart, новый сеанс omp/pi), затем center check\n`);
    process.stdout.write(`\nзапустить всерьёз: center fresh --yes\n`);
    return 0;
  }

  for (const [index, step] of steps.entries()) {
    process.stdout.write(`\n[${index + 1}/${steps.length}] ${step.label}\n`);
    const result = run(step.argv);
    const tail = result.out.split("\n").filter(Boolean).slice(-3);
    for (const line of tail) process.stdout.write(`    ${line}\n`);
    if (result.code !== 0) {
      process.stderr.write(`center: шаг «${step.label}» упал (код ${result.code}) — дальше не иду, починить и повторить\n`);
      return 1;
    }
  }

  process.stdout.write("\nпроверка:\n");
  const doctor = run(["bash", join(ROOT, "bin/center.sh"), "doctor"]);
  process.stdout.write(`${doctor.out.split("\n").slice(-2).join("\n")}\n`);
  // шаг долгий и не бесплатный: он поднимает настоящие серверы — говорим об этом до запуска, а не после
  process.stdout.write(`\nMCP отвечают: спавню настоящие серверы (часть поднимает браузер), таймаут ${VERIFY_TIMEOUT} с — это не быстро\n`);
  const verify = run(["bash", join(ROOT, "bin/center.sh"), "verify", "--timeout", String(VERIFY_TIMEOUT)]);
  process.stdout.write(`${verify.out}\n`);
  process.stdout.write(`MCP поставлены только серверы без ключей (tier=core). Серверы с ключами — сам, когда будут ключи:\n`);
  process.stdout.write(`  mcp-station/bin/keys.sh import   →   mcp-station/bin/mcp-station.sh install --profile keyed\n`);
  process.stdout.write(`\nосталось руками: логины провайдеров,\n`);
  process.stdout.write(`перезапуск клиентов (opencode2 service restart, новый сеанс omp/pi)\n`);
  return doctor.code === 0 && verify.code === 0 ? 0 : 1;
}

function cmdPrereqs() {
  // optional — нужен только части сценариев (обёртки под Windows): показываем справочно и не блокируем
  // установку. pwsh на linux/macOS не нужен вовсе, а на Windows хватает встроенного PowerShell 5.1.
  const tools = {
    node: { why: "нужен всему: движки станций и MCP-серверы", hint: "fedora: dnf install nodejs | macos: brew install node | windows: winget install OpenJS.NodeJS" },
    npm: { why: "ставит pi и opencode (opencode2)", hint: "идёт в поставке node" },
    bun: { why: "альтернатива npm и способ поставить omp", hint: "curl -fsSL https://bun.sh/install | bash" },
    git: { why: "клонировать репозитории с диска и обновлять скиллы", hint: "dnf/brew/winget install git" },
    gh: { why: "источник github в хабе скиллов", hint: "dnf install gh | brew install gh | winget install GitHub.cli" },
    jq: { why: "адаптеры хаба разбирают ответы маркетов", hint: "dnf install jq | brew install jq | winget install jqlang.jq" },
    bats: { why: "наборы тестов всех станций", hint: "dnf install bats | brew install bats-core" },
    shellcheck: { why: "линт скриптов", hint: "dnf install ShellCheck | brew install shellcheck" },
    curl: { why: "скрипты установки вендоров и запросы к маркетам", hint: "обычно уже есть" },
    pwsh: {
      why: "обёртки под Windows (PowerShell 5.1 уже есть в самой Windows)",
      hint: "не требуется: на Windows хватает встроенного PowerShell 5.1, на linux/macOS обёртки не нужны",
      optional: true,
    },
  };
  let missing = 0;
  process.stdout.write(`платформа: ${PLATFORM}\n\n`);
  for (const [tool, spec] of Object.entries(tools)) {
    const found = run(["sh", "-c", `command -v ${tool}`], 15_000);
    const ok = found.code === 0 && found.out.length > 0;
    if (ok) {
      process.stdout.write(`ok   ${tool.padEnd(12)} ${found.out.split("\n")[0]}\n`);
      continue;
    }
    if (spec.optional) {
      process.stdout.write(`—    ${tool.padEnd(12)} ${spec.why}\n`);
      process.stdout.write(`${"".padEnd(17)}${spec.hint}\n`);
      continue;
    }
    missing += 1;
    process.stdout.write(`НЕТ  ${tool.padEnd(12)} ${spec.why}\n`);
    process.stdout.write(`${"".padEnd(17)}поставить: ${spec.hint}\n`);
  }
  process.stdout.write(`\n${missing === 0 ? "предпосылки на месте" : `не хватает: ${missing} — поставь их до станций`}\n`);
  return missing === 0 ? 0 : 1;
}

function cmdBootstrap(dryRun) {
  const steps = [
    ["0", "prereqs", ["node", "npm", "bun", "git", "gh", "jq", "bats", "curl"], "проверить предпосылки (node обязателен: на нём движки станций)"],
    ["1", "cli-station", ["install"], "поставить агентов: omp, pi, opencode (opencode2)"],
    ["2", "skills-hub", [], "создать симлинки хаба: команда skills-manager и скилл skills-ops"],
    ["3", "skills-station", ["install", "all"], "разложить коллекцию скиллов в ~/.agents/skills"],
    ["4", "spec-station", ["install"], "разложить спек-режим: скилл spec-mode и команды /spec* в клиентов"],
    ["5", "pi-plugins-station", ["install", "all"], "поставить сторонние плагины pi из каталога станции"],
    ["6", "mcp-station", ["install"], "зарегистрировать MCP-серверы БЕЗ ключей (tier=core: basic-memory, camoufox, chrome-devtools, inspo, playwright, skills-hub, stealth-browser, wiki)"],
    ["7", "mcp-station", ["keys"], "ключи сервисов в один файл секретов (на диске не лежит), затем серверы с ключами: mcp-station install --profile keyed"],
    ["8", "prompt-station", ["flash", "duck"], "прошить базовую персону"],
    ["9", "prompt-station", ["install-ext"], "поставить смену персоны на ходу и /prompt-расширения"],
    ["10", "sysprompt", ["all"], "поставить команду /prompt в opencode, omp и pi"],
    ["11", "omp-zen-free", [], "снять 403 бесплатного тарифа OpenCode Go/Zen в omp/pi (расширение; ключи добавляются в клиентах)"],
    ["12", "fedora-windows-look", [], "подключить скилл переезда (Linux-хост, только симлинки)"],
    ["13", "skills-hub", ["install-units"], "включить часовую автопроверку диска (systemd user)"],
    ["14", "—", ["verify"], "проверить, что MCP реально отвечают во всех трёх средах (живой хендшейк; спавнит настоящие серверы, часть поднимает браузер — это долго, таймаут 20 с)"],
    ["15", "—", ["check"], "финальная проверка: center doctor и сквозной прогон тестов"],
  ];
  const manual = [
    "если ставишь начисто: сначала `cleanup-station clean-all --yes` (см. docs/02-cleanup.md)",
    "логины провайдеров: omp/pi/opencode спрашивают их сами (`/login`, `opencode2` — по своему); серверы с ключами (exa/firecrawl/jev/lazyweb/serper/tavily) ставятся отдельно: keys.sh import → mcp-station install --profile keyed",
    "первый запуск клиентов: opencode2 service restart, новый сеанс omp/pi (расширения читаются на старте)",
    "проверка на живой сессии: /persona (список персон), /prompt <текст>, center doctor",
    "fedora-windows-look: применяется по SKILL.md шагами, preflight.sh первым",
    "free-модели OpenCode Go/Zen: расширение omp-zen-free уже стоит — ключ добавь в клиенте (/login в omp, ~/.pi/agent/auth.json у pi)",
  ];
  process.stdout.write("план установки с нуля:\n\n");
  for (const [number, name, args, what] of steps) {
    process.stdout.write(`${number}. ${name.padEnd(16)} ${what}\n`);
    if (name === "—") {
      process.stdout.write(`   команда: center ${args[0]}${args[0] === "verify" ? ` --timeout ${VERIFY_TIMEOUT}` : ""}\n`);
      continue;
    }
    if (name === "prereqs") {
      process.stdout.write(`   команда: center prereqs   (что не найдено — поставить по подсказкам)\n`);
      continue;
    }
    if (name === "mcp-station" && args[0] === "keys") {
      process.stdout.write(`   команда: mcp-station/bin/keys.sh import   (строки VAR=значение со stdin)\n`);
      continue;
    }
    if (name === "skills-hub" && args[0] === "install-units") {
      process.stdout.write(`   команда: skills-hub/contrib/install-units.sh && systemctl --user enable --now skills-hub-check.timer\n`);
      continue;
    }
    const project = projects.find((item) => item.name === name);
    const activateFile = project ? activateFileOf(project) : undefined;
    if (activateFile) {
      process.stdout.write(`   команда: ${scriptRunner(activateFile)[0]} ${name}/${activateFile} ${args.join(" ")}   (идемпотентно, есть --dry-run)\n`);
      continue;
    }
    const runner = project ? runnerFor(project) : undefined;
    process.stdout.write(`   команда: center run ${name} ${args.join(" ")}${runner ? `   (${runner[0]} ${project.run})` : ""}\n`);
  }
  process.stdout.write(`\nостаётся руками:\n`);
  for (const line of manual) process.stdout.write(`  · ${line}\n`);
  process.stdout.write(`\nподробности по каждому шагу — agent-bundle/harness/*.md\n`);
  if (!dryRun) process.stdout.write("(шаги не выполняются автоматически: сначала прочитай план, потом гоняй по одному)\n");
  return 0;
}

/**
 * Чем запускается файл-скрипт: разбираем по расширению, а не по платформе, — .ps1 зовётся pwsh,
 * .mjs — node, остальное — bash. Так у каждого шага на Windows может быть своя обёртка рядом.
 */
function scriptRunner(path) {
  if (path.endsWith(".ps1")) return ["pwsh", "-NoProfile", "-File", path];
  if (path.endsWith(".mjs")) return ["node", path];
  return ["bash", path];
}

/** Файл активации проекта: на Windows — своя обёртка (activateFileWindows), если она объявлена. */
function activateFileOf(project) {
  return PLATFORM === "win32" ? project.activateFileWindows ?? project.activateFile : project.activateFile;
}

/** Путь файла станции так, как его называет человек: от каталога центра. */
function shownPath(path) {
  return path.startsWith(`${ROOT}/`) ? path.slice(ROOT.length + 1) : path;
}

/**
 * Гейт доков внутри сквозной проверки: `bin/docs-check.sh` (на Windows — `bin/docs-check.ps1`, обёртка
 * того же движка) сверяет числа и списки в README/docs с фактом. Вызов мягкий — файла нет, и шаг
 * просто пропускается; но если файл есть и расходится с фактом, сквозная проверка не зелёная: иначе
 * гейт ничего не гейтит. CENTER_DOCS_CHECK — хук для тестов (подменить гейт своим скриптом).
 */
function docsCheckRun() {
  // На Windows гейт зовётся своей обёрткой (она идёт в тот же движок), иначе — bash-версией.
  const path = process.env.CENTER_DOCS_CHECK
    ? resolve(process.env.CENTER_DOCS_CHECK)
    : join(ROOT, PLATFORM === "win32" ? "bin/docs-check.ps1" : "bin/docs-check.sh");
  if (!existsSync(path)) return { present: false, code: 0, text: `гейта доков нет: ${shownPath(path)} не найден — шаг пропущен` };
  const runner = scriptRunner(path);
  const result = run(runner);
  if (result.code === -1 || result.code === 127) {
    return { present: true, code: 0, text: `гейт доков не запустить (${runner[0]} недоступен): ${firstLine(result.out)}` };
  }
  return { present: true, code: result.code, text: result.out || `${shownPath(path)}: без вывода (код ${result.code})` };
}

function cmdCheck() {
  const hubCheck = join(PROJECTS_ROOT, "skills-hub/contrib/skills-hub-check.sh");
  const hubCheckWindows = join(PROJECTS_ROOT, "skills-hub/contrib/skills-hub-check.ps1");
  const useWindows = PLATFORM === "win32" && existsSync(hubCheckWindows);
  const check = useWindows ? hubCheckWindows : hubCheck;
  if (!existsSync(check)) throw new Error("не нашёл сквозную проверку skills-hub/contrib/skills-hub-check.sh");
  const result = run(scriptRunner(check));
  process.stdout.write(`${result.out}\n`);
  const docs = docsCheckRun();
  const gate = process.env.CENTER_DOCS_CHECK
    ? shownPath(resolve(process.env.CENTER_DOCS_CHECK))
    : PLATFORM === "win32"
      ? "bin/docs-check.ps1"
      : "bin/docs-check.sh";
  process.stdout.write(`\nгейт доков (${gate}):\n${docs.text}\n`);
  return result.code === 0 && docs.code === 0 ? 0 : 1;
}

const argv = process.argv.slice(2);
const commands = new Set(["status", "ps", "logs", "doctor", "verify", "links", "run", "activate", "outdated", "update", "version", "bootstrap", "fresh", "prereqs", "check", "docs"]);
const flags = { dryRun: false, json: false, yes: false, deep: false, persona: null, timeout: null, client: null, exclude: null, tail: null };
let command = "status";
const positional = [];

for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (commands.has(arg) && i === 0) command = arg;
  else if (arg === "--dry-run") flags.dryRun = true;
  else if (arg === "--json") flags.json = true;
  else if (arg === "--yes") flags.yes = true;
  else if (arg === "--deep") flags.deep = true;
  else if (arg === "--persona") flags.persona = argv[++i];
  else if (arg === "--timeout") flags.timeout = argv[++i];
  else if (arg === "--client") flags.client = argv[++i];
  else if (arg === "--exclude") flags.exclude = argv[++i];
  else if (arg === "--tail") {
    flags.tail = Number(argv[++i]);
    if (!Number.isInteger(flags.tail) || flags.tail <= 0) {
      process.stderr.write("center: --tail принимает число строк (целое, ≥ 1)\n");
      process.exit(2);
    }
  }
  else if (arg === "-h" || arg === "--help") {
    usage();
    process.exit(0);
  } else if (arg.startsWith("-") && positional.length === 0) {
    process.stderr.write(`center: неизвестный флаг ${arg}\n`);
    process.exit(2);
  } else positional.push(arg);
}

try {
  let code = 0;
  if (command === "status") code = cmdStatus(flags.json);
  else if (command === "ps") code = cmdPs(flags.json);
  else if (command === "logs") {
    if (!positional[0]) throw new Error("нужно имя проекта: center logs mcp-station [--tail 20]");
    code = cmdLogs(positional[0], flags.tail, flags.json);
  } else if (command === "doctor") code = cmdDoctor();
  else if (command === "verify") code = cmdVerify({ ...flags, servers: positional });
  else if (command === "links") code = cmdLinks();
  else if (command === "run") {
    if (!positional[0]) throw new Error("нужно имя проекта: center run skills-hub search pdf");
    code = cmdRun(positional[0], positional.slice(1));
  } else if (command === "activate") code = cmdActivate(positional, flags.dryRun);
  else if (command === "outdated") code = cmdOutdated(flags.json);
  else if (command === "update") code = cmdUpdate(positional, flags);
  else if (command === "version") code = cmdVersion(flags.json);
  else if (command === "bootstrap") code = cmdBootstrap(flags.dryRun);
  else if (command === "fresh") code = cmdFresh(flags);
  else if (command === "docs") code = cmdDocs(positional[0], flags.json);
  else if (command === "prereqs") code = cmdPrereqs();
  else if (command === "check") code = cmdCheck();
  process.exit(code);
} catch (error) {
  process.stderr.write(`center: ${error.message}\n`);
  process.exit(1);
}
