#!/bin/bash
# Publishes build/release/ (from release-package.sh, plus igor.apk from the job sign-phone and appcast.xml from `release.ts feed`).
#
# In an order where stopping anywhere is harmless, and running the workflow again finishes the job:
#   1. a draft release with every file: nobody sees it, and a leftover one is replaced
#   2. the draft goes public, with its tag, in one step
#   3. the update feed points installed apps at it
# If only 3 is missing, people already get the new version from the website, and the next run adds it.
set -euo pipefail
cd "$(dirname "$0")/../.."

repo=${GITHUB_REPOSITORY:?}
version=${VERSION:?}
commit=${GITHUB_SHA:?}
tag=v$version
dmg=igor-$version-arm64.dmg
out=build/release
feed=${UPDATE_FEED:?}
(cd "$out" && shasum -a 256 -c SHA256SUMS)
[[ -s $out/appcast.xml ]]

# Public releases and drafts with this tag, as "id draft". A failure here stops the script: not knowing
# is not the same as there being none.
releases=$(gh api --paginate "repos/$repo/releases?per_page=100" --jq ".[] | select(.tag_name == \"$tag\") | \"\(.id) \(.draft)\"")

if grep -q ' false$' <<<"$releases"; then
  echo "$tag is already public; it is never replaced."
else
  while read -r id _; do
    if [[ -n $id ]]; then gh api --method DELETE "repos/$repo/releases/$id"; fi
  done <<<"$releases"
  bun scripts/app/release.ts notes > build/release-notes.md
  (cd "$out" && shasum -a 256 "$dmg" igor.dmg igor.apk > SHA256SUMS)
  gh release create "$tag" --repo "$repo" --draft --target "$commit" --title "igor $version" --notes-file build/release-notes.md \
    "$out/$dmg" "$out/igor.dmg" "$out/igor.apk" "$out/SHA256SUMS"
  # every file arrived, whole, before anyone can see it
  id=$(gh api --paginate "repos/$repo/releases?per_page=100" --jq ".[] | select(.tag_name == \"$tag\" and .draft) | .id")
  uploaded=$(gh api "repos/$repo/releases/$id" --jq '.assets[] | "\(.digest | ltrimstr("sha256:"))  \(.name)"' | sort)
  expected=$(cd "$out" && shasum -a 256 "$dmg" igor.dmg igor.apk SHA256SUMS | sort)
  if [[ $uploaded != "$expected" ]]; then
    printf 'GitHub has different files than were uploaded. Run the workflow again.\n%s\n' "$uploaded" >&2
    exit 1
  fi
  gh api --method PATCH "repos/$repo/releases/$id" -F draft=false -f make_latest=true --silent
  echo "Published https://github.com/$repo/releases/tag/$tag"
fi

trap 'echo "::error::igor $version is out, but installed apps don'\''t know yet. Run this workflow again to finish: it reuses the published files."' ERR
content=$(base64 -i "$out/appcast.xml" | tr -d '\n')
args=(-f branch=updates -f "message=igor $version" -f "content=$content")
# replacing a file needs the hash of what it replaces
current=$(gh api "repos/$repo/contents?ref=updates" --jq '.[] | select(.name == "appcast.xml") | .sha')
if [[ -n $current ]]; then args+=(-f "sha=$current"); fi
gh api --method PUT "repos/$repo/contents/appcast.xml" "${args[@]}" --silent
# a commit made by a workflow doesn't start a Pages build on its own
gh api --method POST "repos/$repo/pages/builds" --silent
trap - ERR

for _ in {1..40}; do
  if curl -fsSL "$feed?$RANDOM" 2>/dev/null | cmp -s - "$out/appcast.xml"; then
    echo "Installed apps will update to igor $version."
    exit 0
  fi
  sleep 15
done
echo "::warning::$feed doesn't show igor $version after 10 minutes. Look at the Pages builds of the repository."
