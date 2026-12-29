import { loadConfig, loadDotEnv } from './config.ts';
import { createContainer } from './container.ts';
import { seedIfEmpty } from './db/seed.ts';
import { createApp } from './http/app.ts';

loadDotEnv();
const config = loadConfig();
const container = createContainer(config);

const seeded = seedIfEmpty(container.cases);
if (seeded > 0) console.log(`Loaded ${seeded} synthetic cases`);
const resumed = container.orchestrator.resumeInterrupted();
if (resumed > 0) console.log(`Resumed ${resumed} interrupted runs`);

const server = createApp(container).listen(config.port, config.host, (error) => {
  if (error) {
    console.error(`Could not listen on port ${config.port}: ${error.message}`);
    process.exit(1);
  }
  console.log(`API on http://${config.host}:${config.port} using the ${container.provider.name} provider`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    // Runs still in progress are picked up again on the next start.
    server.close(() => process.exit(0));
    server.closeAllConnections();
  });
}
