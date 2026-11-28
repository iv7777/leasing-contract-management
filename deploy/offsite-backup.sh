#!/usr/bin/env bash
#
# Daily encrypted off-site backup of the Lease Contract Management app to
# Cloudflare R2, using restic.
#
# What it uploads (restic encrypts everything on this server first, so
# Cloudflare only ever stores ciphertext):
#   - BACKUP_DIR  the app's own database snapshots + documents manifests
#                 (the app writes these daily at 02:15 Asia/Shanghai)
#   - DOCS_DIR    the uploaded document files themselves (the app's own
#                 backup only records a manifest of these, not the files)
#
# Subcommands:
#   setup           interactive: save R2 credentials, create the encrypted
#                   repository, install + enable the daily systemd timer
#   run             take one off-site backup now (what the timer runs)
#   status          list the snapshots currently stored off-site
#   restore [ID]    download a snapshot (default: latest) into a fresh
#                   staging directory and print how to put it back
#
# Non-interactive setup: export R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID
# and R2_SECRET_ACCESS_KEY (and optionally RESTIC_PASSWORD, HEALTHCHECK_URL)
# before running `setup`.
#
# Why restic rather than `rclone copy`: it deduplicates (only changed data
# is uploaded after the first run), encrypts, and applies its own retention
# to the off-site copy — so pruning of the app's *local* backups never
# deletes anything off-site, and the off-site history is kept as long as
# the retention below says, independent of the local 30-run window.

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/lcm}"
CONFIG_FILE="${CONFIG_FILE:-/etc/lcm-offsite-backup.env}"
UNIT_NAME="${UNIT_NAME:-lcm-offsite-backup}"
SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"

# Off-site retention (restic "forget" policy). Snapshots are tiny and
# deduplicated, so this is cheap.
KEEP_DAILY="${KEEP_DAILY:-30}"
KEEP_WEEKLY="${KEEP_WEEKLY:-12}"
KEEP_MONTHLY="${KEEP_MONTHLY:-24}"

# Fail the run (and alert) if the app's newest local snapshot is older than
# this — otherwise a stopped internal backup job would silently upload the
# same stale data every night.
MAX_LOCAL_SNAPSHOT_AGE_MIN="${MAX_LOCAL_SNAPSHOT_AGE_MIN:-2160}"   # 36 hours

log() { printf '\033[1;32m▶ %s\033[0m\n' "$1"; }
warn() { printf '\033[1;33m! %s\033[0m\n' "$1"; }
err() { printf '\033[1;31m✗ %s\033[0m\n' "$1" >&2; }

if [ "$(id -u)" -ne 0 ]; then
  err "Run this as root (the config file holds credentials and is root-only)."
  exit 1
fi

# ---------------------------------------------------------------------------
# Config
# ---------------------------------------------------------------------------
load_config() {
  if [ ! -f "$CONFIG_FILE" ]; then
    err "$CONFIG_FILE not found — run '$0 setup' first."
    exit 1
  fi
  set -a
  # shellcheck disable=SC1090
  . "$CONFIG_FILE"
  set +a
  : "${BACKUP_DIR:=$APP_DIR/backups}"
  : "${DOCS_DIR:=$APP_DIR/documents}"
  if [ -z "${RESTIC_REPOSITORY:-}" ]; then
    : "${R2_ACCOUNT_ID:?R2_ACCOUNT_ID missing from $CONFIG_FILE}"
    : "${R2_BUCKET:?R2_BUCKET missing from $CONFIG_FILE}"
    RESTIC_REPOSITORY="s3:https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${R2_BUCKET}/lcm"
  fi
  export RESTIC_REPOSITORY
  : "${RESTIC_PASSWORD:?RESTIC_PASSWORD missing from $CONFIG_FILE}"
  export RESTIC_PASSWORD
  if [ -n "${R2_ACCESS_KEY_ID:-}" ]; then
    export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID"
    export AWS_SECRET_ACCESS_KEY="${R2_SECRET_ACCESS_KEY:?R2_SECRET_ACCESS_KEY missing from $CONFIG_FILE}"
    export AWS_DEFAULT_REGION="auto"   # R2 uses the pseudo-region "auto"
  fi
}

ensure_restic() {
  if command -v restic >/dev/null 2>&1; then return 0; fi
  log "Installing restic"
  apt-get update -y
  apt-get install -y restic
}

# Optional dead-man's-switch (e.g. healthchecks.io): pings on success, and
# on /fail when something went wrong. Never lets a ping failure break the
# backup itself.
ping_health() {
  local suffix="${1:-}"
  [ -n "${HEALTHCHECK_URL:-}" ] || return 0
  curl -fsS -m 15 --retry 3 -o /dev/null "${HEALTHCHECK_URL%/}${suffix}" || warn "Could not reach HEALTHCHECK_URL (${suffix:-success})."
}

