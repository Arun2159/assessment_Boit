import { api } from './api.ts';
import { Autonomy } from './components/Autonomy.tsx';
import { CaseList } from './components/CaseList.tsx';
import { CasePage } from './components/CasePage.tsx';
import { NewCase } from './components/NewCase.tsx';
import { Notice } from './components/ui.tsx';
import { useLoad, useRoute } from './hooks.ts';

export function App() {
  const route = useRoute();
  const meta = useLoad('meta', api.meta);
  const cases = useLoad('cases', api.cases);
  const selectedId = route.page === 'case' ? route.id : null;
  const failure = meta.error ?? cases.error;

  return (
    <div className="app">
      <header className="top">
        <a href="#/" className="brand">
          Onboarding case review
        </a>
        <nav aria-label="Main">
          <a href="#/new" aria-current={route.page === 'new' ? 'page' : undefined}>
            New case
          </a>
          <a href="#/autonomy" aria-current={route.page === 'autonomy' ? 'page' : undefined}>
            Autonomy evidence
          </a>
        </nav>
        {meta.data && (
          <p className="top-status">
            {meta.data.killSwitch && <strong>Kill switch on. </strong>}
            {meta.data.provider === 'mock' ? 'Mock model, offline' : `Model ${meta.data.model}`}. Synthetic data only.
          </p>
        )}
      </header>

      <aside className="sidebar" aria-label="Cases">
        <h2>Cases</h2>
        {cases.data && <CaseList cases={cases.data} selectedId={selectedId} />}
      </aside>

      <main>
        {failure && (
          <Notice tone="bad">
            {failure}{' '}
            <button
              type="button"
              onClick={() => {
                meta.reload();
                cases.reload();
              }}
            >
              Try again
            </button>
          </Notice>
        )}
        {meta.data && route.page === 'case' && <CasePage key={route.id} id={route.id} meta={meta.data} onChanged={cases.reload} />}
        {route.page === 'new' && (
          <NewCase
            from={route.from}
            cases={cases.data ?? []}
            onCreated={(created) => {
              cases.reload();
              location.hash = `#/cases/${created.id}`;
            }}
          />
        )}
        {meta.data && route.page === 'autonomy' && <Autonomy meta={meta.data} />}
        {meta.data && route.page === 'home' && (
          <div className="page">
            <h1>Choose a case to review</h1>
            <p className="lead">Four agents work on each case, and a supervisor decides who goes next.</p>
            <ul className="intro">
              {meta.data.agents.map((agent) => (
                <li key={agent.id}>
                  <strong>{agent.name}</strong>
                  <span>{agent.goal}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </main>
    </div>
  );
}
