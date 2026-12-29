import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { seedCase } from '../../server/test/helpers.ts';
import { openApp } from './support.tsx';

const file = (content: unknown, name = 'case.json') =>
  new File([typeof content === 'string' ? content : JSON.stringify(content)], name, { type: 'application/json' });

async function openForm(hash = '#/new') {
  const app = await openApp({ hash });
  await screen.findByRole('heading', { name: 'New case' });
  const upload = (content: File) => app.user.upload(screen.getByLabelText(/upload a case file/), content);
  const create = () => app.user.click(screen.getByRole('button', { name: 'Create case' }));
  return { ...app, upload, create };
}

describe('the form', () => {
  it('points at every field that still needs an answer', async () => {
    const { create, user } = await openForm();
    await create();
    expect((await screen.findByRole('alert')).textContent).toContain('fields need attention');
    const name = screen.getByLabelText('Full name');
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById(name.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Required');

    await user.type(name, 'Test Person');
    await create();
    expect(screen.getByLabelText('Full name').getAttribute('aria-invalid')).toBe('false');
  });

  it('copies a case, lets it be changed, and opens the new one', async () => {
    const app = await openForm();
    await app.user.selectOptions(
      await screen.findByLabelText('Start from an existing case'),
      await screen.findByRole('option', { name: /SYN-1001/ }),
    );
    const name = screen.getByLabelText<HTMLInputElement>('Full name');
    await waitFor(() => expect(name.value).toBe('Amelia Hartwell'));
    const reference = screen.getByLabelText<HTMLInputElement>('Reference').value;
    expect(reference).toMatch(/^NEW-\d{4}$/);

    await app.user.clear(name);
    await app.user.type(name, 'Amelia Example');
    await app.create();
    expect(await screen.findByRole('heading', { name: 'Amelia Example' })).toBeTruthy();
    const made = app.container.cases.list().find((c) => c.reference === reference);
    expect(made).toMatchObject({ applicantName: 'Amelia Example', source: 'FORM', status: 'OPEN' });
  });

  it('adds and removes documents, asking for what each kind should show', async () => {
    const { user } = await openForm();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3);
    expect(screen.getByLabelText('Annual income on document')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Add a document' }));
    const added = screen.getAllByRole('group', { name: 'Proof of address' }).at(-1) as HTMLElement;
    await user.selectOptions(within(added).getByLabelText('Type'), 'Name change evidence');
    expect(screen.getByLabelText('Previous name')).toBeTruthy();

    for (const button of screen.getAllByRole('button', { name: 'Remove' })) await user.click(button);
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
  });

  it('shows what the server objected to', async () => {
    const { user, create } = await openForm();
    await user.selectOptions(
      await screen.findByLabelText('Start from an existing case'),
      await screen.findByRole('option', { name: /SYN-1001/ }),
    );
    const reference = screen.getByLabelText<HTMLInputElement>('Reference');
    await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>('Full name').value).toBe('Amelia Hartwell'));
    await user.clear(reference);
    await user.type(reference, 'SYN-1001');
    await create();
    expect((await screen.findByRole('alert')).textContent).toContain('SYN-1001 already exists');
  });
});

describe('uploading a file', () => {
  it('creates the case and opens it', async () => {
    const { upload, container } = await openForm();
    await upload(file({ ...seedCase('SYN-1001'), reference: 'UP-100' }));
    expect(await screen.findByText('UP-100', { selector: 'p' })).toBeTruthy();
    expect(container.cases.list()[0]).toMatchObject({ reference: 'UP-100', source: 'UPLOAD' });
  });

  it('loads a faulty case into the form so it can be put right', async () => {
    const { upload, user, create } = await openForm();
    const faulty = { ...seedCase('SYN-1001'), reference: 'UP-101' };
    faulty.customer.email = 'nope';
    await upload(file(faulty));
    expect((await screen.findByRole('alert')).textContent).toContain('loaded into the form, but 1 field needs attention');

    const email = screen.getByLabelText('Email');
    await user.clear(email);
    await user.type(email, 'amelia@example.com');
    await create();
    expect(await screen.findByRole('heading', { name: 'Amelia Hartwell' })).toBeTruthy();
  });

  it('refuses a case that does not say it is synthetic', async () => {
    const { upload, container } = await openForm();
    const { synthetic: _synthetic, ...unmarked } = seedCase('SYN-1001');
    await upload(file({ ...unmarked, reference: 'UP-102' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/synthetic/);
    expect(container.cases.count()).toBe(8);
  });

  it.each<[string, File, string]>([
    ['is not JSON', file('{oops', 'broken.json'), 'broken.json is not valid JSON'],
    ['holds a list', file([]), 'does not contain a single case'],
    ['is too large', file('x'.repeat(200_001)), 'larger than 200 KB'],
  ])('explains when a file %s', async (_name, content, message) => {
    const { upload } = await openForm();
    await upload(content);
    expect((await screen.findByRole('alert')).textContent).toContain(message);
  });

  // The form has to survive any JSON object, since that is what people will drop on it.
  it.each<[string, unknown]>([
    ['documents that are not a list', { documents: 'none' }],
    ['documents that are not documents', { documents: [null, 'passport', 7] }],
    ['a document whose contents are text', { documents: [{ id: 'a', type: 'PASSPORT', extracted: 'Amelia' }] }],
    ['previous names as text', { customer: { previousNames: 'Priya Raman' } }],
    ['sections that are not sections', { customer: 'Amelia', address: null, identity: [1] }],
  ])('survives %s', async (_name, content) => {
    const { upload, user } = await openForm();
    await upload(file(content));
    expect((await screen.findByRole('alert')).textContent).toContain('need attention');

    await user.type(screen.getByLabelText('Phone'), '07700');
    await user.type(screen.getByLabelText('City'), 'Testbury');
    await user.type(screen.getByLabelText('Document number', { selector: '#f-identity\\.documentNumber' }), 'SYN1');
    for (const box of screen.queryAllByLabelText('Name on document')) await user.type(box, 'Test Person');
    expect(screen.getByLabelText<HTMLInputElement>('Phone').value).toBe('07700');
    expect(screen.getByLabelText<HTMLInputElement>('City').value).toBe('Testbury');
  });
});
