#!/usr/bin/env bash
#
# Run a command with the memory-gate host applied, and take it away again
# whatever happens.
#
# Its own patch and its own fingerprint, deliberately separate from the pixel
# freeze: this one adds a screen that keeps a provider mounted while the editor
# comes and goes, which is a different question from what the timeline draws. It
# produces no golden images, so it needs no clean-path equivalence — nothing it
# adds is ever photographed as a reference.
#
# Usage:
#   tools/memgate/with-mem-harness.sh <command> [args...]
#
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PATCH="$ROOT/tools/memgate/memory.patch"
FINGERPRINT="$ROOT/tools/memgate/memory.base"
cd "$ROOT"

fail() { echo "with-mem-harness: $*" >&2; exit 1; }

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
# The gate builds its own in-memory project and must reach no stored session,
# no picker and no user media. Checked against the patch itself, because that is
# what will be applied.
if grep -nE "useVideoPicker|storage|SESSION_KEY|persistSession|restoreSession" "$PATCH" >/dev/null 2>&1; then
  grep -nE "useVideoPicker|storage|SESSION_KEY|persistSession|restoreSession" "$PATCH" >&2
  fail "the memory patch reaches session storage or the picker; refusing to run"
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
      echo "with-mem-harness: FAILED TO REVERSE THE HARNESS — the tree still has it." >&2
      echo "with-mem-harness: reverse by hand with: git apply --reverse tools/memgate/memory.patch" >&2
      exit 90
    fi
  fi
  if [ -n "$(git status --porcelain)" ]; then
    git status --short >&2
    echo "with-mem-harness: the tree did not return to its original state." >&2
    exit 91
  fi
  echo "with-mem-harness: harness removed, tree verified clean"
  exit $status
}
trap cleanup EXIT INT TERM

git apply "$PATCH" || fail "harness.patch failed to apply"
APPLIED=1
echo "with-mem-harness: applied; building the diagnostics capture variant only"

"$@"
