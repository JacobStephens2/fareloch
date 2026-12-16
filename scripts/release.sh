#!/usr/bin/env bash
# Release a new Fareloch version: version bump PR -> merge -> signed Android
# build on the server -> GitHub release with APK, AAB and SHA256SUMS.
#
# Usage: scripts/release.sh <version> [--notes FILE] [--title TITLE]
#   <version>      e.g. 1.6.0 (also the git tag; no "v" prefix)
#   --notes FILE   Markdown for the "What's new" section. If omitted, GitHub's
#                  generated list of merged PRs since the previous tag is used.
#   --title TITLE  Release title suffix, e.g. "Weight history editing".
#
# Run from a clean, up-to-date main on your Mac. Requires gh (authenticated)
# and SSH access to the build host. Re-running after a failure resumes: the
# version bump is skipped once main already carries <version>.
#
# The web app and API need no step here: every push to main runs
# .github/workflows/deploy.yml, which deploys production. The script waits
# for that run to finish for the release commit.
set -euo pipefail

BUILD_HOST="${FARELOCH_BUILD_HOST:-jacob@stephens.page}"
BUILD_DIR="${FARELOCH_BUILD_DIR:-repos/fareloch}"   # relative to remote $HOME
EXPECTED_CERT="41f8388d9751bc8b5751c8797ed42e3dc2f15b2eb60148db10489535d9fd4818"
REPO="JacobStephens2/fareloch"

die() { echo "error: $*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }

VERSION="" NOTES_FILE="" TITLE_SUFFIX=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --notes) NOTES_FILE="$2"; shift 2 ;;
    --title) TITLE_SUFFIX="$2"; shift 2 ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) VERSION="$1"; shift ;;
  esac
done
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "usage: $0 <major.minor.patch> [--notes FILE] [--title TITLE]"
[[ -z "$NOTES_FILE" || -f "$NOTES_FILE" ]] || die "notes file not found: $NOTES_FILE"
[[ -n "$NOTES_FILE" ]] && NOTES_FILE="$(cd "$(dirname "$NOTES_FILE")" && pwd)/$(basename "$NOTES_FILE")"

cd "$(git rev-parse --show-toplevel)"
command -v gh >/dev/null || die "gh is not installed"

# --- Preconditions ---------------------------------------------------------
step "Checking local repository"
[[ "$(git branch --show-current)" == main ]] || die "check out main first"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"
git fetch -q --tags origin
git merge -q --ff-only origin/main
gh release view "$VERSION" -R "$REPO" >/dev/null 2>&1 && die "release $VERSION already exists"

PREV_TAG="$(git describe --tags --abbrev=0 --match '[0-9]*.[0-9]*.[0-9]*' HEAD)"
current_version() { node -p "require('./package.json').version"; }
current_code() { sed -nE 's/^[[:space:]]*versionCode[[:space:]]+([0-9]+).*/\1/p' android/app/build.gradle; }

# --- Version bump PR -------------------------------------------------------
if [[ "$(current_version)" == "$VERSION" ]]; then
  step "main already at $VERSION; skipping version bump"
