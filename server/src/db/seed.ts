import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { OnboardingCase } from '@boit/shared';
import type { CaseRepository } from './caseRepository.ts';

const casesDir = fileURLToPath(new URL('../../data/cases/', import.meta.url));

/** The synthetic cases, held to the same validation as an upload. */
export function loadSeedCases(): OnboardingCase[] {
  return readdirSync(casesDir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => OnboardingCase.parse(JSON.parse(readFileSync(`${casesDir}/${file}`, 'utf8'))));
}

/** Fills an empty database. Does nothing if any case exists. */
export function seedIfEmpty(cases: CaseRepository): number {
  if (cases.count() > 0) return 0;
  const seeds = loadSeedCases();
  for (const seed of seeds) cases.create(seed, 'SEED');
  return seeds.length;
}
