// `init --ai`: templates/AI_GUIDE.md written where the chosen assistant reads its instructions,
// and the advice on the assistant's API key. What to write is decided here; the shell writes it,
// never over an existing file.
import { HOMEYSCRIPT_SCOPE } from './scopes.js';
import { err, ok, type Result } from './result.js';

export type AiChoice = 'claude' | 'cursor' | 'agents' | 'none';

/** In the order init's question numbers them. */
export const AI_CHOICES: readonly AiChoice[] = ['claude', 'cursor', 'agents', 'none'];

export const AI_QUESTION =
  'Will an AI assistant edit Flows in this repository? (1) Claude Code (2) Cursor (3) another (AGENTS.md) (4) no [4]: ';

/** `--ai`'s value, or the question's answer (a number, or the name; empty is "no"). */
export const parseAiChoice = (input: string): Result<AiChoice> => {
  const a = input.trim().toLowerCase();
  if (a === '') return ok('none');
  const byNumber = /^[1-4]$/.test(a) ? AI_CHOICES[Number(a) - 1] : undefined;
  const choice = byNumber ?? AI_CHOICES.find((c) => c === a);
  return choice
    ? ok(choice)
    : err(`--ai: ${JSON.stringify(input)} is not one of ${AI_CHOICES.join(', ')}`);
};

/**
 * The file the assistant reads. Cursor's project rules are files in `.cursor/rules/`; `.mdc` with
 * a front matter whose `alwaysApply: true` puts the rule in every request (Cursor's documentation
 * as known when this was written; not tried in Cursor).
 */
export const aiTarget = (choice: AiChoice): string | null => {
  switch (choice) {
    case 'claude':
      return 'CLAUDE.md';
    case 'cursor':
      return '.cursor/rules/homeyform.mdc';
    case 'agents':
      return 'AGENTS.md';
    case 'none':
      return null;
  }
};

const CURSOR_FRONT_MATTER = `---
description: How to edit this Homey's files with homeyform safely
alwaysApply: true
---

`;

/** The guide as the target file holds it. */
export const guideText = (choice: AiChoice, guide: string): string =>
  choice === 'cursor' ? CURSOR_FRONT_MATTER + guide : guide;

const POINTER = '[AI_GUIDE.md](AI_GUIDE.md)';

/** What is appended to an assistant's file that is already there. */
export const POINTER_SECTION = `
## homeyform

This repository holds a Homey's logic as files, managed with homeyform. Before you edit a Flow or
any other file homeyform manages, read ${POINTER} and follow its rules.
`;

export interface AiWrite {
  readonly path: string;
  readonly text: string;
  /** create: only if the file is not there; append: to the file that is. */
  readonly mode: 'create' | 'append';
}

/**
 * The writes for a choice: the guide as the assistant's file; or, when that file exists (and is
 * not the guide already), a pointer appended to it (unless it has one) and the guide as
 * AI_GUIDE.md (unless that exists too). Never an overwrite.
 * @param existing a file's text, undefined when it is not there
 */
export const aiWrites = (
  choice: AiChoice,
  guide: string,
  existing: (path: string) => string | undefined,
): readonly AiWrite[] => {
  const target = aiTarget(choice);
  if (target === null) return [];
  const current = existing(target);
  if (current === undefined)
    return [{ path: target, text: guideText(choice, guide), mode: 'create' }];
  // The guide itself, from an earlier run of init: nothing to add.
  if (current === guideText(choice, guide)) return [];
  return [
    ...(current.includes(POINTER)
      ? []
      : [{ path: target, text: POINTER_SECTION, mode: 'append' as const }]),
    ...(existing('AI_GUIDE.md') === undefined
      ? [{ path: 'AI_GUIDE.md', text: guide, mode: 'create' as const }]
      : []),
  ];
};

/** What init prints when an assistant was chosen: the key is the real protection. */
export const aiKeyAdvice = (): readonly string[] => [
  "The AI assistant's API key: give it a read-only key (the read-only scopes), and run",
  'apply yourself, with a separate key that may write. That -- not the rules in the guide -- is',
  'what keeps an assistant from changing the Homey.',
  `One caveat: HomeyScript needs the full Apps scope (${HOMEYSCRIPT_SCOPE}) even to read. An`,
  'assistant that must plan a repository with scripts therefore gets a key that could, in',
  "principle, write through the app's API (run or change scripts, manage apps), although homeyform",
  'itself only reads with it. Without scripts, the read-only scopes suffice.',
];