# ---------------------------------------------------------------------------
# run — one off-site backup
# ---------------------------------------------------------------------------
cmd_run() {
  load_config
  ensure_restic

  # One run at a time (timer + a manual run, say).
  exec 9>"/run/${UNIT_NAME}.lock"
  if ! flock -n 9; then
    err "Another off-site backup is already running."
    exit 1
  fi

  trap 'err "Off-site backup FAILED."; ping_health /fail' ERR
  ping_health /start

  local paths=() p
  for p in "$BACKUP_DIR" "$DOCS_DIR"; do
    if [ -d "$p" ]; then paths+=("$p"); else warn "$p does not exist — skipping it."; fi
  done
  if [ "${#paths[@]}" -eq 0 ]; then
    err "Neither $BACKUP_DIR nor $DOCS_DIR exists — nothing to back up."
    false
  fi

  # Is the app's own daily snapshot actually fresh?
  local stale=0
  if [ -d "$BACKUP_DIR" ] && [ -z "$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mmin "-$MAX_LOCAL_SNAPSHOT_AGE_MIN" -print -quit)" ]; then
    warn "No local database snapshot newer than $((MAX_LOCAL_SNAPSHOT_AGE_MIN / 60))h in $BACKUP_DIR — is ENABLE_BACKUP_SCHEDULE=true and the app running?"
    stale=1
  fi

  log "Uploading to ${RESTIC_REPOSITORY%/lcm}"
  # --host is fixed so snapshots chain together even if the hostname changes.
  restic backup "${paths[@]}" --tag lcm --host lcm-server --one-file-system

  log "Applying retention (daily $KEEP_DAILY / weekly $KEEP_WEEKLY / monthly $KEEP_MONTHLY)"
  restic forget --tag lcm --host lcm-server \
    --keep-daily "$KEEP_DAILY" --keep-weekly "$KEEP_WEEKLY" --keep-monthly "$KEEP_MONTHLY" --prune

  # Sundays: re-read a slice of the stored data to catch silent corruption.
  if [ "$(date +%u)" = "7" ]; then
    log "Weekly integrity check (5% of stored data)"
    restic check --read-data-subset=5%
  fi

  trap - ERR
  if [ "$stale" = "1" ]; then
    err "Uploaded, but the local snapshot was stale — reporting failure so you notice."
    ping_health /fail
    exit 2
  fi
  ping_health ""
  log "Off-site backup complete."
}

# ---------------------------------------------------------------------------
# setup
# ---------------------------------------------------------------------------
write_config() {
  umask 077
  {
    echo "# Written by deploy/offsite-backup.sh setup — root-only (mode 600)."
    printf 'APP_DIR=%q\n' "$APP_DIR"
    printf 'R2_ACCOUNT_ID=%q\n' "$1"
    printf 'R2_BUCKET=%q\n' "$2"
    printf 'R2_ACCESS_KEY_ID=%q\n' "$3"
    printf 'R2_SECRET_ACCESS_KEY=%q\n' "$4"
    printf 'RESTIC_PASSWORD=%q\n' "$5"
    printf 'HEALTHCHECK_URL=%q\n' "$6"
  } > "$CONFIG_FILE"
  chmod 600 "$CONFIG_FILE"
}

