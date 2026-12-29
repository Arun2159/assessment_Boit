import type { Finding } from '@boit/shared';

/** Finding ids must be unique and carry the prefix of the agent that raised them. */
export function checkFindingIds(findings: Finding[], prefix: 'DOC' | 'IDN' | 'RSK'): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const { id } of findings) {
    if (!id.startsWith(`${prefix}-`)) problems.push(`Finding ${id} must start with ${prefix}-`);
    if (seen.has(id)) problems.push(`Finding id ${id} is used more than once`);
    seen.add(id);
  }
  return problems;
}
