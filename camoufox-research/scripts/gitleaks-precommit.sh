#!/usr/bin/env bash
# DZDZ

# gitleaks pre-commit обёртка (28.08): если gitleaks установлен —
# сканирует staged; нет — честный пропуск (CI gitleaks догонит).
# Не роняет коммит отсутствием бинарника (двухслойная оборона, но
# не блокер локальной разработки).

# rc сканера ПРОБРАСЫВАЕТСЯ (exec): раньше ниже стоял безусловный `exit 0`,
# из-за чего guard-all.sh физически не мог остановить коммит (аудит 21.09).
if command -v gitleaks >/dev/null 2>&1; then
  exec gitleaks protect --staged --verbose
fi
echo "gitleaks не установлен локально — секрет-скан сделает CI (gitleaks.yml)"
exit 0
