# Editing this Homey's files

<!--
A template from homeyform (https://github.com/crusaider/homeyform). `homeyform init --ai …` writes
it where your assistant reads it; or copy it into the repository that holds your Homey's files, as
CLAUDE.md, AGENTS.md or whatever your assistant reads, and adjust it.
-->

This repository holds a Homey's logic as files, managed with
[homeyform](https://github.com/crusaider/homeyform): `homeyform export` writes them from the Homey,
`homeyform plan` compares them with the Homey, `homeyform apply` writes them to it. You edit the
files and run `plan`; a human reads the plan and applies it.

## Rules

- **Never run `homeyform apply`**, with or without `--yes`, and never use `--prune` or
  `--prune-many`. Applying is the human's step.
- **Never run `homeyform export` while there are edits that have not been applied.** Export writes
  the Homey's state over the files and your edits are gone. Check `git status` first.
- **Never edit `flows.lock.yml` or `devices.lock.yml`.** homeyform writes them.
- **Never invent a name.** Every device, zone, variable, alarm, user, script and Flow a file
  refers to must exist: look it up in `devices.lock.yml` (devices, by zone and name),
  `zones.yml`, `variables.yml`, `alarms.yml`, the script files and the Flow files. Names are exact,
  including case, spaces and punctuation.
- **Never invent a card id or its arguments.** homeyform does not know which flow cards exist or
  what they take: a wrong card passes `plan` and fails when the human applies. Copy the card's
  shape (`card`, `args` and their values) from a Flow in this repository that already uses it. If
  no Flow uses the card, say so and ask, rather than guess.
- **Do not rename** a Flow, variable, zone or anything else unless asked: a rename is a new object
  and the old one becomes a delete candidate.
- **A new Flow starts with `enabled: false`.** The human enables it after trying it.
- **A secret is `!secret NAME`, never a value.** Never write a key, token, password or
  `Authorization` header into a file. The value comes from the environment at apply time.
- **No YAML comments:** the next export removes them. Put an explanation into an Advanced Flow as a
  note card (`type: note`, `color`, `value`).

## The API key

The key in `HOMEY_TOKEN` that you run `plan` with should be a **read-only** API key; the human runs
`apply` with a separate key that may write. That separation, not the rules above, is what keeps an
assistant from changing the Homey. One caveat: HomeyScript needs the full _Apps_ scope
(`homey.app`) even to read, so in a repository with scripts your key could in principle run or
change scripts through the app's API, although homeyform only reads with it. Without scripts, the
read-only scopes suffice.

## The format, in brief

- One file per Flow: `flows/<folder>/<name>.advancedflow.yml` or `….flow.yml` (standard). The
  directory is the Flow's folder; `name:` is its exact name. One Flow per name.
- An Advanced Flow has `name`, `enabled` and `cards`, keyed `c1`, `c2`, …. A new card needs a key
  not used in that Flow before: take `next` for the Flow from `flows.lock.yml` and count up (read
  the lock, never write it). Give it `x`/`y` near its neighbours.
- A card: `type` (`trigger`, `condition`, `action`, `delay`, `any`, `all`, `start`, `note`),
  `card`, `device: { zone: <full zone path>, name: <device name> }` or `zone: <path>` for a device's
  or zone's card, `args`, `x`, `y`, and outputs: `outputSuccess`, `outputTrue`/`outputFalse` (a
  condition), `outputError` — each a list of card keys. An `all` card has
  `input: [cN::outputSuccess, …]`.
- An Advanced Flow that another Flow starts begins with a `type: start` card (no `card`), not with
  a "This Flow is started" trigger.
- References: `"@var(<variable>)"`, `"@user(<user>)"`, `"@alarm(<alarm>)"`,
  `"@script(<script>)"` in args of those names; a Flow to start is `flow: <its name>`. Inside text:
  `[[var:<variable>]]`, `[[device:<zone path>|<device>|<capability>]]`, `[[trigger:cN:tag]]`,
  `[[card:cN:error]]`.
- Variables, alarms, zones, and virtual devices and device groups are lists in `variables.yml`,
  `alarms.yml`, `zones.yml` and `devices.yml`. A HomeyScript script is `scripts/<name>.js` (or
  `homey.yml`'s `scriptsDir`).
- Positions are ignored by `plan`; the layout belongs to the app.

## The workflow

1. Edit the files.
2. Run `homeyform plan <the paths you changed>`, for example
   `homeyform plan "flows/Lights/Evening.advancedflow.yml" variables.yml`.
3. Read the exit code: **0** nothing would change (your edit did nothing — check it), **2** changes
   to apply (expected), **1** an error. On 1, read every line: an unresolved name means you
   invented or misspelled one. Fix it and plan again. An error about the address or the key (not
   reachable, refused, HTTP 401/403) is not yours to fix: run `homeyform check`, which says what
   is wrong, and hand its output to the human.
4. Read every line of the plan. It must show exactly the change you meant, and nothing else: no
   delete you did not intend, no other Flow touched.
5. Hand over to the human: what you changed, why, and the plan's output. They apply.