else
  OLD_VERSION="$(current_version)"
  NEW_CODE=$(( $(current_code) + 1 ))
  # Refuse to go backwards.
  [[ "$(printf '%s\n%s\n' "$OLD_VERSION" "$VERSION" | sort -V | tail -1)" == "$VERSION" ]] \
    || die "$VERSION is not newer than $OLD_VERSION"

  BRANCH="release-$VERSION"
  PR_URL="$(gh pr list -R "$REPO" --head "$BRANCH" --state open --json url -q '.[0].url')"
  if [[ -n "$PR_URL" ]]; then
    step "Resuming with open release PR $PR_URL"
  else
    step "Bumping $OLD_VERSION -> $VERSION (versionCode $NEW_CODE)"
    git switch -q -c "$BRANCH"
    npm version "$VERSION" --no-git-tag-version --allow-same-version >/dev/null
    perl -0pi -e "s/versionCode\s+\d+/versionCode $NEW_CODE/; s/versionName\s+\"[^\"]*\"/versionName \"$VERSION\"/" \
      android/app/build.gradle
    git add package.json package-lock.json android/app/build.gradle
    git commit -q -m "Release Fareloch Android $VERSION"
    git push -q -u origin "$BRANCH"
    git switch -q main

    PR_URL="$(gh pr create -R "$REPO" --base main --head "$BRANCH" \
      --title "Release Fareloch Android $VERSION" \
      --body "Bumps the app to \`$VERSION\` (\`versionCode\` $NEW_CODE) for the Android release.")"
    echo "$PR_URL"
  fi

  step "Waiting for CI on the release PR"
  # Checks take a few seconds to register after a push; wait until some exist.
  for _ in $(seq 1 36); do
    [[ "$(gh pr view "$PR_URL" -R "$REPO" --json statusCheckRollup -q '.statusCheckRollup | length')" -gt 0 ]] && break
    sleep 5
  done
  gh pr checks "$PR_URL" -R "$REPO" --watch --fail-fast || die "CI failed on $PR_URL"

  step "Merging release PR"
  gh pr merge "$PR_URL" -R "$REPO" --merge --delete-branch
  git fetch -q origin
  git merge -q --ff-only origin/main
  git branch -q -D "$BRANCH" 2>/dev/null || true
fi

RELEASE_SHA="$(git rev-parse HEAD)"
VERSION_CODE="$(current_code)"
echo "Release commit: $RELEASE_SHA (versionCode $VERSION_CODE)"

# --- Production web/API deploy (GitHub Actions) ----------------------------
step "Waiting for the production deploy of $RELEASE_SHA"
RUN_ID=""
for _ in $(seq 1 30); do
  RUN_ID="$(gh run list -R "$REPO" -w deploy.yml --commit "$RELEASE_SHA" -L 1 --json databaseId -q '.[0].databaseId' 2>/dev/null || true)"
  [[ -n "$RUN_ID" ]] && break
  sleep 5
done
if [[ -n "$RUN_ID" ]]; then
  gh run watch "$RUN_ID" -R "$REPO" --exit-status >/dev/null || die "deploy workflow failed: run $RUN_ID"
  echo "Deploy run $RUN_ID succeeded"
else
  echo "warning: no deploy run found for $RELEASE_SHA; continuing" >&2
fi

# --- Signed Android build on the build host --------------------------------
step "Building signed APK and AAB on $BUILD_HOST:~/$BUILD_DIR"
ssh -o BatchMode=yes "$BUILD_HOST" bash -s -- "$BUILD_DIR" "$RELEASE_SHA" "$VERSION" "$VERSION_CODE" "$EXPECTED_CERT" <<'REMOTE'
set -euo pipefail
BUILD_DIR="$1" SHA="$2" VERSION="$3" CODE="$4" EXPECTED_CERT="$5"
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
export ANDROID_HOME="$HOME/Android/Sdk"
BT="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)"

cd "$HOME/$BUILD_DIR"
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || { echo "build checkout has local changes" >&2; exit 1; }
[[ -f android/keystore.properties ]] || { echo "android/keystore.properties missing" >&2; exit 1; }
git fetch -q origin
git checkout -q main
git merge -q --ff-only "$SHA"
[[ "$(git rev-parse HEAD)" == "$SHA" ]] || { echo "HEAD is not $SHA" >&2; exit 1; }

npm ci --no-audit --no-fund
npm run build:android
(cd android && ./gradlew --no-daemon -q clean assembleRelease bundleRelease)

APK=android/app/build/outputs/apk/release/app-release.apk
AAB=android/app/build/outputs/bundle/release/app-release.aab

CERT="$("$BT/apksigner" verify --print-certs "$APK" | sed -nE 's/^Signer #1 certificate SHA-256 digest: //p')"
[[ "$CERT" == "$EXPECTED_CERT" ]] || { echo "unexpected signing cert: $CERT" >&2; exit 1; }
BADGING="$("$BT/aapt2" dump badging "$APK" | sed -n 1p)"
grep -q "versionCode='$CODE'" <<<"$BADGING" && grep -q "versionName='$VERSION'" <<<"$BADGING" \
  || { echo "APK version mismatch: $BADGING" >&2; exit 1; }
"$JAVA_HOME/bin/jarsigner" -verify "$AAB" >/dev/null \
  || { echo "AAB signature check failed" >&2; exit 1; }

OUT="release-artifacts/$VERSION"
rm -rf "$OUT" && mkdir -p "$OUT"
cp "$APK" "$OUT/fareloch-v$VERSION.apk"
cp "$AAB" "$OUT/fareloch-v$VERSION.aab"
(cd "$OUT" && sha256sum "fareloch-v$VERSION.apk" "fareloch-v$VERSION.aab" > SHA256SUMS)
echo "Built $BADGING"
REMOTE

ART_DIR="$(mktemp -d "${TMPDIR:-/tmp}/fareloch-$VERSION.XXXXXX")"
scp -q "$BUILD_HOST:$BUILD_DIR/release-artifacts/$VERSION/*" "$ART_DIR/"
(cd "$ART_DIR" && shasum -a 256 -c SHA256SUMS) || die "checksum mismatch after download"

# --- GitHub release --------------------------------------------------------
step "Publishing GitHub release $VERSION"
if [[ -n "$NOTES_FILE" ]]; then
  WHATS_NEW="$(cat "$NOTES_FILE")"
else
  WHATS_NEW="$(gh api "repos/$REPO/releases/generate-notes" \
    -f tag_name="$VERSION" -f target_commitish="$RELEASE_SHA" -f previous_tag_name="$PREV_TAG" -q .body)"
fi

BODY="$ART_DIR/release-notes.md"
cat > "$BODY" <<EOF
Fareloch $VERSION brings the Android app up to date with everything merged to main since $PREV_TAG.

### What's new

$WHATS_NEW

### Install

Download **fareloch-v$VERSION.apk** below and install it over Fareloch $PREV_TAG. It uses the same \`app.fareloch\` package and release certificate, with a higher version code, so Android updates the installed app and keeps its data. The app bundle and SHA-256 checksums are included alongside the APK.

### Build details

- Version: \`$VERSION\` (\`versionCode\` $VERSION_CODE)
- Package: \`app.fareloch\`
- API: \`https://fareloch.app/api\`
- Source: \`$RELEASE_SHA\`
- Signing certificate SHA-256: \`$EXPECTED_CERT\`
EOF

TITLE="Fareloch $VERSION"
[[ -n "$TITLE_SUFFIX" ]] && TITLE="$TITLE - $TITLE_SUFFIX"
gh release create "$VERSION" -R "$REPO" --target "$RELEASE_SHA" --title "$TITLE" --notes-file "$BODY" --latest \
  "$ART_DIR/fareloch-v$VERSION.apk" "$ART_DIR/fareloch-v$VERSION.aab" "$ART_DIR/SHA256SUMS"
git fetch -q --tags origin

step "Done"
gh release view "$VERSION" -R "$REPO" --json url -q .url
