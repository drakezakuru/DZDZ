#!/usr/bin/env bash
# Установка агента на новой машине: проверяет предпосылки и ставит всё через центр.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CENTER="$HERE/command-center/bin/center.sh"

printf '== предпосылки\n'
"$CENTER" prereqs || {
  printf '\nпоставь то, чего не хватает (в первую очередь node), и запусти снова.\n' >&2
  exit 1
}

printf '\n== установка\n'
"$CENTER" fresh --yes

printf '\n== готово. дальше: логины провайдеров и ключи сервисов (см. README.md)\n'
