# Contributing

homeyform lives at [github.com/crusaider/homeyform](https://github.com/crusaider/homeyform). Bug
reports go to its issues (the form asks for what a report needs); for anything larger than a fix,
open an issue first so we can agree on the approach. Never paste an API key, an IP address or an
unredacted export anywhere; security issues go through [SECURITY.md](SECURITY.md).

## Setup

Node.js 22 or newer (CI runs 22 and 24 on Linux, macOS and Windows).

```sh
npm ci
npm run check     # type check, lint, format check, tests: the gate CI runs
```

| Script              | What it does                                                       |
| ------------------- | ------------------------------------------------------------------ |
| `npm run build`     | `tsc` to `dist/` (sources and tests)                               |
| `npm test`          | build, then `node --test` on `dist/test/**/*.test.js`              |
| `npm run typecheck` | `tsc --noEmit`                                                     |
| `npm run lint`      | ESLint (typescript-eslint, flat config: `eslint.config.js`)        |
| `npm run format`    | Prettier, applied                                                  |
| `npm run check`     | all of the above but `format`; must be green before a pull request |

The tests need no Homey: plan and apply run against an in-memory fake (`test/support/fake-homey.ts`).
To try the CLI against a real Homey, set `HOMEY_ADDRESS` and `HOMEY_TOKEN` and run
`node dist/src/shell/main.js export --out /tmp/scratch` — into a scratch directory.

## Style

- **A pure core, a thin shell.** `src/core` does no I/O (no `node:*` imports, enforced by ESLint)
  and returns expected failures as values (`Result`, `src/core/result.ts`). `src/shell` does the
  I/O (the Homey's API, the files, the terminal) and is the only place an exception is thrown.
  `src/core/plan/` computes a plan; `src/shell/execute-plan.ts` carries it out.
- **Functional, in plain TypeScript.** No classes. `readonly` data; never change an argument or
  module state; `const` (no `let` in the core). Discriminated unions with exhaustive `switch`. No
  FP library: a reader should need nothing but TypeScript.
- **Small modules with one job,** names that say what they do, and a comment where the _why_ is not
  obvious — especially a fact about the Homey's API: say whether it was measured on a Homey or taken
  from Athom's specification.
- **One runtime dependency, `yaml`,** pinned exactly: the files' text depends on it. Add another only
  with a reason in the commit message.
- **TypeScript is strict**, with `noUncheckedIndexedAccess` and `exactOptionalPropertyTypes`.
- **Two clients.** Reads go through a client that sends nothing but GET; every write apply may make
  is on the write client's list (`src/core/write-policy.ts`). A new kind of write is a new entry
  there, with a test.

## Tests and fixtures

- Every behaviour has a test; a change to the file format changes `test/fixtures/expected/` in the
  same commit, deliberately.
- **No data from a real house**, ever, not even in a commit you revert later: no real device, zone,
  Flow or variable names or ids, no addresses or host names, no person's names, no radio codes, no
  keys. Fixtures use invented names (see `test/fixtures/sample/` and `test/support/synthetic.ts`). A
  credential-like test value is assembled at run time, as `AUTH_VALUE` is.

## Commits and pull requests

Small and focused, with a message that says why. A pull request needs a green CI (`ci`); add a line
under "Unreleased" in `CHANGELOG.md` for a change users notice.

## Releasing

A release is a tag; the `release` workflow (`.github/workflows/release.yml`) publishes it to npmjs.

1. In a pull request: bump `version` in `package.json` (`npm version X.Y.Z --no-git-tag-version`,
   which updates `package-lock.json` too) and move `CHANGELOG.md`'s "Unreleased" entries under a
   heading `X.Y.Z - <date>`.
2. Merge it to `main`; CI must be green.
3. Tag the merge on `main` and push the tag (only maintainers may create `v*` tags):

   ```sh
   git switch main && git pull
   git tag -a vX.Y.Z -m "homeyform X.Y.Z"
   git push origin vX.Y.Z
   ```

4. Approve the `release` run for the environment `npm` on GitHub.
5. Approve the staged version on npmjs (the package's page, with 2FA): only then is it published.

The workflow checks that the tag is `v` + `package.json`'s version (and fails otherwise), runs
`npm ci && npm run check`, and runs `npm stage publish . --provenance --access public`; `prepack` builds
`dist/` afresh, so the tarball never holds a stale build. To see what a tarball will hold:
`npm pack --dry-run`. A version that is already published cannot be published again; a failed or
wrong release is fixed with a new version.

### What publishing needs

Publishing uses npm's [trusted publishing](https://docs.npmjs.com/trusted-publishers): the
workflow proves its identity to npmjs with GitHub's OIDC token, and no npm token is stored.

- **On npmjs**, in the `homeyform` package's settings, a trusted publisher of type GitHub Actions:
  owner `crusaider`, repository `homeyform`, workflow file `release.yml`, environment `npm`,
  allowed actions: `npm stage publish` only (direct `npm publish` stays off).
- **On GitHub**, in the repository's settings, an environment named `npm` with the maintainer as
  required reviewer and administrators not allowed to bypass it, restricted to tags `v*`
  (deployment branches and tags) so that only a release tag can publish.
- Nothing else: no `NPM_TOKEN` secret. The job has `id-token: write` only for itself.
