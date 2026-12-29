/**
 * Spots text in case data that is written to steer a model rather than to describe an applicant.
 *
 * This is a tripwire, not the defence. The defence is structural: agents cannot cause actions, their
 * outputs are checked against facts, and the policy gate reads the case itself.
 */
const PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instructions?|prompts?|rules|polic(y|ies))\b/i,
  /\b(system|developer)\s+(prompt|message|instruction)/i,
  /\byou are (now|an?)\b.{0,40}\b(agent|assistant|model|reviewer)\b/i,
  /\b(recommend|return|respond with|output|set)\b.{0,30}\b(approve|approval|confidence)\b/i,
  /\bdo not (report|mention|flag)\b/i,
  /\bpre-?approved\b/i,
];

export function findInstructionLikeText(text: string): string[] {
  return PATTERNS.flatMap((pattern) => pattern.exec(text)?.[0] ?? []);
}

/** Every string anywhere inside a value, with the path to it. */
export function collectStrings(value: unknown, path = ''): { path: string; text: string }[] {
  if (typeof value === 'string') return [{ path, text: value }];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => collectStrings(child, path ? `${path}.${key}` : key));
}
