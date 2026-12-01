# homeyform

Keep a [Homey](https://homey.app)'s logic as files: Flows, Advanced Flows, Logic variables, zones,
flow folders, virtual devices, device groups, alarms and HomeyScript scripts. `homeyform export`
writes them as readable YAML (scripts as JavaScript), you edit and review them like code,
`homeyform plan` shows what would change on the Homey, and `homeyform apply` makes it so.

```
homeyform export      the Homey  ->  files
homeyform plan        files vs the Homey: a diff, nothing written
homeyform apply       files  ->  the Homey, after you confirm
```

It talks to the Homey's local Web API on your network. Paired hardware is never changed: devices
are only referred to, by zone and name.

**Status:** a hobby project, tested on one Homey Self-Hosted Server so far. Homey Pro (2023) has
the same local API and is expected to work, but has not been tried. Read "A safe first run" before
you apply anything.

## Why homeyform?

- **History and review.** A Flow is a file with readable diffs, so changes can be reviewed like
  code, made in the app or in the files. Run `export` on a schedule and commit the result: the git
  history shows what changed in the app, and when.
- **Previewed changes.** `plan` shows exactly what `apply` would write, in the files' terms.
  Nothing is written without your confirmation, and if any reference in the files does not resolve
  (a device, a variable, a Flow that does not exist), apply stops before the first write and lists
  every problem.
- **Names, not ids.** In the files a device is its zone and name, a variable or a Flow its name.
  If you re-pair a device (it gets a new id, and every Flow that used the old one breaks) and give
  the new one the same name and zone, `apply` points the Flows back at it. This works when the
  files were exported before the re-pair, the old device is gone (deleted, not just unreachable),
  and the new device offers the same flow cards.
- **A head start on a new Homey.** A backup does not restore on another model; these files carry
  the logic over: zones, variables, alarms, virtual devices, groups, scripts and Flows. Re-pair the
  devices there first, with the same names and zones, install the same apps, and name the
  top-level zone and the users as before. Devices themselves, app settings, moods, webhook URLs
  (they contain the Homey's id) and favourites do not carry over.

What it does **not** do:

- **It does not know which flow cards exist or what arguments they take.** A card id or an
  argument that is wrong passes `plan` and fails at `apply`, when the Homey refuses it.
- **`apply` is not a transaction.** Changes are written one by one; if a write fails halfway, the
  ones before it stay. Run `plan` again to see what is left.
- **It has seen one Homey.** Tested on one Homey Self-Hosted Server so far.

## Requirements

- Node.js 22 or newer.
- A Homey with the local Web API: **Homey Pro** or **Homey Self-Hosted Server**. Homey Bridge
  (Homey Cloud) has no local API and is not supported.

## Install

```sh
npm install --global homeyform
```

or into the repository that holds your Homey's files, with `npm install --save-dev homeyform` and
`npx homeyform …`.

## Getting started with init

`homeyform init` sets up a new repository for your Homey in one go:

```sh
homeyform init my-homey          # a new or empty directory
```

It goes in four numbered steps: the Homey's address; an API key to create in the Homey web app
(it shows only the boxes a first run needs: each read-only scope, and _Apps_ only if you use
HomeyScript -- the full table is under "API key" and in `homeyform init --help`); the key, pasted
at the prompt without being shown; and then check, export and plan. The check reads every kind
before anything is written. Then init writes `homey.yml` (every setting as a commented example)
and a `.gitignore`, runs the first export, offers to `git init` and commit it, and runs `plan`,
which must say `No changes`.

- `--address URL`: the address, instead of the question.
- **From the shell:** on a terminal, a `HOMEY_ADDRESS` or `HOMEY_TOKEN` already set is a question
  ("HOMEY_TOKEN is set in this shell. Use it? [Y/n]"); `n` asks for a new one. Without a terminal
  they are used as they are. The key is never a command-line flag.
- **A key the Homey refuses on every request** (401) is one line: mistyped, deleted or expired.
- **Literal secrets:** when the first export refuses a credential in clear (see "Secrets"), init
  shows where (never the value) and the `homey.yml` rules that hide it, and asks whether to add
  them; yes appends them to `homey.yml`, its comments kept, and exports again. Without a terminal,
  or when no rule can fix a finding, it stops with the instructions.
- **Run it again to continue:** a directory that holds only files init writes (`homey.yml`,
  `.gitignore`, the AI guide) and `.env` or `.git` is continued, not refused; an existing
  `homey.yml` is kept as it is. A directory with anything else, an export's files included, is
  refused (to export into an existing repository, run `homeyform export` there).
- `--ai claude|cursor|agents|none`: whether an AI assistant will edit Flows here; on a terminal
  init asks. The guide (`templates/AI_GUIDE.md`, see "Using an AI assistant to edit Flows") is
  written where the assistant reads it: `CLAUDE.md` (Claude Code), `.cursor/rules/homeyform.mdc`
  (Cursor), `AGENTS.md` (another).
- `--git`: git init and commit without asking. git's own identity is used; init never sets one.
- Without a terminal, init needs `--address` (or `HOMEY_ADDRESS`) and `HOMEY_TOKEN`.

**The key for later runs.** init never writes the key. Every command reads it, and the address,
from the environment:

```sh
# in this shell: paste the key, then Enter (not shown, not in the shell history)
read -rs HOMEY_TOKEN && export HOMEY_TOKEN HOMEY_ADDRESS=<the address>
```

Or keep them in a `.env` file in the repository (init's `.gitignore` keeps it out of git):

```sh
export HOMEY_ADDRESS=<the address>
export HOMEY_TOKEN=<the key>
```

Then `chmod 600 .env`, and load it with `. ./.env` before a run. Each line needs `export`; a file
of plain `NAME=value` lines loads with `set -a; . ./.env; set +a`. The key is then in clear on
disk: whoever can read the file can use it. A password manager avoids that (see "Secrets").

Make a backup of the Homey before you apply anything. The steps below are the same first run by
hand.

## A safe first run

1. **Make a backup of the Homey** in the Homey app before you apply anything.
2. **The address.** homeyform needs the Homey's local address as `http://<ip>` (add `:<port>` if
   it is not 80). Use `http`, not `https`: the Homey's certificate is not valid for its IP address,
   and the request fails. The IP address is shown in the Homey app's settings, or in your router's
   list of connected devices.
3. **A read-only API key.** In the Homey web app (my.homey.app): _Settings → API keys → New API
   key_, with the read-only scopes listed under "API key". If you use HomeyScript, add the full
   _Apps_ scope too: without it, plan reports every Flow that runs a script as an error. `export`
   and `plan` cannot write with any key (their client sends nothing but GET requests), but a key
   that may not write is the safe start.
4. **The environment:**

   ```sh
   export HOMEY_ADDRESS=http://<ip>                # http, not https; with :port if not 80
   read -s HOMEY_TOKEN && export HOMEY_TOKEN     # paste the key; it stays out of shell history
   ```

5. **Export into a new directory** (a git repository is the point):

   ```sh
   mkdir my-homey && cd my-homey && git init
   homeyform export
   git add . && git commit -m "First export"
   ```

6. **Plan:** `homeyform plan` must say `No changes: the Homey matches the files.` If it does not,
   the files do not round-trip for your Homey: please open an issue (see "Contributing") rather
   than apply.

From there: edit a file (for example `enabled: false` in a Flow), run `homeyform plan` to see the
change, and `homeyform apply` with a key that may write (below) to make it. Run `homeyform export`
again whenever the Homey was changed in the app; the diff in git is what changed.

## Beta testing

homeyform has run on one Homey Self-Hosted Server. Reports from a **Homey Pro (2023)** or a **Homey
Pro mini** are what it needs most: they have the same local API, but nobody has tried them yet. The
steps go cheapest first; stop wherever you like and report how far you got with the
[beta report form](https://github.com/crusaider/homeyform/issues/new?template=beta-report.yml).
Steps 1-4 only read.

1. **A backup** of the Homey in the Homey app.
2. **`homeyform check`** with a read-only key (see "A safe first run" for the address and the key).
3. **`homeyform export`** into a new, empty directory.
4. **`homeyform plan`** in that directory. It must say `No changes: the Homey matches the files.`
   Any diff means a Flow or a setting has a shape on your Homey that homeyform does not reproduce:
   that diff is the most useful thing you can report. **Read the warnings too:** a Flow homeyform
   cannot read (a card whose device is gone, an ambiguous name) is left out with a `warning:`
   line, and plan still ends with "No changes".
5. **HomeyScript**, if you use it: the same check, export and plan with the full _Apps_ scope added
   to the key.
6. **A write, in a test folder only**, with a key that may write Flows (full _Flows_ scope):
   - create `flows/homeyform-test/`, copy a standard Flow's file into it, give it a new `name:` and
     set `enabled: false`;
   - `homeyform plan flows/homeyform-test`, then `homeyform apply flows/homeyform-test`: the folder
     and the disabled Flow appear in the app;
   - delete the file, then `homeyform apply --prune flows/homeyform-test`: both are gone again.
7. **A virtual device or a group** in `devices.yml` (see "devices.yml"), applied and pruned the same
   way.

Not measured outside the Self-Hosted Server, and worth a line in the report when you see them:
pairing a virtual device, device groups, the HomeyScript version, alarms (they may be per user on
a Pro: run `plan --prune` and read the alarm lines before you prune alarms) and a slow Homey (each
request times out after 20 s).

## Commands

```
homeyform export [--out DIR] [--values]
homeyform plan   [--dir DIR] [paths…] [--prune] [--prune-many]
homeyform apply  [--dir DIR] [paths…] [--yes] [--prune] [--prune-many]
homeyform check  [--dir DIR]
homeyform init   [dir] [--address URL] [--ai claude|cursor|agents|none] [--git] [--help]
```

- `check`: can this address and key export and plan? One read per kind (zones, devices, Flows,
  Advanced Flows, flow folders, Logic variables, alarms, users, HomeyScript scripts), with OK, the
  scope a refusal means, or why the Homey is not reachable; a key refused on every request (401)
  is one line instead (mistyped, deleted or expired). A key that may not read HomeyScript is
  a note, not a failure, unless the repository in `--dir` has script files or a Flow that runs a
  script: then export still works (it skips scripts) but plan does not, and check says so on a
  line each. It never writes, so it cannot check apply's scopes: it lists them. Exit 0 when export
  and plan would work, 1 otherwise.
- `init`: see "Getting started with init".

- `--out`, `--dir`: the repository's root (default: the current directory; `check` reads no
  repository without `--dir`).
- `--values`: export writes the variables' _current_ values as `initial`. Without it, a variable
  already in `variables.yml` keeps its `initial` (a value is runtime state, not configuration).
- `paths…`: limit plan and apply to files or directories, relative to `--dir`: `flows`,
  `flows/Lights/Evening.advancedflow.yml`, `variables.yml`. A path that selects nothing is an
  error, never "no changes".
- `--prune`: delete what is on the Homey but has no file (Flows, flow folders, variables, virtual
  devices, groups, alarms, HomeyScript scripts, zones). Without it, those are listed as delete
  candidates and left alone. With paths, only what lies inside them can be deleted. A kind whose
  file or directory is missing (`flows/` included) is not managed: nothing of it is deleted. apply
  refuses `--prune` in a directory with neither `zones.yml` nor `flows.lock.yml`.
- `--prune-many`: `--prune`, also when it would delete more than 10 objects, or more than a
  quarter of a kind; without it apply refuses such a run (plan says so).
- `--yes`: apply without the question. Without a terminal and without `--yes`, apply refuses.

Exit codes: plan 0 (nothing to apply), 2 (changes), 1 (error); apply 0 (applied, or nothing to
do), 3 (declined), 1 (error); check 0 (ready), 1 (not); init 0 (plan says no changes), 1
(anything else); 64 for a missing or unknown command, and for init's wrong arguments. An unknown
option is an error (1).

> **Careful with `--prune`.** It deletes everything on the Homey that has no file, including a
> Flow, variable or alarm someone created in the app since your last export. Run `homeyform
> export` first (and review the diff), then `plan --prune`, and read every delete line before you
> apply.

## API key

Homey API keys have scopes. In my.homey.app each scope is offered by its name, with a read-only
variant; homeyform uses one key, in `HOMEY_TOKEN`, for every command.

| In the app | Scope id                                     | export / plan | apply  |
| ---------- | -------------------------------------------- | ------------- | ------ |
| Zones      | `homey.zone.readonly` / `homey.zone`         | read-only     | full   |
| Devices    | `homey.device.readonly` / `homey.device`     | read-only     | full   |
| Flows      | `homey.flow.readonly` / `homey.flow`         | read-only     | full   |
| Logic      | `homey.logic.readonly` / `homey.logic`       | read-only     | full   |
| Alarms     | `homey.alarm.readonly` / `homey.alarm`       | read-only     | full   |
| Users      | `homey.user.readonly`                        | read-only     | read-only |
| Apps       | `homey.app`                                  | full (HomeyScript only) | full (HomeyScript only) |

- **HomeyScript needs the full _Apps_ scope (`homey.app`), even to read:** the Homey refuses
  `homey.app.readonly` for scripts. Without it, export skips scripts with a warning; plan and apply
  then report script files, and Flows that run a script (`@script(…)`), as errors rather than
  compare them. Leave it out if you do not use HomeyScript.
- A full scope includes reading. A key with only the write scopes cannot read users, which plan
  needs: keep _Users_ read-only in it.
- A refused write names the scope the key lacks.

## The files

```
homey.yml                 optional settings
zones.yml                 the zone tree
variables.yml             Logic variables
devices.yml               virtual devices and device groups (configuration, unlike paired hardware)
devices.lock.yml          every device: zone path + name -> id, class, driver (written by export)
alarms.yml                alarms
flows/<folder path>/<name>.flow.yml           a standard Flow
flows/<folder path>/<name>.advancedflow.yml   an Advanced Flow
flows.lock.yml            per Flow: its id on the Homey; per Advanced Flow: card key -> the card's id
scripts/<name>.js         a HomeyScript script, its code (the directory is homey.yml's scriptsDir)
```

- **Export owns these files.** It writes them, and deletes the files of Flows and scripts that no
  longer exist. Comments are not kept: each file but the Flows and scripts gets a fixed header, and a comment
  written by hand is gone at the next export. Write notes into a Flow as a note card instead.
- **An empty kind is `[]`**: "none", not "not managed". A kind whose file does not exist is not
  managed at all.
- **File names** are the Flow's (or folder's, or script's) name with `/`, `\`, control characters
  and `:*?"<>|` replaced by `_`, leading spaces and trailing spaces and dots trimmed, and a name
  Windows reserves followed by `_` (`CON` → `CON_`), so the files work on Linux, macOS and
  Windows. A Flow's exact name is its `name:`; a script's name is its file name. There is one Flow
  per name: `X.flow.yml` beside `X.advancedflow.yml` is an error. Two names whose files differ
  only in case or Unicode normalisation are an export error (one file on macOS and Windows).
- **Flow folders are directories.** Moving a file to another directory moves the Flow to that
  folder; a missing folder is created. A renamed directory is a new folder (the old one is pruned
  with `--prune` once it is empty).
- **Values are runtime state.** A variable's current value and an alarm's on/off switch are never
  compared or written. Card positions (`x`, `y`) are exported, rounded to a 20 px grid, but plan
  ignores them: the layout belongs to the app.
- Keys are written in a fixed order and lists sorted, so the Homey's own ordering is never a diff.

### zones.yml

```yaml
- name: House
  icon: home
  zones:
    - name: Garden
      icon: garden
    - name: Ground Floor
      icon: default
      zones:
        - name: Kitchen
          icon: kitchen
        - name: Lounge
          icon: livingRoom
```

A zone is matched by its path (`House/Ground Floor/Kitchen`). apply creates zones and changes an
icon; it never renames a zone and cannot create a second top-level zone.

### variables.yml

```yaml
- name: dashboardAuthHeader
  type: string
  initial: !secret DASHBOARD_AUTH_HEADER
- name: morningBrightness
  type: number
  initial: 0.8
- name: vacationMode
  type: boolean
  initial: false
```

`initial` is the value a new variable is created with. An existing variable's value is never
written; a change of `type` is an error.

### devices.yml

```yaml
- name: Guest Mode
  zone: House
  driver: homey:virtualdrivervirtualsocket:driver
  class: socket
- name: Lounge Lights
  zone: House/Ground Floor/Lounge
  group: { class: light, members: [ Floor Lamp, Lounge Lamp ] }
- name: Nap Time
  zone: House/Upper Floor/Nursery
  driver: homey:virtualdrivervirtualbutton:driver
  class: button
```

Only virtual devices (sockets, buttons) and device groups: they are configuration. A group's
members are named alone, since they must be in the group's zone; a `light` group takes devices of
class `light` or with `virtualClass: light`. An entry at a paired device's zone and name is an
error. `devices.lock.yml` lists every device with its id, for a reader; nothing reads it back.

### alarms.yml

```yaml
- name: Wake Up
  time: "06:30"
  weekdays: [monday, tuesday, wednesday, thursday, friday]
```

### An Advanced Flow

```yaml
name: Lounge Motion Light
enabled: true
cards:
  c1:
    type: action
    card: "on"
    device: { zone: House/Ground Floor/Lounge, name: Lounge Lamp }
    x: 800
    y: 0
  c2:
    type: condition
    card: homey:app:com.athom.homeyscript:run
    args: { script: "@script(Is Dark Outside)" }
    x: 400
    y: 0
    outputTrue: [c1]
  c3:
    type: trigger
    card: alarm_motion_true
    device: { zone: House/Ground Floor/Lounge, name: Motion Sensor }
    x: 0
    y: 0
    outputSuccess: [c2]
```

- **Card keys** `c1`, `c2`, … stand for the cards' ids on the Homey. A key is kept for good
  (`flows.lock.yml`), so a card moved in the app changes its `x`/`y` and nothing else. A card you
  add needs a key that is not in the lock yet (the lock's `next` is a safe choice); a removed
  card's key is never handed out again.
- **A card's fields**, in this order: `type` (`trigger`, `condition`, `action`, `delay`, `any`,
  `all`, `start`, `note`), `card`, `device` or `zone` (the card's owner), `inverted`, `droptoken`,
  `input`, `args`, `delay`, `duration`, `color`, `value`, `x`, `y`, and the outputs.
- **Outputs** list the cards that follow: `outputSuccess`, `outputTrue` / `outputFalse` (a
  condition), `outputError` (when the card fails). An `all` card waits for its inputs:
  `input: [c4::outputSuccess, c5::outputSuccess]`.
- **`card`:** a device's or zone's card is the card's own id (`"on"`, `dim`, `alarm_motion_true`)
  with `device:` or `zone:` beside it. Homey's own cards keep their full id
  (`homey:manager:cron:sunset`), and so do apps' cards (`homey:app:<app id>:…`), which are the same
  on every Homey with the app.
- **A Start block** (`type: start`, no `card`) is what lets another Flow start this one: begin an
  Advanced Flow that other Flows start with a Start block whose `outputSuccess` is wired, not with
  a _This Flow is started_ trigger card (the Homey does not start such a Flow from another one).
- **A note** is `type: note` with `color` and `value` (the text).

```yaml
c13:
  type: delay
  args: { delay: { multiplier: 60, number: "30" } }
  x: 1200
  y: 0
  outputSuccess: [c2]
c14:
  type: note
  color: green
  value: Turns the lounge lamp up slowly at sunrise, unless vacationMode is on.
  x: -260
  y: 400
c15:
  type: start
  x: 0
  y: 0
  outputSuccess: [c12]
```

### A standard Flow

```yaml
name: Wind Down
enabled: true
trigger:
  card: homey:manager:flow:programmatic_trigger
conditions:
  - card: onoff
    device: { zone: House, name: Guest Mode }
    group: group1
    inverted: true
actions:
  - card: "off"
    device: { zone: House, name: Guest Mode }
    group: then
    delay:
      multiplier: 1
      number: "5"
  - card: homey:manager:notifications:create_notification
    group: else
    args: { text: Already off }
```

A standard Flow keeps the order of its conditions and actions. `group` is the condition's group
(`group1`, …) or the action's branch (`then`, `else`).

### References

Every id is replaced by a name, and resolved back on plan and apply:

| What                                   | In the file                                                          |
| -------------------------------------- | -------------------------------------------------------------------- |
| a device (a card's owner)              | `device: { zone: House/Ground Floor/Kitchen, name: Kitchen Spots }`  |
| a zone (a card's owner)                | `zone: House/Ground Floor`                                           |
| a Logic variable (arg `variable`)      | `variable: "@var(vacationMode)"`                                     |
| a user (arg `user`)                    | `user: "@user(Test User)"`                                           |
| an alarm (arg `alarm`)                 | `alarm: "@alarm(Wake Up)"`                                           |
| a HomeyScript script (arg `script`)    | `script: "@script(Is Dark Outside)"`                                 |
| a Flow to start (arg `flow`)           | `flow: Mark Done` (its name, of either type)                         |
| a variable inside text                 | `[[var:dashboardUrl]]`                                               |
| a device capability inside text        | `[[device:House/Ground Floor/Kitchen\|Kettle\|onoff]]`               |
| a card's own token inside text         | `[[trigger:c3:tag]]`, `[[card:c1:error]]`                            |
| a droptoken: a variable                | `droptoken: { variable: vacationMode }`                              |
| a droptoken: a device capability       | `droptoken: { device: { zone: House, name: Guest Mode }, capability: onoff }` |
| a droptoken: a card's token            | `droptoken: trigger:c1:tag`                                          |

- A device is identified by its zone path **and** name, since names repeat across zones (a
  _Motion Sensor_ in every room). The zone path is the full path from the top-level zone.
- `@var(…)`, `@user(…)` and a bare Flow name are read only in args named `variable`, `user` and
  `flow` of Homey's own cards; `@alarm(…)` only in the alarm cards' `alarm` arg; `@script(…)` only
  in HomeyScript's `run` and `runWithArg` cards. Elsewhere such text is left as it is.
- **A rename in the app breaks the reference:** plan reports it as unresolved rather than guess.
  Rename in the files and apply, or rename in the app and export.
- A reference to something the same apply creates (a new variable, virtual device, alarm, script
  or Flow) resolves.

### Lock files

`flows.lock.yml` holds, per Flow file, the Flow's id on the Homey, and per Advanced Flow file
also each card key's id on the Homey and `next`, the first key never used. plan uses a Flow's id
to notice a Flow renamed in the Homey app since the last export. `devices.lock.yml` is the map
from zone and name to device id. Both are written by homeyform (export, and apply for
`flows.lock.yml`) and committed with the files. **Never edit them by hand.** Moving a Flow file to
another directory is fine: plan and apply carry its lock entry over.

```yaml
flows/Lounge Motion Light.advancedflow.yml:
  id: 4e2b9c71-58d3-4f0a-b6e1-93a7c2d0f845
  next: 4
  cards:
    c1: c73e2a5f-4b8d-4eab-9f36-9a5dab2c8e43
    c2: b62d1f4e-3a7c-4d9a-8e25-8f4c9a1b7d32
    c3: a51c0e3d-2f6b-4c89-9d14-7e3b8f0a6c21
flows/Wind Down.flow.yml:
  id: 6f1d3b84-2c5a-4e97-a0b3-58e2d7c9f164
```

### HomeyScript scripts

`scripts/<name>.js` is a script's code, verbatim; its file name is its name. apply creates a
script from a new file and updates a changed one's code. Athom's `example-*` scripts are neither
exported nor deleted. Scripts are managed only when the scripts directory exists.

## homey.yml

Every key is optional.

```yaml
secrets:
  - name: HUB_BASIC               # written as `!secret HUB_BASIC`
    pattern: 'Authorization:'     # a JavaScript regular expression, tested against every string value
  - name: HUB_TOKEN
    variable: hubToken            # or: this Logic variable's value, whatever it is
standardFlowFolder: Voice         # warn about standard Flows outside this flow folder
scriptsDir: homeyscripts          # where HomeyScript's scripts are (default: scripts)
```

- **`secrets`:** values that must never be written to a file (see "Secrets").
- **`standardFlowFolder`:** if you keep standard Flows for a reason (for example, voice assistants
  show starred standard Flows as scenes, but not Advanced Flows), name their folder here; export
  and plan then warn about a standard Flow anywhere else. Unset: no warning.
- **`scriptsDir`:** the directory, relative to the repository's root, that holds HomeyScript's
  scripts; default `scripts`. Set it when `scripts/` holds something else: export then writes and
  deletes `*.js` only there. It must lie inside the repository and not under `flows/`.

## Secrets

A value that must not be in a file is written as `!secret NAME`, by export following the
`secrets:` rules of `homey.yml`, or by hand. **apply reads it from the environment variable
`NAME`**, the same way it reads `HOMEY_TOKEN`. export and plan never need the values.

```sh
# values in a SOPS-encrypted dotenv file:
sops exec-env secrets/homey.sops.env 'homeyform apply'

# values in 1Password: a .env file of references
op run --env-file=homey.env -- homeyform apply

# or by hand, for one run:
HUB_BASIC="$(cat ~/.hub-header)" homeyform apply
```

- **Export refuses a literal secret.** If a file would hold a match of a rule's pattern, or a
  credential the built-in rules recognise (an `Authorization: Basic|Bearer …` header value, a long
  `Bearer …` token), export writes nothing and lists each match by location, never the value, with
  the `homey.yml` rule that fixes it.
- Every `!secret` name the planned changes need must be set, to a value that is not empty, or
  apply lists the names that are not and stops before the question and before any write.
- Only the names the files use are read from the environment. `HOMEY_*` names are homeyform's own
  and are refused as `!secret` names, so the Homey's key can never end up in a Flow.
- A value goes into the request body and nowhere else: not into an argument, a file, a URL or the
  output, from which the values are also redacted.

## Safety

- **Paired hardware is never written.** apply never renames, moves, deletes or controls a paired
  device. Only virtual devices and device groups listed in `devices.yml` are created, changed or
  deleted.
- **export and plan cannot write:** their client refuses anything but a GET before it reaches the
  network. apply writes through a separate client that refuses anything not on its list (there is
  no route that runs a Flow or a script, or changes a variable's value).
- **No write before you confirm,** and none at all if a reference in the selected files does not
  resolve.
- **Deletes need `--prune`.** A zone that still holds a device or a subzone, the root zone, a
  folder that is not empty, and a variable, alarm, virtual device, group or script a Flow still
  uses are never deleted.

## Using an AI assistant to edit Flows

[`templates/AI_GUIDE.md`](templates/AI_GUIDE.md) is a set of instructions to copy into your own
repository (as `CLAUDE.md`, `AGENTS.md` or whatever your assistant reads), so that an AI edits the
files safely: no applies, no invented names or cards, a `plan` you read before anything reaches the
Homey.
`homeyform init --ai …` writes it for you. If the assistant's file is already there, a short
section pointing to `AI_GUIDE.md` is appended and the guide is written as `AI_GUIDE.md`; no file
is ever overwritten.

**Give the assistant a read-only API key** and run `apply` yourself with a separate key that may
write: that, not the guide's rules, is the real protection. The caveat: HomeyScript needs the full
_Apps_ scope (`homey.app`) even to read, so an assistant that must `plan` a repository with scripts
gets a key that could in principle write through the app's API (run or change scripts, manage
apps), although homeyform itself only reads with it. Without scripts, the read-only scopes suffice.

## Contributing

Bug reports and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Never paste an
API key, your IP address or an unredacted export into an issue. Security issues: see
[SECURITY.md](SECURITY.md). The changes in each version are in [CHANGELOG.md](CHANGELOG.md).

## Licence

MIT, see [LICENSE](LICENSE).

Homey is a trademark of Athom B.V. This project is not affiliated with or endorsed by Athom.
