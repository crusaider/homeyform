/**
 * A function that replaces every known secret value in a text, longest first (a last guard on
 * everything apply prints). Values shorter than 4 characters are not searched for.
 */
export const redactor = (
  values: readonly (string | undefined)[] = [],
): ((text: string) => string) => {
  const list = [
    ...new Set(values.filter((v): v is string => typeof v === 'string' && v.length >= 4)),
  ].toSorted((a, b) => b.length - a.length);
  return (text) => list.reduce((s, v) => s.split(v).join('<redacted>'), String(text));
};
