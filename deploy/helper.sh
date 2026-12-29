#!/usr/bin/env bash
# Shows the coding agents of another machine in SparkCode: installs the helper there, or brings it up to date.
# Run on the SparkMan host, as the user SparkMan runs as:
#   pnpm hosts:add <ssh target> [--id <id>] [--name <name>] [--user <account>]
#     <ssh target>  as for ssh: a Host of ~/.ssh/config or user@host. It has to work without a password
#     --id          for addresses; without it, the name of the target
#     --name        on the page; without it, the machine's own name
#     --user        whose agents and logins; root unless said otherwise. An update leaves it as it is
# The machine needs Node.js 22+, and sudo without a password unless ssh comes in as root.
set -euo pipefail
cd "$(dirname "$0")/.."
say() { printf '\033[1;32m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31m!!\033[0m %s\n' "$*" >&2; exit 1; }

TARGET="${1:-}"; [ -n "$TARGET" ] && [ "${TARGET#-}" = "$TARGET" ] || fail "Usage: pnpm hosts:add <ssh target> [--id <id>] [--name <name>] [--user <account>]"
shift
ID="${TARGET##*@}"; ID="${ID%%.*}"; NAME=""; ACCOUNT=""
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || fail "$1 needs a value"
  case "$1" in
    --id) ID="$2" ;;
    --name) NAME="$2" ;;
    --user) ACCOUNT="$2" ;;
    *) fail "Unknown option $1" ;;
  esac
  shift 2
done
[[ "$ID" =~ ^[A-Za-z0-9][A-Za-z0-9-]{0,39}$ ]] || fail "The id $ID may have letters, digits and dashes: choose one with --id"
[[ -z "$ACCOUNT" || "$ACCOUNT" =~ ^[a-z_][a-z0-9_-]*$ ]] || fail "$ACCOUNT isn’t the name of an account"
HOSTS="${SPARKMAN_HOSTS_FILE:-/etc/sparkman/hosts.json}"
PNPM_VERSION="$(node -p 'require("./package.json").packageManager.split("@")[1]')"
git diff --quiet HEAD -- server src package.json pnpm-lock.yaml deploy/sparkcode-helper.service || fail "server/ or src/ has changes that aren’t committed: the helper gets what is committed"
on() { ssh -o BatchMode=yes -o ConnectTimeout=8 "$TARGET" "$@"; }

say "Looking at $TARGET"
SAID="$(on true 2>&1)" || fail "ssh doesn’t get there: $(printf %s "${SAID:-no reason given}" | tail -1)"
on 'node -e "process.exit(Number(process.versions.node.split(\".\")[0]) >= 22 ? 0 : 1)"' || fail "Node.js 22+ is needed there"
on '[ "$(id -u)" = 0 ] || sudo -n true' || fail "sudo there asks for a password"

say "Copying SparkMan's code"
# the new one is complete before it takes the place of the old one
git archive --add-virtual-file=".commit:$(git log -1 --format='%h %cI')" HEAD server src package.json pnpm-lock.yaml tsconfig.json tsconfig.app.json tsconfig.node.json tsconfig.server.json deploy/sparkcode-helper.service |
  on 'S=; [ "$(id -u)" = 0 ] || S="sudo -n"; $S rm -rf /opt/sparkcode/next && $S mkdir -p /opt/sparkcode/next && $S tar -x --no-same-owner -C /opt/sparkcode/next'

say "Installing what it needs, and the service"
on "ACCOUNT=$ACCOUNT PNPM_VERSION=$PNPM_VERSION bash -s" <<'THERE'
set -euo pipefail
OWNER="$(id -u):$(id -g)"
S=; [ "$(id -u)" = 0 ] || S="sudo -n"
UNIT=/etc/systemd/system/sparkcode-helper.service
[ -n "$ACCOUNT" ] || ACCOUNT="$(sed -n 's/^User=//p' "$UNIT" 2>/dev/null || true)"
ACCOUNT="${ACCOUNT:-root}"
HOME_THERE="$(getent passwd "$ACCOUNT" | cut -d: -f6)"
[ -n "$HOME_THERE" ] || { echo "There is no account $ACCOUNT"; exit 1; }
NODE="$(command -v node)"
cd /opt/sparkcode/next
$S env "PATH=$PATH" npx --yes "pnpm@$PNPM_VERSION" install --prod --frozen-lockfile --reporter=silent </dev/null
# what that account has in its terminals, so that its agents are found
PATH_THERE="$HOME_THERE/.local/bin:$(dirname "$NODE"):$($S su - "$ACCOUNT" -c 'printf %s "$PATH"' </dev/null | tail -1)"
$S rm -rf /opt/sparkcode/before
[ ! -d /opt/sparkcode/now ] || $S mv /opt/sparkcode/now /opt/sparkcode/before
$S mv /opt/sparkcode/next /opt/sparkcode/now
sed -e "s#@USER@#$ACCOUNT#g" -e "s#@HOME@#$HOME_THERE#g" -e "s#@PATH@#$PATH_THERE#g" -e "s#@DIR@#/opt/sparkcode/now#g" -e "s#@NODE@#$NODE#g" -e "s#@OWNER@#$OWNER#g" \
  /opt/sparkcode/now/deploy/sparkcode-helper.service | $S tee "$UNIT" >/dev/null
$S systemctl daemon-reload
$S systemctl enable --quiet sparkcode-helper
$S systemctl restart sparkcode-helper
for _ in $(seq 40); do
  curl -sf --unix-socket /run/sparkcode/helper.sock http://localhost/api/host && { echo; exit 0; }
  sleep 0.5
done
$S journalctl -u sparkcode-helper -n 20 --no-pager
exit 1
THERE

say "Adding it to $HOSTS"
HOSTS="$HOSTS" ID="$ID" NAME="$NAME" TARGET="$TARGET" node -e '
const fs = require("fs"), { HOSTS, ID, NAME, TARGET } = process.env
const all = fs.existsSync(HOSTS) ? JSON.parse(fs.readFileSync(HOSTS, "utf8")) : []
const was = all.find((h) => h.id === ID)
const now = { ...was, id: ID, ...(NAME ? { name: NAME } : {}), ssh: TARGET }
fs.mkdirSync(require("path").dirname(HOSTS), { recursive: true })
fs.writeFileSync(HOSTS + ".new", JSON.stringify(was ? all.map((h) => (h === was ? now : h)) : [...all, now], null, 2) + "\n", { mode: 0o600 })
fs.renameSync(HOSTS + ".new", HOSTS)'
say "Done. SparkCode shows $ID in a few seconds"
echo "   Logs there:   journalctl -u sparkcode-helper -f"
echo "   Settings:     /etc/sparkcode/helper.env there, with the same names as SparkMan's"
echo "   To take it out: remove its entry from $HOSTS, and there: systemctl disable --now sparkcode-helper"
