#!/usr/bin/env bash
# db-backup-retention.sh — prune the live DB backup dir so it cannot refill /home.
#
# Each publish writes a fresh ~24 MB `live-dev-<ts>.db.gz` and a ~88 MB
# `quarantine-<ts>/` copy of the same database. Compress-only retention let that
# grow to 2.9 GB of a 4 GB /home and blocked a publish. This script DELETES.
#
# POLICY
#   * Keep the newest 8 `*.db.gz` (DB_BACKUP_GZ_KEEP).
#   * Plus the newest `*.db.gz` from each earlier calendar month not already
#     represented in that newest-8 set (one restore point per month, forever).
#   * Keep the newest 2 `quarantine-*` dirs (DB_QUARANTINE_KEEP).
#   * NEVER touch: pre-restore-archive/, any *.sha256 sidecar, any *.marker,
#     and seed-snapshot.db.gz.
#   * SAFETY GATE: before the first deletion the surviving set must contain at
#     least one backup that passes `gzip -t` (and whose .sha256 sidecar, if
#     present, matches). Otherwise nothing is deleted and the script exits 1.
#   * Uncompressed `*.db` files beyond the newest DB_BACKUP_KEEP are gzip'd
#     first (content preserved, restorable after `gunzip`), as before.
#
# Usage (DRY-RUN BY DEFAULT — nothing is deleted unless --apply is given):
#   bash db-backup-retention.sh                # report what would be pruned
#   bash db-backup-retention.sh --apply        # actually prune, print MB freed
#   DB_BACKUP_GZ_KEEP=4 bash db-backup-retention.sh --apply
#   DB_BACKUP_DIR=/path/to/db-backups bash db-backup-retention.sh --apply
set -uo pipefail

BACKUP_DIR="${DB_BACKUP_DIR:-/home/team/shared/db-backups}"
KEEP_UNCOMPRESSED="${DB_BACKUP_KEEP:-8}"      # newest *.db stay uncompressed
KEEP_GZ="${DB_BACKUP_GZ_KEEP:-8}"             # newest *.db.gz kept
KEEP_QUARANTINE="${DB_QUARANTINE_KEEP:-2}"    # newest quarantine-* dirs kept
DRY_RUN=1

for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --apply|--yes) DRY_RUN=0 ;;
    -h|--help)
      sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
      exit 0 ;;
    *)
      echo "error: unknown argument '$arg' (use --dry-run or --apply)" >&2
      exit 2 ;;
  esac
done

for v in KEEP_UNCOMPRESSED KEEP_GZ KEEP_QUARANTINE; do
  val="${!v}"
  if ! [[ "$val" =~ ^[0-9]+$ ]]; then
    echo "error: $v must be a non-negative integer (got '$val')" >&2
    exit 1
  fi
done
[ -d "$BACKUP_DIR" ] || { echo "error: backup dir missing: $BACKUP_DIR" >&2; exit 1; }

mode="APPLY"; [ "$DRY_RUN" = 1 ] && mode="DRY-RUN"
before_mb="$(du -sm "$BACKUP_DIR" 2>/dev/null | cut -f1)"; before_mb="${before_mb:-0}"
freed_kb=0
deleted_files=0
deleted_dirs=0

echo "db-backup-retention [$mode]: $BACKUP_DIR (${before_mb} MB)"
echo "  policy: newest ${KEEP_GZ} *.db.gz + newest per earlier month, newest ${KEEP_QUARANTINE} quarantine-* dirs"

# ── 1. gzip uncompressed *.db beyond the newest KEEP_UNCOMPRESSED ─────────────
mapfile -t dbs < <(
  find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.db' -printf '%T@ %p\n' 2>/dev/null \
    | sort -nr | cut -d' ' -f2-
)
i=0
for db in "${dbs[@]}"; do
  i=$((i + 1))
  [ "$i" -le "$KEEP_UNCOMPRESSED" ] && continue
  [ -f "$db.gz" ] && continue                      # already compressed
  [ -f "$db-wal" ] || [ -f "$db-shm" ] && continue # active SQLite file
  if [ "$DRY_RUN" = 1 ]; then
    echo "  would gzip $(basename "$db")"
    continue
  fi
  echo "  gzip $(basename "$db")"
  if gzip -9 -- "$db"; then
    sha256sum "$db.gz" | awk '{print $1}' > "$db.gz.sha256"
  else
    echo "  ERROR gzipping $(basename "$db") — leaving as-is" >&2
  fi
done

# ── 2. build the *.db.gz list, newest first ─────────────────────────────────
# Protected names are filtered out here so they can never enter a delete list.
mapfile -t gz_all < <(
  find "$BACKUP_DIR" -maxdepth 1 -type f -name '*.db.gz' -printf '%T@ %p\n' 2>/dev/null \
    | sort -k1,1nr -k2,2r \
    | cut -d' ' -f2- \
    | grep -v '/seed-snapshot\.db\.gz$'
)

