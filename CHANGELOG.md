# Changelog

All notable changes to homeyform are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

### Added

- "Beta testing" in the README: a step-by-step protocol, read-only first, and a beta report
  issue form.

## 0.3.1 - 2026-12-01

### Changed

- Releases are **staged** on npmjs (`npm stage publish`, trusted publishing with provenance): a
  version goes live only after a maintainer approves it on npmjs with 2FA, besides the approval of
  the `npm` environment on GitHub. No change to the tool itself.

### Fixed

- Two tests that failed on Windows (a temp path read as a regular expression; a directory name
  Windows cannot hold). The published package is unchanged by them.

## 0.3.0 - 2026-12-01

### Added

- `--prune-many` (plan and apply; implies `--prune`): apply refuses `--prune` when it would delete
  more than 10 objects, or more than a quarter of a kind the Homey has (a single delete never
  counts), unless it is given. plan shows the refusal as a warning.
- **flows.lock.yml records each Flow's id on the Homey** (both types; a standard Flow's entry is
  its id alone). plan uses it to refuse a file whose Flow was renamed in the Homey app since the
  last export ("export first"), and labels a delete candidate the lock has never seen "created in
  the Homey app since the last export". A lock without ids still works; apply fills them in, and
  the next export rewrites `flows.lock.yml` once with them.
- plan and export warn when `flows.lock.yml` is missing but there are Advanced Flow files (every
  card would be new: new keys on export, new uuids on apply).
- **`homeyform check`**: one read per kind plan reads, with OK, the scope a refusal means, or why
  the Homey is not reachable (an `https://` address that fails on the certificate gets a hint to
  use `http://<ip>`), then whether export and plan would work (on a line each when a key that
  may not read HomeyScript stops plan in a repository with scripts, but not export) and which
  scopes apply needs. A key refused on every request (401) is one line (mistyped, deleted or
  expired) rather than a scope per row. It never writes. Exit 0 ready, 1 not.
- **`homeyform init [dir]`**: a new repository, in four numbered steps: the address, a key to
  create (only the read-only boxes and _Apps_ for HomeyScript; the full table after the run and
  in `init --help`), the key pasted without echo (never a flag, never written), then check,
  `homey.yml` and `.gitignore`, the AI guide if wanted (`--ai claude|cursor|agents|none`, written
  where the assistant reads it, never over an existing file), export, a git commit if wanted, and
  plan. On a terminal, a `HOMEY_ADDRESS` or `HOMEY_TOKEN` already set is asked about before use.
  Literal secrets on the first export become a question: add the suggested rules to `homey.yml`
  (comments kept) and export again. A directory holding only what init writes (and `.env`, `.git`)
  is continued, keeping `homey.yml`. The next steps show how to keep the key for later runs
  (`read -rs`, or a `chmod 600` `.env`). Without a terminal: `--address` and `HOMEY_TOKEN`,
  `--git`.
- `templates/` is in the npm package (for `init --ai`), and so are `CONTRIBUTING.md` and
  `SECURITY.md`, which the README links to.
- The AI guide and the README advise a read-only key for an AI assistant, with `apply` run by a
  human with a separate key, and say why HomeyScript's `homey.app` weakens that.

### Changed

- **Flows and flow folders are managed only when `flows/` exists**, like every other kind: a
  missing `flows/` no longer makes every Flow and folder on the Homey a delete candidate.
- **File names work on Windows too:** `:*?"<>|` in a Flow's, folder's or script's name become `_`,
  and a name Windows reserves gets a `_` after it (`CON` → `CON_`). The next export renames such
  files once; **run export before the first plan or apply after upgrading** -- until then plan
  refuses a folder directory or script file whose name export no longer writes. Two Flows,
  folders or scripts whose files differ only in case or Unicode normalisation are an export error
  (one file on macOS and Windows), and export deletes before it writes, so a Flow renamed in case
  only is no longer lost there.
- **export goes on past a Flow it cannot read** (a card's device gone, an ambiguous device name,
  an id left after normalisation): a warning names the Flow and why, and its file and lock entry
  are left as they are. plan and apply leave such a Flow alone -- never compared, written or
  deleted, even with `--prune` -- and say so. One such card used to fail the whole export.
- **`--prune` never deletes what a Flow still uses:** a variable, alarm, virtual device, group or
  script named in any Flow file, or held by a Homey Flow this apply does not write from a file, is
  kept and listed with the reason. A Flow file among the paths that names a variable, alarm, device
  or group the Homey has but its file lacks is a plan error rather than a reference about to
  dangle.