install_timer() {
  cat > "/etc/systemd/system/${UNIT_NAME}.service" <<EOF
[Unit]
Description=Lease Contract Management off-site backup (restic -> Cloudflare R2)
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
Environment=APP_DIR=$APP_DIR
Environment=CONFIG_FILE=$CONFIG_FILE
ExecStart=/usr/bin/env bash $SCRIPT_PATH run
Nice=10
EOF
  # 03:00 China time: 45 minutes after the app's own 02:15 snapshot.
  cat > "/etc/systemd/system/${UNIT_NAME}.timer" <<EOF
[Unit]
Description=Daily off-site backup of Lease Contract Management

[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Shanghai
RandomizedDelaySec=300
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now "${UNIT_NAME}.timer"
}

cmd_setup() {
  ensure_restic
  command -v curl >/dev/null 2>&1 || apt-get install -y curl

  local acct="${R2_ACCOUNT_ID:-}" bucket="${R2_BUCKET:-}" key="${R2_ACCESS_KEY_ID:-}" \
        secret="${R2_SECRET_ACCESS_KEY:-}" pw="${RESTIC_PASSWORD:-}" hc="${HEALTHCHECK_URL:-}"
  local generated_pw=0

  # Re-running setup keeps whatever is already saved as the default.
  if [ -f "$CONFIG_FILE" ]; then
    warn "$CONFIG_FILE already exists — reusing its saved values (edit the file, or export R2_* variables, to change them)."
    # shellcheck disable=SC1090
    . "$CONFIG_FILE"
    acct="${acct:-${R2_ACCOUNT_ID:-}}"; bucket="${bucket:-${R2_BUCKET:-}}"
    key="${key:-${R2_ACCESS_KEY_ID:-}}"; secret="${secret:-${R2_SECRET_ACCESS_KEY:-}}"
    pw="${pw:-${RESTIC_PASSWORD:-}}"; hc="${hc:-${HEALTHCHECK_URL:-}}"
  fi

  cat <<'HELP'

  You need, from the Cloudflare dashboard:
    1. R2 -> create a bucket (e.g. "lcm-backups"). Keep it private.
    2. R2 -> "Manage API tokens" -> create a token with "Object Read & Write",
       scoped to just that bucket. Note the Access Key ID and Secret Access Key.
    3. Your Account ID (shown on the R2 overview page).
  Optional: a healthchecks.io-style ping URL that alerts you when the nightly
  backup does NOT report in.

HELP
  if [ -z "$acct" ]; then read -rp "Cloudflare Account ID: " acct; fi
  if [ -z "$bucket" ]; then read -rp "R2 bucket name: " bucket; fi
  if [ -z "$key" ]; then read -rp "R2 Access Key ID: " key; fi
  if [ -z "$secret" ]; then read -rsp "R2 Secret Access Key: " secret; echo; fi
  if [ -z "$hc" ] && [ -t 0 ]; then read -rp "Health-check ping URL (optional, Enter to skip): " hc; fi
  if [ -z "$pw" ]; then
    pw="$(openssl rand -base64 33 | tr -d '\n/+=' | head -c 40)"
    generated_pw=1
  fi
  if [ -z "$acct" ] || [ -z "$bucket" ] || [ -z "$key" ] || [ -z "$secret" ]; then
    err "Account ID, bucket, access key and secret are all required."
    exit 1
  fi

  write_config "$acct" "$bucket" "$key" "$secret" "$pw" "$hc"
  load_config

  log "Checking the bucket and creating the encrypted repository"
  if restic cat config >/dev/null 2>&1; then
    echo "Repository already exists and the password matches — reusing it."
  else
    restic init
  fi

  log "Installing the daily timer"
  install_timer

  if [ "$generated_pw" = "1" ]; then
    cat <<EOF

  ┌────────────────────────────────────────────────────────────────────┐
  │ ENCRYPTION PASSWORD — shown once. Save it in your password manager  │
  │ NOW, somewhere that is NOT this server. Without it the off-site     │
  │ backups cannot be decrypted, even by you.                           │
  └────────────────────────────────────────────────────────────────────┘
    $pw

EOF
  fi

  if [ -t 0 ] && [ "${ASSUME_YES:-0}" != "1" ]; then
    read -rp "Run the first off-site backup now? [Y/n] " reply
    case "$reply" in n|N) ;; *) cmd_run ;; esac
  fi

  cat <<EOF

  Done. The backup runs every day at 03:00 China time.
    Next run      : systemctl list-timers ${UNIT_NAME}.timer
    Logs          : journalctl -u ${UNIT_NAME}.service
    Run it now    : systemctl start ${UNIT_NAME}.service
    What's stored : bash $SCRIPT_PATH status
EOF
}

# ---------------------------------------------------------------------------
# status / restore
# ---------------------------------------------------------------------------
cmd_status() {
  load_config
  ensure_restic
  log "Snapshots stored off-site"
  restic snapshots --tag lcm
  echo
  systemctl list-timers "${UNIT_NAME}.timer" --no-pager 2>/dev/null || true
}

cmd_restore() {
  load_config
  ensure_restic
  local snap="${1:-latest}"
  local target
  target="$APP_DIR/offsite-restore-$(date -u +%Y%m%dT%H%M%SZ)"
  log "Downloading snapshot '$snap' into $target"
  mkdir -p "$target"
  restic restore "$snap" --target "$target"

  cat <<EOF

  Downloaded to: $target
    database snapshots : $target$BACKUP_DIR/<timestamp>/app.db
    documents          : $target$DOCS_DIR/

  Nothing live was touched. To put things back:

    Database  (stops/starts the app, takes a safety copy first):
      cp -a $target$BACKUP_DIR/<timestamp> $BACKUP_DIR/
      bash $APP_DIR/app/deploy/vps-deploy.sh --restore-backup

    Documents (only if files are missing/corrupt on the server):
      rsync -a $target$DOCS_DIR/ $DOCS_DIR/

  Delete $target when you're done — it holds a plaintext copy of the data.
EOF
}

case "${1:-}" in
  setup) cmd_setup ;;
  run) cmd_run ;;
  status) cmd_status ;;
  restore) shift; cmd_restore "${1:-latest}" ;;
  *)
    echo "Usage: $0 {setup|run|status|restore [snapshot-id]}" >&2
    exit 1
    ;;
esac
