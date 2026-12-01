// The three commands as functions of their inputs (clients, secrets, a prompt, output streams),
// so the tests run them against a fake Homey; main.ts wires the real ones.
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { orderFlows, secretsNeeded } from '../core/apply-order.js';
import { exportTree } from '../core/export-tree.js';
import { scrubSecrets, type SecretFinding } from '../core/literal-secrets.js';
import { redactor } from '../core/redact.js';
import { repoSecretNames, RESERVED_PREFIX, resolveSecrets } from '../core/secret-env.js';
import { computePlan } from '../core/plan/compute-plan.js';
import { pruneRefusals } from '../core/plan/prune-guard.js';
import { applicable, renderPlan } from '../core/plan/render.js';
import { isFlowWrite, type Change } from '../core/plan/types.js';
import type { Repo } from '../core/repo.js';
import type { RawLists } from '../core/raw.js';
import { formatExportError } from './export-messages.js';
import { executePlan, type MakeWriter } from './execute-plan.js';
import { readAll, type Kind, type ReadClient } from './read-client.js';
import { readIfExists, readPrevious, readRepo, walk, writeTree } from './repo-files.js';

/** What plan and apply read of the Homey: all of it (HomeyScript's scripts with their code). */
export const PLAN_KINDS: readonly Kind[] = [
  'zones',
  'devices',
  'flows',
  'advancedflows',
  'folders',
  'variables',
  'alarms',
  'users',
  'scripts',
];

export const EXIT = { ok: 0, error: 1, changes: 2, declined: 3, usage: 64 } as const;

type Print = (line: string) => void;
const identity = (s: string): string => s;
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export interface ExportCommand {
  readonly outDir: string;
  readonly reader: ReadClient;
  /** --values: write the variables' current values as `initial`. */
  readonly refreshValues?: boolean;
  /** Told the findings when export refuses literal secrets (after the message is printed). */
  readonly onLiteralSecrets?: (findings: readonly SecretFinding[]) => void;
  readonly out: Print;
  readonly err: Print;
}

/** @returns 0 written, 1 an error */
export const runExport = async ({
  outDir,
  reader,
  refreshValues = false,
  onLiteralSecrets,
  out,
  err,
}: ExportCommand): Promise<number> => {
  try {
    const dir = resolve(outDir);
    const raw = await readAll(reader);
    const { config, previous } = await readPrevious(dir);
    // Without the lock every Advanced Flow's cards get their keys anew (c1, c2, … in grid order):
    // a whole-file diff for each, and a lost lock is easy to miss in a large commit.
    const lockMissing =
      (await readIfExists(join(dir, 'flows.lock.yml'))) === null &&
      (await walk(join(dir, 'flows'))).some((p) => p.endsWith('.advancedflow.yml'));
    if (lockMissing)
      err(
        'warning: flows.lock.yml is missing but flows/ has Advanced Flow files: every card gets a new key (restore flows.lock.yml from git first if it was lost)',
      );
    const exported = exportTree(raw, { config, previous, refreshValues });
    if (!exported.ok) {
      err(`homeyform export: ${formatExportError(exported.error)}`);
      if (exported.error.kind === 'literal-secrets') onLiteralSecrets?.(exported.error.findings);
      return EXIT.error;
    }
    const { files, kept, warnings } = exported.value;
    const { written, deleted } = await writeTree(dir, files, {
      skip: raw.skipped ?? [],
      scriptsDir: config.scriptsDir,
      keep: kept,
    });
    for (const w of warnings) err(`warning: ${w}`);
    for (const f of written) out(`wrote   ${f}`);
    for (const f of deleted) out(`deleted ${f}`);
    out(`${files.size} files, ${written.length} written, ${deleted.length} deleted`);
    return EXIT.ok;
  } catch (e) {
    err(`homeyform export: ${message(e)}`);
    return EXIT.error;
  }
};

interface Planned {
  readonly repo: Repo;
  readonly raw: RawLists;
  readonly todo: readonly Change[];
  readonly flowIds: ReadonlyMap<string, string>;
  readonly text: string;
  /** Why apply --prune must not go on (pruneRefusals); none without --prune. */
  readonly refusals: readonly string[];
}

const planned = async (
  dir: string,
  paths: readonly string[],
  { prune, pruneMany }: { readonly prune: boolean; readonly pruneMany: boolean },
  reader: ReadClient,
  mintId: () => string,
  { warnRefusals }: { readonly warnRefusals: boolean },
): Promise<Planned> => {
  const repo = await readRepo(dir);
  const raw = await readAll(reader, { kinds: PLAN_KINDS });
  const plan = computePlan(repo, raw, { paths, mintId });
  if (!plan.ok) throw new Error(plan.error);
  const refusals = prune ? pruneRefusals(repo, raw, plan.value.changes, { pruneMany }) : [];
  // plan shows what apply with the same flags would refuse, as a warning above its summary.
  const shown = warnRefusals
    ? {
        ...plan.value,
        warnings: [...plan.value.warnings, ...refusals.map((r) => `apply would refuse: ${r}`)],
      }
    : plan.value;
  return {
    repo,
    raw,
    todo: applicable(plan.value.changes, { prune }),
    flowIds: plan.value.flowIds ?? new Map(),
    text: scrubSecrets(renderPlan(shown, { prune }), repo.config.secrets),
    refusals,
  };
};