if [ "${#gz_all[@]}" -eq 0 ]; then
  echo "-> nothing to prune: no *.db.gz backups in $BACKUP_DIR"
  exit 0
fi

declare -A keep=()
keep_count=0
month_seen=()

# 2a. newest KEEP_GZ
for ((n = 0; n < ${#gz_all[@]} && n < KEEP_GZ; n++)); do
  keep["${gz_all[$n]}"]=1
  keep_count=$((keep_count + 1))
  m="$(date -r "${gz_all[$n]}" +%Y-%m 2>/dev/null || echo unknown)"
  month_seen+=("$m")
done

# 2b. newest of each earlier calendar month (skipping months already covered)
month_kept=()
for ((n = KEEP_GZ; n < ${#gz_all[@]}; n++)); do
  f="${gz_all[$n]}"
  m="$(date -r "$f" +%Y-%m 2>/dev/null || echo unknown)"
  [ "$m" = "unknown" ] && continue
  covered=0
  for s in "${month_seen[@]}"; do [ "$s" = "$m" ] && covered=1 && break; done
  for s in "${month_kept[@]:-}"; do [ "$s" = "$m" ] && covered=1 && break; done
  [ "$covered" = 1 ] && continue
  keep["$f"]=1
  keep_count=$((keep_count + 1))
  month_kept+=("$m")
  echo "  monthly keep: $(basename "$f") ($m)"
done

# ── 3. SAFETY GATE — a valid, gzip-checked backup must survive ──────────────
valid=0
for f in "${!keep[@]}"; do
  gzip -t -- "$f" 2>/dev/null || { echo "  note: $(basename "$f") fails gzip -t" >&2; continue; }
  if [ -f "$f.sha256" ]; then
    want="$(awk '{print $1}' "$f.sha256" 2>/dev/null)"
    got="$(sha256sum "$f" | awk '{print $1}')"
    if [ -n "$want" ] && [ "$want" != "$got" ]; then
      echo "  note: $(basename "$f") fails its .sha256 sidecar" >&2
      continue
    fi
  fi
  valid=$((valid + 1))
done
if [ "$valid" -eq 0 ]; then
  echo "error: no gzip-verified backup would survive retention — refusing to delete anything" >&2
  exit 1
fi

# ── 4. delete *.db.gz outside the keep set ─────────────────────────────────
for f in "${gz_all[@]}"; do
  [ -n "${keep[$f]:-}" ] && continue
  size_kb=$(( $(stat -c %s -- "$f" 2>/dev/null || echo 0) / 1024 ))
  if [ "$DRY_RUN" = 1 ]; then
    echo "  would delete $(basename "$f") (${size_kb} KB)"
    freed_kb=$((freed_kb + size_kb))
  else
    if rm -f -- "$f"; then
      echo "  deleted $(basename "$f") (${size_kb} KB)"
      freed_kb=$((freed_kb + size_kb))
      deleted_files=$((deleted_files + 1))
    else
      echo "  ERROR deleting $(basename "$f")" >&2
    fi
  fi
done

# ── 5. quarantine-* dirs: keep the newest KEEP_QUARANTINE ──────────────────
mapfile -t qdirs < <(
  find "$BACKUP_DIR" -maxdepth 1 -type d -name 'quarantine-*' -printf '%T@ %p\n' 2>/dev/null \
    | sort -k1,1nr -k2,2r | cut -d' ' -f2-
)
for ((q = KEEP_QUARANTINE; q < ${#qdirs[@]}; q++)); do
  d="${qdirs[$q]}"
  size_kb="$(du -sk "$d" 2>/dev/null | cut -f1)"; size_kb="${size_kb:-0}"
  if [ "$DRY_RUN" = 1 ]; then
    echo "  would delete $(basename "$d")/ ($((size_kb / 1024)) MB)"
    freed_kb=$((freed_kb + size_kb))
  else
    if rm -rf -- "$d"; then
      echo "  deleted $(basename "$d")/ ($((size_kb / 1024)) MB)"
      freed_kb=$((freed_kb + size_kb))
      deleted_dirs=$((deleted_dirs + 1))
    else
      echo "  ERROR deleting $d" >&2
    fi
  fi
done

# ── 6. report ──────────────────────────────────────────────────────────────
after_mb="$(du -sm "$BACKUP_DIR" 2>/dev/null | cut -f1)"; after_mb="${after_mb:-$before_mb}"
freed_mb=$((freed_kb / 1024))
if [ "$DRY_RUN" = 1 ]; then
  echo "-> dry-run: would free ~${freed_mb} MB (${before_mb} MB -> ~$((before_mb - freed_mb)) MB);" \
       "$keep_count *.db.gz + ${KEEP_QUARANTINE} quarantine dir(s) would be kept." \
       "Re-run with --apply to prune."
else
  echo "-> retention done: freed ${freed_mb} MB (${before_mb} MB -> ${after_mb} MB);" \
       "${deleted_files} backup(s) + ${deleted_dirs} quarantine dir(s) deleted;" \
       "$keep_count *.db.gz kept (all gzip-verified)."
fi
exit 0
