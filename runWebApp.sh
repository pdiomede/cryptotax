#!/usr/bin/env bash
# Starts the cryptotax web app. Checks Node.js, pnpm and dependencies, frees
# the configured port when an older copy of this app still holds it, then
# runs the server. Port: PORT_NUMBER env var, then config.env, then 3000.

set -euo pipefail
unset CDPATH

DEFAULT_PORT=3000

info() { printf '==> %s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Usage: ./runWebApp.sh [--prod] [--help]

Starts the cryptotax web app on the port set by PORT_NUMBER
(environment variable, then config.env, default 3000).

Options:
  --prod    Build and run the production server (pnpm build, then pnpm start)
  --help    Show this help and exit

Without options it runs the development server (pnpm dev).
EOF
}

MODE=dev
for arg in "$@"; do
  case "$arg" in
    --prod) MODE=prod ;;
    -h | --help) usage; exit 0 ;;
    *) printf 'Error: unknown option: %s\n\n' "$arg" >&2; usage >&2; exit 2 ;;
  esac
done

# Physical path of a directory with its on-disk letter case. The bash builtin
# keeps the case as typed, which never matches what lsof reports on macOS.
physical_dir() {
  (cd "$1" 2>/dev/null && { /bin/pwd -P 2>/dev/null || pwd -P; })
}

# Project directory: the folder holding this script, following symlinks.
script_dir() {
  local src="${BASH_SOURCE[0]}" dir
  while [ -L "$src" ]; do
    dir="$(physical_dir "$(dirname "$src")")"
    src="$(readlink "$src")"
    case "$src" in /*) ;; *) src="$dir/$src" ;; esac
  done
  physical_dir "$(dirname "$src")"
}
PROJECT_DIR="$(script_dir)"
cd "$PROJECT_DIR"

CONFIG_FILE="$PROJECT_DIR/config.env"
EXAMPLE_FILE="$PROJECT_DIR/config.env.example"

# ---------------------------------------------------------------- config.env
if [ ! -f "$CONFIG_FILE" ]; then
  if [ -f "$EXAMPLE_FILE" ]; then
    cp "$EXAMPLE_FILE" "$CONFIG_FILE"
    warn "config.env was missing, so it was created from config.env.example."
  else
    warn "config.env and config.env.example are both missing."
  fi
  warn "Add your API keys (ETHERSCAN_API, ALCHEMY_ENDPOINT) to config.env, or reports will fail."
fi

# ---------------------------------------------------------------------- port
trim() {
  local s="$1"
  s="${s#"${s%%[![:space:]]*}"}"
  s="${s%"${s##*[![:space:]]}"}"
  printf '%s' "$s"
}

# Removes CR, a trailing comment, surrounding spaces and one pair of quotes.
clean_port() {
  local v
  v="$(printf '%s' "$1" | tr -d '\r')"
  v="${v%%#*}"
  v="$(trim "$v")"
  case "$v" in
    \"*\") v="${v#\"}"; v="${v%\"}" ;;
    \'*\') v="${v#\'}"; v="${v%\'}" ;;
  esac
  trim "$v"
}

# Raw PORT_NUMBER value from config.env (the last assignment wins).
config_port() {
  [ -f "$CONFIG_FILE" ] || return 0
  { grep -E '^[[:space:]]*PORT_NUMBER[[:space:]]*=' "$CONFIG_FILE" || true; } | tail -n 1 | sed -e 's/^[^=]*=//'
}

# Prints the port as a plain number, or fails when it is not 1..65535.
validate_port() {
  local v="$1" digits
  case "$v" in '' | *[!0-9]*) return 1 ;; esac
  digits="${v#"${v%%[!0]*}"}"
  [ -n "$digits" ] && [ "${#digits}" -le 5 ] || return 1
  ((10#$v >= 1 && 10#$v <= 65535)) || return 1
  printf '%s' "$((10#$v))"
}

PORT_SOURCE="the PORT_NUMBER environment variable"
PORT_VALUE="$(clean_port "${PORT_NUMBER:-}")"
if [ -z "$PORT_VALUE" ]; then
  PORT_SOURCE="config.env"
  PORT_VALUE="$(clean_port "$(config_port)")"
fi
if [ -z "$PORT_VALUE" ]; then
  PORT="$DEFAULT_PORT"
else
  PORT="$(validate_port "$PORT_VALUE")" ||
    die "Invalid PORT_NUMBER '$PORT_VALUE' in $PORT_SOURCE: use a whole number from 1 to 65535."
fi
export PORT_NUMBER="$PORT"

# -------------------------------------------------------------- dependencies
command -v lsof >/dev/null 2>&1 || die "lsof is required to check the port. Install it and try again."

if ! command -v node >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    info "Node.js not found: installing it with Homebrew"
    brew install node
    hash -r
  else
    die "Node.js 20 or newer is required. Install it from https://nodejs.org (or install Homebrew, then run: brew install node) and run this script again."
  fi
  command -v node >/dev/null 2>&1 || die "Node.js is installed but not on PATH. Open a new terminal and try again."
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')" ||
  die "Node.js is on PATH ($(command -v node)) but does not run. Fix or reinstall it and try again."
[ "$NODE_MAJOR" -ge 20 ] 2>/dev/null ||
  die "Node.js 20 or newer is required (found $(node -v)). Update Node.js and try again."

# A Corepack shim can exist without working (offline, signing-key errors), so
# check that pnpm actually runs rather than only that it is on PATH.
pnpm_works() { pnpm --version >/dev/null 2>&1; }

export COREPACK_ENABLE_DOWNLOAD_PROMPT=0
if ! pnpm_works; then
  info "pnpm is missing or does not run: enabling it with Corepack"
  corepack enable pnpm || true
  hash -r
  if ! pnpm_works; then
    info "Corepack could not provide a working pnpm: installing it with npm"
    corepack disable pnpm >/dev/null 2>&1 || true
    hash -r
    npm install -g pnpm || true
    hash -r
  fi
  pnpm_works || die "Could not install pnpm. Install it (https://pnpm.io/installation) and try again."
fi

if [ ! -d node_modules ] || [ pnpm-lock.yaml -nt node_modules/.modules.yaml ]; then
  info "Installing dependencies"
  pnpm install --frozen-lockfile
fi

# ----------------------------------------------------------------- port check
listening_pids() { lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null || true; }

# Physical working directory of a process (empty when unknown).
process_cwd() {
  local dir
  # UTF-8 locale: under C, lsof escapes non-ASCII bytes (Città -> Citt\xc3\xa0).
  dir="$(LC_ALL=en_US.UTF-8 lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1 || true)"
  [ -n "$dir" ] && [ -d "$dir" ] || return 0
  physical_dir "$dir" || true
}

process_parent() { ps -o ppid= -p "$1" 2>/dev/null | tr -d ' ' || true; }
process_name() { trim "$(ps -o ucomm= -p "$1" 2>/dev/null || true)"; }
process_command() { ps -o command= -p "$1" 2>/dev/null || true; }

# 0 when the process is this app's pnpm, scripts/next.mjs wrapper, or Next.js.
is_app_process() {
  local name cmd exe script _
  name="$(process_name "$1")"
  cmd="$(process_command "$1")"
  case "$name" in
    pnpm) return 0 ;;
    node) ;;
    *) return 1 ;;
  esac
  case "$cmd" in
    next-server* | *scripts/next.mjs* | */next/dist/bin/next | */next/dist/bin/next\ *) return 0 ;;
  esac
  read -r exe script _ <<<"$cmd" || true
  case "${script##*/}" in
    pnpm | pnpm.cjs | pnpm.js | pnpm.mjs) return 0 ;;
  esac
  return 1
}

