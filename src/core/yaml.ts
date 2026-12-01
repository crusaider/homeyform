// YAML in and out, in the repository's one format.
//
// The caller hands `dump` a value whose mappings are already in their canonical key order; this
// module only decides presentation:
// - the values of FLOW_KEYS (device references, args, droptoken, outputs, weekdays, an `all`
//   card's input, a device group) are written in flow style when they fit on one line of WIDTH, block style
//   otherwise;
// - a string with a line break is a literal block (`|`), a single line too long for the line a
//   folded block (`>-`);
// - a string YAML 1.1 would read as something else (on, off, yes, no, 07:30, …) is quoted, so
//   the files mean the same to a 1.1 parser.
// `!secret NAME` is the one custom tag: it loads as a SecretRef and dumps back to the same text.
//
// Styling goes through the `yaml` library's Document API, which works by setting properties on
// the nodes of a document. The document is created here and never leaves this module, so those
// assignments are the one place the core mutates anything (hence the eslint-disable lines).
import {
  Document,
  isMap,
  isScalar,
  isSeq,
  parseDocument,
  Scalar,
  stringify,
  type Node,
  type ScalarTag,
} from 'yaml';
import type { Value } from './json.js';
import { err, ok, type Result } from './result.js';
import { isSecretRef, secretRef, type SecretRef } from './secret.js';

export const WIDTH = 100;

export const FLOW_KEYS: ReadonlySet<string> = new Set([
  'device',
  'args',
  'droptoken',
  'outputSuccess',
  'outputTrue',
  'outputFalse',
  'outputError',
  'weekdays',
  'input',
  'group',
]);

const secretTag: ScalarTag = {
  tag: '!secret',
  identify: (v) => isSecretRef(v),
  resolve: (str, onError) => {
    const r = secretRef(str);
    if (r.ok) return r.value;
    onError(r.error);
    return str;
  },
  stringify: (item) => (item.value as SecretRef).name,
};

const YAML11_SPECIAL =
  /^(?:y|Y|yes|Yes|YES|n|N|no|No|NO|true|True|TRUE|false|False|FALSE|on|On|ON|off|Off|OFF|null|Null|NULL|~|[-+]?\d+(?::[0-5]?\d)+(?:\.\d*)?)$/;

const hasNewline = (v: unknown): boolean => {
  if (typeof v === 'string') return v.includes('\n');
  if (Array.isArray(v)) return v.some(hasNewline);
  if (v && typeof v === 'object' && !isSecretRef(v)) return Object.values(v).some(hasNewline);
  return false;
};

const flowText = (v: unknown): string =>
  stringify(v, {
    collectionStyle: 'flow',
    lineWidth: 0,
    flowCollectionPadding: true,
    customTags: [secretTag],
  }).trimEnd();

/* eslint-disable no-param-reassign -- styling a Document this module owns (see the header) */
const quoteFlow = (node: unknown): void => {
  if (isScalar(node)) {
    if (typeof node.value === 'string' && YAML11_SPECIAL.test(node.value)) {
      node.type = Scalar.QUOTE_DOUBLE;
    }
  } else if (isMap(node)) node.items.forEach((p) => quoteFlow(p.value));
  else if (isSeq(node)) node.items.forEach(quoteFlow);
};

const styleScalars = (node: unknown, indent: number): void => {
  if (isScalar(node)) {
    if (typeof node.value !== 'string') return;
    const s = node.value;
    if (s.includes('\n')) node.type = Scalar.BLOCK_LITERAL;
    else if (YAML11_SPECIAL.test(s)) node.type = Scalar.QUOTE_DOUBLE;
    else if (indent + s.length > WIDTH && !/^\s|\s$|\s\s/.test(s)) node.type = Scalar.BLOCK_FOLDED;
    return;
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      const v = pair.value;
      const key = isScalar(pair.key) ? String(pair.key.value) : String(pair.key);
      if (FLOW_KEYS.has(key) && (isMap(v) || isSeq(v))) {
        const plain: unknown = (v as Node).toJSON();
        const text = flowText(plain);
        if (!hasNewline(plain) && indent + key.length + 2 + text.length <= WIDTH) {
          v.flow = true;
          quoteFlow(v);
          continue;
        }
      }
      styleScalars(v, indent + 2);
    }
    return;
  }
  if (isSeq(node)) node.items.forEach((item) => styleScalars(item, indent + 2));
};
/* eslint-enable no-param-reassign */

export interface DumpOptions {
  /** A comment above the document. */
  readonly header?: string | undefined;
}

export const dump = (value: unknown, opts: DumpOptions = {}): string => {
  const doc = new Document(value, { customTags: [secretTag] });
  styleScalars(doc.contents, 0);
  if (opts.header) {
    doc.commentBefore = opts.header
      .split('\n')
      .map((l) => (l ? ` ${l}` : ''))
      .join('\n');
  }
  const text = doc.toString({ lineWidth: WIDTH, flowCollectionPadding: true });
  // No blank line between the header comment and the document.
  const headed = opts.header ? text.replace(/^((?:#.*\n)+)\n/, '$1') : text;
  // A flow sequence of plain words has no padding ([c1, c2]); a flow mapping keeps it ({ a: b }).
  return headed.replace(/^(\s*(?:- )?[^\s"'#][^"'#\n]*: )\[ ([\w:, ]+) \]$/gm, '$1[$2]');
};

/** A YAML text as data (null for an empty document), or the parser's first error. */
export const load = (text: string): Result<Value | null> => {
  const doc = parseDocument(text, { customTags: [secretTag] });
  const first = doc.errors[0];
  if (first) return err(first.message);
  return ok((doc.toJS() as Value | undefined) ?? null);
};
