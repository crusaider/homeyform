// Typing a secret with nothing echoed: the keys a terminal in raw mode sends, folded into the
// value. The shell feeds it each chunk read from stdin (a paste arrives as one chunk).

export interface HiddenInput {
  readonly value: string;
  /** Enter (or Ctrl-D after something was typed). */
  readonly done: boolean;
  /** Ctrl-C, or Ctrl-D on an empty line. */
  readonly cancelled: boolean;
}

export const EMPTY_INPUT: HiddenInput = { value: '', done: false, cancelled: false };

// Escape sequences (arrow keys, bracketed paste markers): not part of a key.
// eslint-disable-next-line no-control-regex
const ESCAPE = /\x1b(?:\[[0-9;?]*[ -/]*[@-~]|[@-Z\\-_])/g;

const step = (s: HiddenInput, ch: string): HiddenInput => {
  if (s.done || s.cancelled) return s;
  switch (ch) {
    case '\r':
    case '\n':
      return { ...s, done: true };
    case '\x03':
      return { ...s, cancelled: true };
    case '\x04':
      return s.value === '' ? { ...s, cancelled: true } : { ...s, done: true };
    case '\x7f':
    case '\b':
      return { ...s, value: [...s.value].slice(0, -1).join('') };
    default:
      // Other control characters (a tab, a stray escape) are not part of a key.
      return ch < ' ' ? s : { ...s, value: s.value + ch };
  }
};

/** The input after one chunk from a raw-mode terminal. */
export const typeHidden = (state: HiddenInput, chunk: string): HiddenInput =>
  [...chunk.replace(ESCAPE, '')].reduce(step, state);
