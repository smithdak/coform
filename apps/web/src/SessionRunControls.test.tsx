// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { HarnessConnection } from '@coform/contracts';
import { SessionRunControls, sessionControlsAvailable } from './SessionRunControls';

const connection: HarnessConnection = {
  id: 'codex', provider: 'codex', name: 'Private subscription', status: 'ready',
  models: [{ id: 'advertised-model', name: 'Advertised model', isDefault: true, reasoningEfforts: [{ id: 'medium', name: 'Medium' }] }],
  approvalPolicies: [{ id: 'on-request', name: 'Ask when needed', description: 'Commands remain inside the isolated workspace.' }], defaultApprovalPolicy: 'on-request',
};
const read = (value: { model: string; reasoningEffort: string; approvalPolicy: string }, selected: HarnessConnection = connection, disabled = false) => new DOMParser().parseFromString(renderToStaticMarkup(<SessionRunControls connection={selected} value={value} disabled={disabled} onChange={() => {}} />), 'text/html');

test('composer choices come only from advertised provider capabilities and keep their permission consequence visible', () => {
  const value = { model: 'advertised-model', reasoningEffort: 'medium', approvalPolicy: 'on-request' };
  const document = read(value);
  expect(sessionControlsAvailable(connection, value)).toBe(true);
  expect([...document.querySelectorAll('select[aria-label="Reasoning effort"] option')].map(option => option.getAttribute('value'))).toEqual(['default', 'medium']);
  expect(document.body.textContent).toContain('Commands remain inside the isolated workspace.');
  expect(document.body.textContent).not.toContain('Full access');
  expect(document.querySelectorAll('select')).toHaveLength(3);
});

test('an unavailable retained choice stays visible and blocks a send instead of silently selecting a replacement', () => {
  const value = { model: 'removed-model', reasoningEffort: 'medium', approvalPolicy: 'on-request' };
  const document = read(value);
  const retained = document.querySelector('select[aria-label="Model"] option[selected]');
  expect(retained?.getAttribute('value')).toBe('removed-model');
  expect(retained?.hasAttribute('disabled')).toBe(true);
  expect(sessionControlsAvailable(connection, value)).toBe(false);
  expect(sessionControlsAvailable(connection, { ...value, model: 'default', reasoningEffort: 'default' })).toBe(true);
});

test('unknown capabilities expose provider defaults and exact-command locking disables every control', () => {
  const defaults = { model: 'default', reasoningEffort: 'default', approvalPolicy: 'default' };
  const unavailable = { ...connection, models: [], approvalPolicies: [], modelCatalogStatus: 'unavailable' as const, modelCatalogMessage: 'Reconnect to refresh models.' };
  const document = read(defaults, unavailable);
  expect(document.querySelector('select[aria-label="Reasoning effort"]')?.hasAttribute('disabled')).toBe(true);
  expect(document.querySelector('select[aria-label="Approval permissions"]')?.hasAttribute('disabled')).toBe(true);
  expect(document.body.textContent).toContain('Reconnect to refresh models.');
  expect([...read(defaults, connection, true).querySelectorAll('select')].every(select => select.disabled)).toBe(true);
});
