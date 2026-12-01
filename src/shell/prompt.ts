// The terminal: a question with a visible answer, and one whose answer is not echoed (the API
// key). Prompts go to stderr, so stdout stays the command's output.
import { createInterface } from 'node:readline/promises';
import { EMPTY_INPUT, typeHidden, type HiddenInput } from '../core/hidden-input.js';
import { namedError } from './errors.js';

/** A question; the answer as typed (one readline per question, closed before the next). */
export const ask = async (question: string): Promise<string> => {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
};

/**
 * A question whose answer is never echoed: stdin in raw mode, each chunk folded by typeHidden.
 * Ctrl-C (or Ctrl-D on an empty line) rejects; raw mode is restored whatever happens.
 */
export const askHidden = (question: string): Promise<string> => {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.reject(namedError('NoTerminal', 'no terminal to ask on'));
  process.stderr.write(question);
  const wasRaw = stdin.isRaw;
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise<string>((resolve, reject) => {
    const state: { input: HiddenInput } = { input: EMPTY_INPUT };
    const finish = (): void => {
      stdin.off('data', onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      process.stderr.write('\n');
    };
    const onData = (chunk: string | Buffer): void => {
      state.input = typeHidden(state.input, String(chunk));
      if (state.input.cancelled) {
        finish();
        reject(namedError('Cancelled', 'cancelled'));
      } else if (state.input.done) {
        finish();
        resolve(state.input.value);
      }
    };
    stdin.on('data', onData);
  });
};
