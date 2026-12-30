#!/bin/bash
# Copy the Pi's daily backups to this Mac (the second copy of your data), and
# check that what arrived is intact and up to date.
#
# Run by hand:   ./deploy/pull-backups.sh
# Run daily:     macOS doesn't let scheduled jobs read ~/Documents, so put a copy
#                next to the data first:
#                  cp deploy/pull-backups.sh "$HOME/Library/Application Support/Finance Tracker/"
#                then  crontab -e  and add the line
#                  30 23 * * * "$HOME/Library/Application Support/Finance Tracker/pull-backups.sh"
#
# PI_HOST (the Pi's name) and PI_DATA_DIR (the database's folder on it, without
# spaces) can be set if they aren't the ones below.
# Uses your normal SSH key, over Tailscale; nothing is exposed to the internet. (Not
# Tailscale's own SSH: by default it wants a browser sign-in every 12 hours.)
# Exits with an error if the copy failed, a file is damaged, or nothing is recent.

set -euo pipefail
umask 077  # everything this makes is readable only by you
PI_HOST="${PI_HOST:-finance-pi}"
PI_DATA_DIR="${PI_DATA_DIR:-.local/share/finance-tracker}"
DEST="$HOME/Library/Application Support/Finance Tracker/pi-backups"

mkdir -p "$DEST"
chmod 700 "$DEST"
started="$(mktemp)"
trap 'rm -f "$started"' EXIT

# --ignore-existing: backups never change once written, so only new ones are copied.
# rsync gives a file its real name only once all of it has arrived.
rsync -rt --ignore-existing --include='finance-*.db' --exclude='*' "$PI_HOST:$PI_DATA_DIR/backups/" "$DEST/"

new=0
damaged=0
while IFS= read -r -d '' file; do
  if [ "$(/usr/bin/sqlite3 -readonly "$file" 'PRAGMA integrity_check' 2>&1)" = "ok" ]; then
    new=$((new + 1))
  else
    mv "$file" "$file.damaged"  # out of the way, so the next run copies it again
    echo "Damaged, set aside: $file.damaged" >&2
    damaged=1
  fi
done < <(find "$DEST" -name 'finance-*.db' -cnewer "$started" -print0)
echo "$new new backup(s) from $PI_HOST, checked. They're in: $DEST"
[ "$damaged" = 0 ] || exit 1

newest="$(find "$DEST" -name 'finance-????-??-??.db' -exec basename {} \; | sort | tail -1)"
echo "Newest daily backup: ${newest:-none}"
if [[ "$newest" < "$(date -v-2d +finance-%Y-%m-%d.db)" ]]; then
  echo "That's more than 2 days old. Is the app running on $PI_HOST?" >&2
  exit 1
fi