export interface PlanCommand {
  readonly dir: string;
  readonly paths?: readonly string[];
  readonly prune?: boolean;
  /** --prune-many: more deletes than the prune guard lets through (implies --prune). */
  readonly pruneMany?: boolean;
  readonly reader: ReadClient;
  readonly out: Print;
  readonly err: Print;
  readonly redact?: (text: string) => string;
}

/** @returns 0 nothing apply would write, 2 something it would, 1 an error */
export const runPlan = async ({
  dir,
  paths = [],
  prune = false,
  pruneMany = false,
  reader,
  out,
  err,
  redact = identity,
}: PlanCommand): Promise<number> => {
  try {
    const flags = { prune: prune || pruneMany, pruneMany };
    const { todo, text } = await planned(dir, paths, flags, reader, randomUUID, {
      warnRefusals: true,
    });
    out(redact(text));
    // 2 only when apply with the same flags would write something: a delete candidate without
    // --prune is shown, but it is a warning.
    return todo.length ? EXIT.changes : EXIT.ok;
  } catch (e) {
    err(redact(`homeyform plan: ${message(e)}`));
    return EXIT.error;
  }
};

export interface ApplyCommand extends PlanCommand {
  readonly yes?: boolean;
  readonly makeWriter: MakeWriter;
  /**
   * The value of `!secret NAME`: main.ts passes the environment variable NAME. Only the names the
   * files use are ever looked up.
   */
  readonly env?: (name: string) => string | undefined;
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly interactive?: boolean;
  /** A fresh card uuid (tests pass a fixed sequence). */
  readonly mintId?: () => string;
}

/** @returns 0 applied (or nothing to apply), 3 declined, 1 an error */
export const runApply = async (opts: ApplyCommand): Promise<number> => {
  const {
    dir,
    paths = [],
    yes = false,
    prune = false,
    pruneMany = false,
    reader,
    makeWriter,
    env = () => undefined,
    confirm,
    interactive = false,
    out,
    err,
  } = opts;
  // The values of every `!secret` the files use are redacted from all output, as a last guard.
  const redactions = { redact: opts.redact ?? identity };
  const redact = (s: string): string => redactions.redact(s);
  const before = await (async () => {
    try {
      const flags = { prune: prune || pruneMany, pruneMany };
      const p = await planned(dir, paths, flags, reader, opts.mintId ?? randomUUID, {
        warnRefusals: false,
      });
      const used = repoSecretNames(p.repo).filter((n) => !n.startsWith(RESERVED_PREFIX));
      const base = redactions.redact;
      const values = redactor(used.map(env));
      redactions.redact = (s) => values(base(s));
      out(redact(p.text));
      if (!p.todo.length) {
        out('Nothing to apply.');
        return { exit: EXIT.ok } as const;
      }
      if (p.refusals.length) throw new Error(`refusing --prune: ${p.refusals.join('; ')}`);
      // Everything that can fail without the Homey fails here, before the question and before any write.
      const secrets = resolveSecrets(secretsNeeded(p.todo), env);
      if (!secrets.ok) throw new Error(secrets.error);
      const ordered = orderFlows(p.todo.filter(isFlowWrite));
      if (!ordered.ok) throw new Error(ordered.error);
      return { plan: p, secrets: secrets.value } as const;
    } catch (e) {
      err(redact(`homeyform apply: ${message(e)}`));
      return { exit: EXIT.error } as const;
    }
  })();
  if (!('plan' in before)) return before.exit;
  const secrets = before.secrets ?? {};
  const { repo, raw, todo, flowIds } = before.plan;
  if (!yes) {
    if (!interactive || !confirm) {
      err(
        'homeyform apply: no terminal to confirm on; nothing applied (run with --yes to apply without the question)',
      );
      return EXIT.error;
    }
    if (!(await confirm(`Apply ${todo.length} change(s) to the Homey? Type "yes" to go on: `))) {
      out('Nothing applied.');
      return EXIT.declined;
    }
  }
  try {
    const done = await executePlan(todo, {
      raw,
      reader,
      makeWriter,
      secrets,
      dir,
      lock: repo.lock,
      flowIds,
      log: (l) => out(redact(l)),
    });
    out(`Applied: ${done.length} change(s).`);
    return EXIT.ok;
  } catch (e) {
    const done = (e as { done?: readonly string[] }).done ?? [];
    err(
      redact(
        `homeyform apply: stopped after ${done.length} of ${todo.length} change(s): ${message(e)}`,
      ),
    );
    if (done.length)
      err(
        'flows.lock.yml holds the cards of the Flows written so far; run plan to see what is left.',
      );
    return EXIT.error;
  }
};
