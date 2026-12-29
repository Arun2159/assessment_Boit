import { rmSync } from 'node:fs';
import { loadConfig, loadDotEnv } from '../config.ts';
import { CaseRepository } from './caseRepository.ts';
import { openDatabase } from './database.ts';
import { seedIfEmpty } from './seed.ts';

/** `npm run db:reset`: deletes the local database file and loads the synthetic cases again. */
loadDotEnv();
const { databasePath } = loadConfig();

if (databasePath !== ':memory:') {
  if (!databasePath.endsWith('.sqlite')) throw new Error(`Refusing to delete ${databasePath}: not a .sqlite file`);
  for (const suffix of ['', '-wal', '-shm']) rmSync(databasePath + suffix, { force: true });
}

const db = openDatabase(databasePath);
console.log(`Seeded ${seedIfEmpty(new CaseRepository(db))} synthetic cases into ${databasePath}`);
db.close();
