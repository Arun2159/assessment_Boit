import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AuditVerification, CaseSummary, RunDetail, RunSummary } from '@boit/shared';
import { afterEach, beforeEach, expect, it } from 'vitest';

/** These run the server the way `npm start` does: as its own process, on a real port and file. */
const serverDir = fileURLToPath(new URL('../', import.meta.url));
let folder: string;
let child: ChildProcess | undefined;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'boit-'));
});
afterEach(async () => {
  await kill();
  rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
});

async function kill() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = once(child, 'exit');
  child.kill('SIGKILL');
  await gone;
}

async function freePort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address() as { port: number };
  probe.close();
  return port;
}

async function start(env: Record<string, string>): Promise<string> {
  child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { cwd: serverDir, env: { ...process.env, ...env } });
  let output = '';
  child.stdout?.on('data', (chunk) => (output += chunk));
  child.stderr?.on('data', (chunk) => (output += chunk));
  const deadline = Date.now() + 20_000;
  while (!output.includes('API on')) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error(`The server did not start: ${output}`);
    await sleep(25);
  }
  return output;
}

it('finishes a review that was cut off when the server was killed', async () => {
  const port = await freePort();
  const env = { PORT: String(port), DATABASE_PATH: join(folder, 'run.sqlite'), LLM_PROVIDER: 'mock', MOCK_LATENCY_MS: '300' };
  const get = async <T>(path: string) => (await (await fetch(`http://127.0.0.1:${port}/api${path}`)).json()) as T;

  expect(await start(env)).toContain('Loaded 8 synthetic cases');
  const target = (await get<CaseSummary[]>('/cases')).find((c) => c.reference === 'SYN-1001');
  const response = await fetch(`http://127.0.0.1:${port}/api/cases/${target?.id}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ autonomyMode: 'HUMAN_ON_EXCEPTION' }),
  });
  const { id } = (await response.json()) as RunSummary;
  await sleep(150);
  expect((await get<RunDetail>(`/runs/${id}`)).status).toBe('RUNNING');
  await kill();

  expect(await start({ ...env, MOCK_LATENCY_MS: '0' })).toContain('Resumed 1 interrupted runs');
  let run = await get<RunDetail>(`/runs/${id}`);
  for (const deadline = Date.now() + 10_000; run.status === 'RUNNING' && Date.now() < deadline; await sleep(25)) {
    run = await get<RunDetail>(`/runs/${id}`);
  }
  expect(run).toMatchObject({ status: 'COMPLETED', terminationReason: 'POLICY_AUTHORISED' });
  expect(run.events.map((e) => e.type)).toContain('RUN_RESUMED');
  expect(await get<AuditVerification>(`/runs/${id}/audit/verify`)).toMatchObject({ valid: true });
}, 60_000);

it('db:reset loads the samples, and will not delete a file that is not a database', () => {
  const reset = (path: string) =>
    spawnSync(process.execPath, ['--import', 'tsx', 'src/db/reset.ts'], {
      cwd: serverDir,
      env: { ...process.env, DATABASE_PATH: path },
      encoding: 'utf8',
    });
  expect(reset(join(folder, 'new.sqlite')).stdout).toContain('Seeded 8 synthetic cases');

  const precious = join(folder, 'notes.txt');
  writeFileSync(precious, 'keep me');
  expect(reset(precious).stderr).toContain('Refusing to delete');
  expect(existsSync(precious)).toBe(true);
}, 60_000);
