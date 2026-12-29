import type { AddressInfo } from 'node:net';
import { cleanup, configure, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, vi } from 'vitest';
import { createApp } from '../../server/src/http/app.ts';
import { testApp } from '../../server/test/helpers.ts';
import { App } from '../src/App.tsx';

// Reviews really run, so give a slow machine time to finish one.
configure({ asyncUtilTimeout: 5_000 });

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const undo of cleanups.splice(0)) undo();
  vi.unstubAllGlobals();
  location.hash = '';
});

interface Options {
  env?: Record<string, string>;
  hash?: string;
  online?: boolean;
}

/** Opens the real interface on the real API, with an in-memory database behind it. */
export async function openApp({ env = {}, hash = '', online = true }: Options = {}) {
  const app = testApp(env);
  const server = createApp(app.container).listen(0, '127.0.0.1');
  await new Promise((ready) => server.once('listening', ready));
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
  });

  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const realFetch = fetch;
  vi.stubGlobal('fetch', (path: string, init?: RequestInit) =>
    online ? realFetch(origin + path, init) : Promise.reject(new TypeError('fetch failed')),
  );

  location.hash = hash;
  const user = userEvent.setup();
  render(<App />);

  return {
    ...app,
    user,
    setOnline: (value: boolean) => {
      online = value;
    },
    /** Picks a case from the list, as a reviewer would. */
    openCase: async (reference: string) => {
      const list = await screen.findByRole('complementary', { name: 'Cases' });
      await user.click(await within(list).findByRole('link', { name: new RegExp(reference) }));
      await screen.findByRole('button', { name: /review/i });
    },
    startReview: async ({ onException = false, fault = '' } = {}) => {
      if (onException) await user.click(screen.getByRole('radio', { name: /only on exception/ }));
      if (fault) await user.selectOptions(screen.getByLabelText('Simulate a failure'), fault);
      await user.click(screen.getByRole('button', { name: /^(Start review|Review again)$/ }));
    },
    decide: async (decision: RegExp, { comment = '' } = {}) => {
      const form = (await screen.findByText('Your decision is needed')).closest('form') as HTMLElement;
      await user.click(within(form).getByRole('radio', { name: decision }));
      const name = within(form).getByLabelText('Your name');
      await user.clear(name);
      await user.type(name, 'Test Reviewer');
      if (comment) await user.type(within(form).getByRole('textbox', { name: /why depart|comment/i }), comment);
      await user.click(within(form).getByRole('button', { name: 'Record decision and act' }));
    },
  };
}

export const region = (name: string) => screen.findByRole('region', { name });
/** One box of the workflow diagram. */
export const node = (name: RegExp) => screen.findByRole('button', { name });
