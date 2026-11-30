#!/usr/bin/env bash
# Fails when source files look like they contain credentials.
# Prints only "file:line" and the rule name, never the matched text.
set -uo pipefail
cd "$(dirname "$0")/.."

status=0
EXCLUDE='(^|/)(package-lock\.json|Cargo\.lock)$|^src-tauri/gen/|^src-tauri/icons/'

scan() {
  local name="$1" pattern="$2" hits
  hits=$(git ls-files -z --cached --others --exclude-standard \
    | grep -zvE "$EXCLUDE" \
    | xargs -0 grep -InEi "$pattern" 2>/dev/null \
    | cut -d: -f1,2 || true)
  if [[ -n "$hits" ]]; then
    echo "possible $name:"
    echo "$hits" | sed 's/^/  /'
    status=1
  fi
}

scan "private key" '-----BEGIN [A-Z ]*PRIVATE KEY-----'
scan "AWS access key" 'AKIA[0-9A-Z]{16}'
scan "GitHub token" 'gh[pousr]_[A-Za-z0-9]{30,}'
scan "Slack token" 'xox[abprs]-[A-Za-z0-9-]{10,}'
scan "hard-coded credential" "(token|secret|passw(or)?d|api[_-]?key)[\"']?[[:space:]]*[:=][[:space:]]*[\"'][^\"'[:space:]]{16,}[\"']"

# Files that must never be committed.
forbidden=$(git ls-files --cached | grep -E '(^|/)\.env($|\.)|\.sqlite(-shm|-wal)?$|\.pem$|\.p12$' | grep -v '\.env\.example$' || true)
if [[ -n "$forbidden" ]]; then
  echo "files that must not be tracked:"
  echo "$forbidden" | sed 's/^/  /'
  status=1
fi

if [[ $status -eq 0 ]]; then
  echo "No secrets found."
fi
exit $status
