import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { sourceBindingReady, SourceIdentity, type PublicSourceBinding } from './Sources';
import type { SourceImport } from '@coform/contracts';

test('only configured, enabled, unrevoked source bindings can be selected for import', () => {
  const configured = { enabled: true, revoked: false, credentialConfigured: true } as PublicSourceBinding;
  expect(sourceBindingReady(configured)).toBe(true);
  for (const unavailable of [{ ...configured, enabled: false }, { ...configured, revoked: true }, { ...configured, credentialConfigured: false }]) expect(sourceBindingReady(unavailable)).toBe(false);
});
test('source identity exposes the pinned repository, path and commit while rendering source-controlled names as text', () => {
  const source = { owner: 'team', repository: 'private-project', path: '<img src=secret>.md', commit: 'a'.repeat(40), importedAt: '2026-10-07T12:00:00.000Z' } as SourceImport;
  const markup = renderToStaticMarkup(<SourceIdentity source={source} />);
  expect(markup).toContain('team/private-project'); expect(markup).toContain('Commit aaaaaaaaaaaa'); expect(markup).toContain(`title="${source.commit}"`);
  expect(markup).toContain('&lt;img src=secret&gt;.md'); expect(markup).not.toContain('<img');
});
