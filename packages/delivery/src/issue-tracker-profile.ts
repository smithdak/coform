import { ProtectedBrowserProfileSchema, supportedBrowserImage, supportedPlaywrightVersion, supportedAxeVersion } from './browser-profile.js';

/** Trusted example acceptance policy. Keep it outside the model's candidate repository and path policy. */
export function issueTrackerProfile(verifierActorId: string) {
  return ProtectedBrowserProfileSchema.parse({
    version: 'browser-application-verifier@1', verifierActorId, browserImage: supportedBrowserImage, playwrightVersion: supportedPlaywrightVersion, axeVersion: supportedAxeVersion,
    scenarios: [
      { requirementVersion: 'issue-lifecycle@1', viewport: { width: 1280, height: 900 }, steps: [
        { action: 'navigate', path: '/' },
        { action: 'fill', target: { role: 'textbox', name: 'Issue title' }, value: 'Fix sign-in' },
        { action: 'click', target: { role: 'button', name: 'Add issue' } },
        { action: 'assert-text', target: { role: 'status', name: 'Issue summary' }, text: '1 open · 0 done' },
        { action: 'click', target: { role: 'button', name: 'Edit Fix sign-in' } },
        { action: 'fill', target: { role: 'textbox', name: 'Edit issue title' }, value: 'Fix team sign-in' },
        { action: 'click', target: { role: 'button', name: 'Save issue' } },
        { action: 'click', target: { role: 'checkbox', name: 'Complete Fix team sign-in' } },
        { action: 'assert-text', target: { role: 'status', name: 'Issue summary' }, text: '0 open · 1 done' },
        { action: 'reload' },
        { action: 'assert-checked', target: { role: 'checkbox', name: 'Complete Fix team sign-in' }, checked: true },
        { action: 'select', target: { role: 'combobox', name: 'Status' }, value: 'open' },
        { action: 'assert-count', target: { role: 'checkbox', name: 'Complete Fix team sign-in' }, count: 0 },
        { action: 'select', target: { role: 'combobox', name: 'Status' }, value: 'done' },
        { action: 'assert-count', target: { role: 'checkbox', name: 'Complete Fix team sign-in' }, count: 1 },
        { action: 'assert-accessibility' }, { action: 'assert-no-overflow' },
      ] },
      { requirementVersion: 'issue-mobile-search@1', viewport: { width: 390, height: 844 }, steps: [
        { action: 'navigate', path: '/' },
        { action: 'fill', target: { role: 'textbox', name: 'Issue title' }, value: 'Review the mobile navigation and keyboard focus order' },
        { action: 'click', target: { role: 'button', name: 'Add issue' } },
        { action: 'fill', target: { role: 'textbox', name: 'Issue title' }, value: 'Check contrast' },
        { action: 'click', target: { role: 'button', name: 'Add issue' } },
        { action: 'fill', target: { role: 'searchbox', name: 'Search issues' }, value: 'contrast' },
        { action: 'assert-count', target: { role: 'checkbox', name: 'Complete Check contrast' }, count: 1 },
        { action: 'assert-count', target: { role: 'checkbox', name: 'Complete Review the mobile navigation and keyboard focus order' }, count: 0 },
        { action: 'assert-accessibility' }, { action: 'assert-no-overflow' },
      ] },
      { requirementVersion: 'issue-keyboard@1', viewport: { width: 1280, height: 900 }, steps: [
        { action: 'navigate', path: '/' },
        { action: 'fill', target: { role: 'textbox', name: 'Issue title' }, value: 'Keyboard-created issue' },
        { action: 'press', target: { role: 'textbox', name: 'Issue title' }, key: 'Enter' },
        { action: 'assert-focused', target: { role: 'textbox', name: 'Issue title' } },
        { action: 'press', target: { role: 'textbox', name: 'Issue title' }, key: 'Tab' },
        { action: 'assert-focused', target: { role: 'button', name: 'Add issue' } },
        { action: 'press', target: { role: 'checkbox', name: 'Complete Keyboard-created issue' }, key: 'Space' },
        { action: 'assert-checked', target: { role: 'checkbox', name: 'Complete Keyboard-created issue' }, checked: true },
        { action: 'assert-accessibility' }, { action: 'assert-no-overflow' },
      ] },
    ],
  });
}
