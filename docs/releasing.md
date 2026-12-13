# Releasing igor

A release is a new version in `package.json` on `main`, with its notes in `CHANGELOG.md`. GitHub Actions
does the rest: tests, builds, signs, notarizes and publishes the app for Mac, tells installed ones to update, and puts the
phone's app next to it.

- [Make a release](#make-a-release)
- [If it fails](#if-it-fails)
- [One-time setup](#one-time-setup)
- [When the certificate expires](#when-the-certificate-expires)
- [How it works](#how-it-works)
- [Try it without releasing](#try-it-without-releasing)
- [Plugins](#plugins)

## Make a release

1. Run `bun run audit`: it fails when a package igor or the phone's app uses has a serious known problem.
2. In `package.json`, raise `version` (like `0.2.0`; there are no betas).
3. In `CHANGELOG.md`, add a `## 0.2.0` section at the top: what changed for the people who use igor. It
   becomes the release's notes and what the update window shows.
4. If the phone's app changed, try it on a real phone: `bun run mobile:apk` builds it
   ([how](development.md#the-phones-app)). Signing in, a notification in the morning, a long answer, the keyboard, sharing a photo, a
   voice note, dark and light.
5. Get both onto `main`. The [release workflow](../.github/workflows/release.yml) starts by itself and takes
   about half an hour, mostly waiting for Apple.

What counts is whether that version is out, not which push changed it: one that a failed run left behind goes out with
the next push that touches `package.json`. The very first release isn't made by a push: after the
[setup](#one-time-setup), run the workflow by hand.

```sh
gh workflow run release.yml
```

## If it fails

Fix what it says and run it again (**Re-run failed jobs**, or the command above). That is always safe:

- Until everything is uploaded and checked, the release is a draft nobody sees. The next run replaces it.
- If the release is out but the update feed isn't, the next run only finishes the feed, with the same files.
- If everything is out, it does nothing.

A published version is never replaced. To fix a bad one, release a higher version. Deleting a release
doesn't take it out of the update feed.

## One-time setup

Needed once, by the owner of the repository. Steps 1 to 3 and 5 were done in December 2026. Until the first release is made by hand
(step 6), a push to `main` releases nothing.

**1. Make a place for the secrets** that only `main` can use:

```sh
cd igor
gh api -X PUT repos/DaniGuardiola/igor/environments/release -F "deployment_branch_policy[protected_branches]=false" -F "deployment_branch_policy[custom_branch_policies]=true"
gh api -X POST repos/DaniGuardiola/igor/environments/release/deployment-branch-policies -f name=main
```

**2. Add the Apple secrets.** GitHub can't show them again, so keep the originals. `gh` asks for each value, so none
ends up in your shell's history:

```sh
gh secret set APPLE_CERTIFICATE_PASSWORD --env release
gh secret set APPLE_SIGNING_IDENTITY --env release
gh secret set APPLE_TEAM_ID --env release
gh secret set APPLE_API_KEY_ID --env release
gh secret set APPLE_API_ISSUER --env release
base64 -i certificate.p12 | gh secret set APPLE_CERTIFICATE --env release
gh secret set APPLE_API_KEY --env release < AuthKey.p8
```

| Secret | What it is |
|---|---|
| `APPLE_CERTIFICATE` | The **Developer ID Application** certificate with its private key (a `.p12` file) |
| `APPLE_CERTIFICATE_PASSWORD` | The password of that file |
| `APPLE_SIGNING_IDENTITY` | The certificate's full name: `Developer ID Application: Name (TEAMID)` |
| `APPLE_TEAM_ID` | The part in brackets |
| `APPLE_API_KEY` | An App Store Connect **team** key, for notarizing (a `.p8` file) |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | Both shown next to that key in App Store Connect |

**3. Make a new key for updates.** It proves to installed apps that an update is yours. Make one just for igor:

```sh
openssl rand -base64 32 > igor-update-key.txt
gh secret set SPARKLE_PRIVATE_KEY --env release < igor-update-key.txt
```

Save what's in `igor-update-key.txt` in your password manager, then delete the file.
**Without this key, installed apps can never update again**, and GitHub won't show it to you.

**4. Make the key that signs the phone's app.** Android only installs an update signed with the key of the first one. Make it once, with a
long password, outside the repository (`keytool` comes with a JDK and asks for the password):

```sh
keytool -genkeypair -alias igor -keyalg RSA -keysize 4096 -validity 10000 -dname CN=igor -keystore igor-android.jks
base64 -i igor-android.jks | gh secret set ANDROID_KEYSTORE --env release
gh secret set ANDROID_KEY_PASSWORD --env release
```

Keep the file and its password in your password manager.
**Without this key, nobody can update the app**: everybody would have to remove it and install it anew.

**5. Publish the update feed's branch** with GitHub Pages:

```sh
git hash-object -w /dev/null
printf '100644 blob e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\t.nojekyll\n' | git mktree | xargs git commit-tree -m "The update feed goes here" | xargs -I % git push origin %:refs/heads/updates
gh api -X POST repos/DaniGuardiola/igor/pages -f "source[branch]=updates" -f "source[path]=/"
```

**6. Release**: `gh workflow run release.yml`. It starts by checking all of the above, and names what's missing.

**7. Then add igor to Homebrew**: [packaging/homebrew](../packaging/homebrew/README.md).

After the second release, check on a Mac with the first one that the update arrives by itself.

## When the certificate expires

The Developer ID certificate that signs igor is valid until **5 January 2028**. Nothing reminds you, so put it in your
calendar a month before. What is released by then goes on working and can still be downloaded; new versions can't be
signed. Make a new **Developer ID Application** certificate for the same team in Apple's developer portal, set
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD` and, if its name changed, `APPLE_SIGNING_IDENTITY` again (step 2
above), and change the date here. The update key stays: it has nothing to do with Apple.

## How it works

`.github/workflows/release.yml` runs these, in this order, in six jobs (those of the phone's app go on next to `build`):

| Job | Step | Where | What |
|---|---|---|---|
| `plan` | Is there something to release? | `scripts/app/release.ts plan` | Is this version out already, is it higher than what is, does it have notes |
| `setup` | Is everything set up? | `release.ts setup` | Every secret, Pages, and that the key is the one the published feed is signed with |
| `build` | Test and build | `build-server.ts`, `build-app.sh` | `build/igor.app`, signed ad hoc, and its programs are tried |
| `build-phone` | Build the phone's app | `mobile/scripts/apk.sh` | `igor-<version>.apk`, signed with Android's test key |
| `sign-phone` | Sign the phone's app | `mobile/scripts/sign.sh` | `igor.apk`, signed with yours |
| `release` | Sign, notarize, package | `release-package.sh` (`sign.ts`, `make-dmg.sh`) | Every program inside, from the inside out, with the hardened runtime and its entitlements from `macos/*.entitlements`; then the DMG. Apple's ticket is attached to both |
| | Sign the update feed | `release.ts feed` | `appcast.xml`: the published one, plus this version |
| | Publish | `release-publish.sh` | A draft, then public, then the feed |

Only `build` and `build-phone` run other people's code (dependencies, tests), and they have no secrets and can't write anything.
`release` and `sign-phone` get the apps from them on fresh machines, install no dependencies, and don't start anything that was built.

A release has `igor-<version>-arm64.dmg`, `igor.dmg` (the same file, for the link that always gets the newest:
`https://github.com/DaniGuardiola/igor/releases/latest/download/igor.dmg`), `igor.apk` for phones and `SHA256SUMS`.

The feed is `https://daniguardiola.github.io/igor/appcast.xml`, the one file on the `updates` branch. It is
signed, so igor ignores it if anyone else edits it, and so does the next release. Never change by hand:
the feed, its address, or the update key. Installed apps only know the ones they came with.

igor decides what's newer by its build number (`CFBundleVersion`): the number of commits on `main`, which must
go up with every release. The workflow refuses one that doesn't, so never rewrite `main`'s history once igor is out. The phone's app
has the same number (`versionCode`), and Android refuses a lower one, too.

## Try it without releasing

On your Mac, the same steps without Apple and without publishing (more in [development](development.md#build-the-app)):

```sh
bun app:server
bash scripts/app/build-app.sh
scripts/app/release-package.sh --ad-hoc   # build/release/igor.dmg, for this Mac only
```

Pull requests do the same ([app workflow](../.github/workflows/app.yml)), and keep the DMG for three days. To
open that one, allow it under **System Settings → Privacy & Security → Open Anyway**.

## Plugins

They go out on their own, not with the app: igor reads them from the branch `plugins`, every few hours. The
[publish workflow](../.github/workflows/plugins-publish.yml) brings it up to date with each push to `main` that touches `plugins/` or
`registry/`. There is nothing to set up: it makes the branch the first time.

- **One of igor's own** (`plugins/<id>/`): what is on `main` is what everybody gets. Raise `version` in its `igor.json` with every
  change, because its page shows it. The built-in ones (`"builtin": true`) come with the app.
- **Somebody else's** is a pull request with one file, `registry/<id>.json`. The
  [check workflow](../.github/workflows/plugins-check.yml) writes in its summary what's new in it: the code, what it can do, the hosts
  it reaches. Read that. Merging it approves exactly that version and no later one.
- **To pull one**, add it to `registry/pulled.json` on `main`, with why. The reason is shown to whoever has it:

  ```json
  { "holidays": "It sent what you asked to another company." }
  ```

  It stops in every igor within hours. Take the line out to allow it again.

`bun plugins publish <folder>` does the same on your Mac, into any folder. Serve that one, and an igor started with
`IGOR_PLUGINS=<its address>` reads it instead.
