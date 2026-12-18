---
summary: Step-by-step procedure to publish a beta release or a stable release
read_when:
  - publishing a beta release
  - publishing a stable release
  - recovering a release run that failed
---

# Release runbook

This runbook gives the steps to publish a release. A maintainer or an agent can
follow it. [The release reference](RELEASING.md) explains the checks that each
step satisfies.

In this runbook, `<version>` is the version without a `v`, for example
`0.11.7-beta.3`. `<previous-stable>` is the last stable version on npm.

- A beta release has a prerelease part, for example `-beta.3`. npm gets it
  with the `beta` tag.
- A stable release has no prerelease part. npm gets it with the `latest` tag.
  A stable release also needs the homepage promotion in step 7.

## Requirements

- `gh`, signed in as `10fra`, with the `repo` and `workflow` scopes. The
  release workflow refuses every other dispatcher.
- Node.js 22, npm, and Bun 1.4.0.
- A clean checkout of `origin/main`. Do not release from a checkout that
  contains changes from other work. Use a new worktree or a new clone.
- For a stable release only: access to the homepage repository and its
  promotion runbook.

## 1. Select the version

1. Read the published versions:

   ```sh
   npm view @1667-ai/cli dist-tags --json
   gh release list --repo 1667-ai/1667 --limit 10
   ```

2. Select a version that has no tag and no release.

A `v<version>` tag is permanent. The tag ruleset blocks each change and each
deletion. GitHub also keeps the name of each immutable release after a
deletion. If a release stops and you must change its source, use the next
version.

## 2. Prepare the version change

1. Make sure that the last CI run on `main` passed:

   ```sh
   gh run list --repo 1667-ai/1667 --branch main --workflow CI --limit 1
   ```

2. Create a branch from `origin/main`. Use the version digits in the name, for
   example `release-0117-beta3`:

   ```sh
   git fetch origin
   git switch -c release-<digits> origin/main
   ```

3. Install the dependencies:

   ```sh
   npm ci
   ```

4. Set the version in `package.json`, `package-lock.json`, and
   `tui/package.json`:

   ```sh
   npm version <version> --no-git-tag-version --ignore-scripts
   npm pkg set version=<version> --prefix tui
   ```

5. In `CHANGELOG.md`, add the heading `## <version> - <YYYY-MM-DD>` directly
   below `## Unreleased`. Use the UTC date. The entries of the release are then
   below the new heading, and `## Unreleased` has no entries.
6. Write the release notes into the build:

   ```sh
   npm run notes:write
   npm run notes:check-version -- <version>
   ```

7. Make sure that `git diff --stat` shows these five files only:
   `CHANGELOG.md`, `package-lock.json`, `package.json`,
   `shared/release-notes.ts`, and `tui/package.json`.
8. Commit the change with the subject `chore(release): <version>`.

## 3. Merge the version change

1. Push the branch.
2. Open a pull request with the title `chore(release): <version>`. The body
   must contain `Tracks #<issue>`, with an open issue of a change in this
   release. The `linked` check refuses a pull request without this line.
3. Wait for CI. These checks are required: `gate`, `packaged-darwin-arm64`,
   `packaged-linux-arm64`, `packaged-linux-x64`, `linked`, and `attribution`.
4. If a job fails or stops without a cause in the change, read its log. Then
   run the failed jobs again one time:

   ```sh
   gh run rerun <run-id> --repo 1667-ai/1667 --failed
   ```

   Known causes are a Windows smoke timeout, a Windows `waitpid` error, and a
   macOS runner that stops before its first step.
5. Squash-merge the pull request. Give the full head commit:

   ```sh
   gh pr merge <number> --repo 1667-ai/1667 --squash --match-head-commit <head-sha>
   ```

## 4. Tag and publish

1. Get the merge commit:

   ```sh
   gh pr view <number> --repo 1667-ai/1667 --json mergeCommit --jq .mergeCommit.oid
   ```

2. Tag the merge commit and push only the tag:

   ```sh
   git fetch origin
   git tag v<version> <merge-commit>
   git push origin refs/tags/v<version>
   ```

3. Start the release workflow:

   ```sh
   gh workflow run release-npm.yml --repo 1667-ai/1667 --ref v<version> -f version=<version>
   ```

4. Find the run and wait for it. A run takes approximately 30 to 40 minutes:

   ```sh
   gh run list --repo 1667-ai/1667 --workflow release-npm.yml --limit 1
   gh run watch <run-id> --repo 1667-ai/1667 --exit-status
   ```

## 5. Recover a failed run

Do not start a second run for the same version. A new run builds new
executables with different digests, and the publication ledger refuses them.

1. Read the log of the failed job:

   ```sh
   gh run view <run-id> --repo 1667-ai/1667 --log-failed
   ```

2. Run the failed jobs again in the same run:

   ```sh
   gh run rerun <run-id> --repo 1667-ai/1667 --failed
   ```

A second attempt usually completes these known failures:

- A `build-windows-x64` smoke timeout.
- A `publish` job that stops with "did not settle in time". Some packages can
  be on npm already. The second attempt publishes the remaining packages.
- A `publish` job that gets HTTP 500 from `uploads.github.com`.

If the second attempt also fails, stop and report the run to the maintainer.

## 6. Verify the publication

1. The npm tag names the new version. For a beta release, read `beta`. For a
   stable release, read `latest`:

   ```sh
   npm view @1667-ai/cli dist-tags --json
   ```

2. The GitHub release is immutable. A beta release is also a prerelease:

   ```sh
   gh release view v<version> --repo 1667-ai/1667 --json isImmutable,isPrerelease
   ```

3. The completion record exists and names the merge commit:

   ```sh
   git ls-remote --tags origin refs/tags/released/v<version>
   ```

A beta release is complete after this step.

## 7. Promote a stable release on the homepage

Do this section for a stable release only. The homepage serves the stable Shell
Installer and PowerShell Installer.

1. Follow `docs/promote-release.md` in the homepage repository.
2. In a 1667 checkout of `v<version>`, verify the upgrade from the previous
   stable release. The last command reads the homepage Installer, so run it
   after the deploy:

   ```sh
   npm ci
   (cd tui && bun install --frozen-lockfile)
   npm run release:verify-install-upgrade -- --from-version <previous-stable> --from-channel stable
   ```

## 8. Close the released issues

Do this section for a stable release only. Close each issue whose change is
in the stable release. These commands list the issue numbers from the merged
pull requests:

```sh
git fetch origin --tags
git log v<previous-stable>..v<version> --format=%b | grep -oE 'Tracks #[0-9]+' | sort -u
```

Close each issue with a comment that names the release:

```sh
gh issue close <issue> --repo 1667-ai/1667 --comment "Released in <version>."
```