# 0 when the process is a shell that only runs this app's start script.
is_app_shell() {
  case "$(process_name "$1")" in
    sh | bash | dash | zsh) ;;
    *) return 1 ;;
  esac
  case "$(process_command "$1")" in
    *scripts/next.mjs*) return 0 ;;
  esac
  return 1
}

# Prints the listener PID plus its ancestors that belong to this app.
app_process_tree() {
  local pid="$1" parent
  printf '%s\n' "$pid"
  while :; do
    parent="$(process_parent "$pid")"
    case "$parent" in '' | 0 | 1 | *[!0-9]*) break ;; esac
    [ "$(process_cwd "$parent")" = "$PROJECT_DIR" ] || break
    if is_app_process "$parent"; then
      printf '%s\n' "$parent"
    elif ! is_app_shell "$parent"; then
      break
    fi
    pid="$parent"
  done
}

wait_port_free() {
  local tries="$1"
  while [ "$tries" -gt 0 ]; do
    [ -z "$(listening_pids)" ] && return 0
    sleep 0.5
    tries=$((tries - 1))
  done
  [ -z "$(listening_pids)" ]
}

free_port() {
  local pids pid targets=""
  pids="$(listening_pids)"
  [ -n "$pids" ] || return 0
  for pid in $pids; do
    if [ "$(process_cwd "$pid")" = "$PROJECT_DIR" ] && is_app_process "$pid"; then
      targets="$targets $(app_process_tree "$pid" | tr '\n' ' ')"
    else
      printf 'Error: port %s is in use by another program:\n' "$PORT" >&2
      printf '  PID %s: %s\n' "$pid" "$(process_command "$pid")" >&2
      printf 'Stop that program, or set a different PORT_NUMBER in config.env (for example PORT_NUMBER=%s ./runWebApp.sh).\n' \
        "$((PORT == 65535 ? PORT - 1 : PORT + 1))" >&2
      exit 1
    fi
  done
  targets="$(trim "$targets")"
  info "Port $PORT is held by an earlier run of this app: stopping it (PIDs: $targets)"
  # CONT wakes a run suspended with Ctrl+Z so it can handle TERM and exit cleanly.
  # shellcheck disable=SC2086
  kill -TERM $targets 2>/dev/null || true
  # shellcheck disable=SC2086
  kill -CONT $targets 2>/dev/null || true
  wait_port_free 20 && return 0
  warn "The app did not stop within 10 seconds: forcing it to quit."
  # shellcheck disable=SC2086
  kill -KILL $targets 2>/dev/null || true
  wait_port_free 10 || die "Port $PORT is still busy. Stop the process using it and try again."
}

free_port

# -------------------------------------------------------------------- launch
URL="http://localhost:$PORT"
if [ "$MODE" = prod ]; then
  info "Building the production bundle"
  pnpm build
  info "Starting cryptotax (production) at $URL"
  exec pnpm start
fi
info "Starting cryptotax (development) at $URL"
exec pnpm dev
