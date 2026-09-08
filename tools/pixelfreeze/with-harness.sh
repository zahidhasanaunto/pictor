#!/usr/bin/env bash
#
# Run a command with the pixel-freeze capture harness applied, and take it away
# again whatever happens.
#
# The harness is a patch rather than application source on purpose. It adds
# fixtures and controls that exist only to place the 55 frozen states, and a
# flag-gated version living permanently in the screen would be one careless
# default away from shipping. As a patch it is absent from every build unless
# this script is running, and this script always reverses it.
#
# Usage:
#   tools/pixelfreeze/with-harness.sh <command> [args...]
#
# Example:
#   tools/pixelfreeze/with-harness.sh python3 tools/pixelfreeze/reverify.py
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PATCH="$ROOT/tools/pixelfreeze/harness.patch"
FINGERPRINT="$ROOT/tools/pixelfreeze/harness.base"
cd "$ROOT"

fail() { echo "with-harness: $*" >&2; exit 1; }

# ---------------------------------------------------------------------------
# Refuse to start unless the tree is exactly what the patch was cut against.
#
# A partially applied harness is worse than none: it would build, place some of
# the state and photograph the rest wrong. Drift has to fail here, loudly.
# ---------------------------------------------------------------------------
[ -f "$PATCH" ] || fail "no harness.patch"
[ -f "$FINGERPRINT" ] || fail "no harness.base fingerprint"

if [ -n "$(git status --porcelain)" ]; then
  git status --short >&2
  fail "the working tree is not clean; refusing to apply the harness over other changes"
fi

while read -r want path; do
  [ -n "$want" ] || continue
  got="$(git hash-object "$path" 2>/dev/null || true)"
  [ "$got" = "$want" ] || fail "drift in $path
  expected blob $want
  found    blob ${got:-<missing>}
  The harness patch was cut against a different revision of this file. Re-cut it
  rather than forcing it on."
done < "$FINGERPRINT"

git apply --check "$PATCH" || fail "harness.patch does not apply exactly"

# ---------------------------------------------------------------------------
# Refuse to run anywhere near the persisted user sessions.
#
# Every gate uses the isolated throwaway session and its bundled fixtures. If
# the screen under test can reach persisted session storage, a capture run could
# read or overwrite real work, so this stops instead.
# ---------------------------------------------------------------------------
SCREEN="apps/example/src/screens/ReelsEditor.tsx"
if grep -nE "restoreSession|persistSession|SESSION_KEY|loadPersisted" "$SCREEN" >/dev/null 2>&1; then
  grep -nE "restoreSession|persistSession|SESSION_KEY|loadPersisted" "$SCREEN" >&2
  fail "persisted-session wiring is reachable from the capture screen; refusing to run"
fi

# ---------------------------------------------------------------------------
# Apply, run, and always reverse.
#
# The cleanup reverses the known patch and then checks the tree came back. It
# never resets or checks out: a destructive cleanup would throw away whatever
# else happened to be there, and "it looks clean now" is not the same claim as
# "the harness was removed".
# ---------------------------------------------------------------------------
APPLIED=0
cleanup() {
  local status=$?
  if [ "$APPLIED" = 1 ]; then
    if git apply --reverse "$PATCH"; then
      APPLIED=0
    else
      echo "with-harness: FAILED TO REVERSE THE HARNESS — the tree still has it." >&2
      echo "with-harness: reverse by hand with: git apply --reverse $PATCH" >&2
      exit 90
    fi
  fi
  if [ -n "$(git status --porcelain)" ]; then
    git status --short >&2
    echo "with-harness: the tree did not return to its original state." >&2
    exit 91
  fi
  echo "with-harness: harness removed, tree verified clean"
  exit $status
}
trap cleanup EXIT INT TERM

git apply "$PATCH" || fail "harness.patch failed to apply"
APPLIED=1
echo "with-harness: applied; building the diagnostics capture variant only"

"$@"
