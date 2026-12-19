#!/usr/bin/env bash
# Keeps the newest KEEP stable releases (vX.Y.Z tags) on GitHub and deletes the older ones: the GitHub release with its files, then the tag.
# The VS Code Marketplace is not touched. With DRY_RUN=1 it only prints what it would delete.
# Needs gh with GH_TOKEN (contents: write) and GH_REPO=owner/name.
set -euo pipefail
KEEP="${KEEP:-3}"
DRY_RUN="${DRY_RUN:-1}"
case "$KEEP" in ''|*[!0-9]*) echo "KEEP must be a number" >&2; exit 1;; esac
[ "$KEEP" -ge 2 ] || { echo "KEEP must be at least 2" >&2; exit 1; }

tags=$(gh api --paginate "repos/$GH_REPO/tags?per_page=100" --jq '.[].name' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -rV || true)
[ -n "$tags" ] || { echo "No vX.Y.Z tags."; exit 0; }
echo "Kept (newest $KEEP):"; echo "$tags" | head -n "$KEEP" | sed 's/^/  /'
old=$(echo "$tags" | tail -n +"$((KEEP + 1))")
[ -n "$old" ] || { echo "Nothing to delete."; exit 0; }
echo "To delete:"; echo "$old" | sed 's/^/  /'
[ "$DRY_RUN" = "1" ] && { echo "Dry run: nothing deleted."; exit 0; }

for t in $old; do
  if gh release view "$t" >/dev/null 2>&1; then
    gh release delete "$t" --yes --cleanup-tag
  else
    gh api -X DELETE "repos/$GH_REPO/git/refs/tags/$t"
  fi
  echo "Deleted $t"
done