- apply refuses `--prune` in a directory that has neither `zones.yml` nor `flows.lock.yml` (not
  one homeyform exported).
- `zones.yml`, `variables.yml`, `devices.yml` or `alarms.yml` that parses to something other than a
  list (or a zone whose `zones:` is not a list) is a plan error; it used to read as "none" and made
  everything of the kind a delete candidate.
- A zone is kept while a subzone of it stays, as while it holds a device; the root zone is never a
  delete candidate.
- apply refuses a `!secret NAME` whose environment variable is set but empty, as it refuses an
  unset one: an empty credential is never written to the Homey.
- `npm run build` makes `dist/src/shell/main.js` executable, so a checkout or `npm link` runs it
  by its path.
- The docs and messages name the address as `http://<the Homey's IP address>`: `https://` fails on
  the Homey's certificate.
- The header comment of `zones.yml`, `devices.yml`, `variables.yml` and `flows.lock.yml` points to
  the README's section on the file: the next export (or apply, for `flows.lock.yml`) rewrites
  those headers once.
- Updating a script (`PUT {code}`, no `version`) and the `{ id, name }` script arg of a `run`
  card are now measured on a Homey, no longer only taken from the specification.

## 0.2.0 - 2026-12-01

### Added

- **HomeyScript scripts are managed by plan and apply**, not only exported: `<scriptsDir>/<name>.js`
  is a script's code, matched by name. apply creates a script from a new file, updates a changed
  one's code, and deletes a script that has no file with `--prune` (never Athom's `example-*`
  scripts, nor a script a Flow file still runs). Scripts are written after alarms and before the
  Flows, so a Flow can run a script the same apply creates. Without a scripts directory, scripts
  are not managed. The key needs `homey.app` for scripts, for reading too; create and delete are
  measured on a Homey, update is not yet.
- **`@script(<name>)`:** a HomeyScript `run`/`runWithArg` card's `script` arg is written as
  `@script(<name>)` and resolved back on plan and apply; a script that is neither on the Homey nor
  in the files is a plan error.
- **`scriptsDir`** in `homey.yml`: the directory of HomeyScript's files (default `scripts`), for a
  repository whose `scripts/` holds something else. Scripts an earlier export wrote to `scripts/`
  stay there when you set it: move them (`git mv scripts/<name>.js <scriptsDir>/`).

### Changed

- plan and apply now read HomeyScript. When the key may not (403), script files among the paths
  and Flows that run a script are an error rather than skipped; otherwise plan warns. apply needs
  a key that may also write HomeyScript to change scripts (README, "API key").
- A Flow that runs a script (`run`/`runWithArg`) exports its arg as `@script(<name>)` instead of
  the raw `{ id, name, … }` object: the next export changes such Flow files once.

## 0.1.0 - 2026-11-29

The first release.

### Added

- `homeyform export`: a Homey's logic as readable YAML files -- Flows and Advanced Flows (one file
  per Flow, the directory is its folder), Logic variables, zones, flow folders, virtual devices,
  device groups and alarms -- with every id replaced by a name, and lock files that keep the ids
  and an Advanced Flow's card keys stable.
- `homeyform plan`: the difference between the files and the Homey, in the files' terms; nothing
  is written. Exit 2 when apply would write something.
- `homeyform apply`: the same plan, then the writes after you confirm. Paired hardware is never
  written; deletes need `--prune`.
- Literal secrets are refused at export: a value matching a `secrets:` rule in `homey.yml`, or a
  credential the built-in rules recognise, is written as `!secret NAME` or stops the export.
- Node.js 22 or newer; one runtime dependency (`yaml`).

### Settings

- **`HOMEY_ADDRESS` is required.** There is no default address; set it to the Homey's local Web
  API (`http://<address>[:port]`).
- **One API key, `HOMEY_TOKEN`,** for reading and writing alike. Give it the read scopes, plus the
  write scopes if you use `apply` (README, "API key").
- **Secrets come from the environment.** `!secret NAME` is read from the environment variable
  `NAME` at apply time; homeyform decrypts nothing itself. A `homey.yml` with a `secretsFile`
  setting is an error that says what to do instead (README, "Secrets").
- **`standardFlowFolder` is a setting.** The folder where standard Flows are expected is named in
  `homey.yml`; unset, there is no warning about standard Flows at all.
