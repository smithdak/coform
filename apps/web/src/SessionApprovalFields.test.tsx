// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { HarnessApproval } from '@coform/contracts';
import { approvalContext, approvalInstruction, SessionApprovalFields } from './SessionApprovalFields';

const approval: HarnessApproval = { id: 'approval', sessionId: 'session', turnId: 'turn', revision: 3, kind: 'input', title: 'Choose a direction', description: 'The agent needs the intended audience.', status: 'pending', createdAt: '2026-09-11T12:00:00.000Z', questions: [{ id: 'audience', question: 'Who is this for?', options: ['Customers', 'Engineering', 'Both'] }, { id: 'detail', question: 'What matters most?' }] };
const read = (value = approval, answers: Record<string, string[]> = {}, disabled = false) => new DOMParser().parseFromString(renderToStaticMarkup(<SessionApprovalFields approval={value} answers={answers} disabled={disabled} onAnswer={() => {}} />), 'text/html');

test('agent choices are all visible, exact, and unanswered until selected; free text has a persistent label', () => {
  const document = read();
  expect([...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(input => input.value)).toEqual(['Customers', 'Engineering', 'Both']);
  expect(document.querySelector('input[checked]')).toBeNull();
  expect(document.querySelector('fieldset legend')?.textContent).toBe('Who is this for?');
  expect(document.querySelector('textarea')?.closest('label')?.textContent).toBe('What matters most?');
  expect(document.body.textContent).not.toContain('Recommended');
});

test('retained answers remain selected and the locked request disables every answer', () => {
  const document = read(approval, { audience: ['Engineering'], detail: ['Preserve the error message.'] }, true);
  expect(document.querySelector<HTMLInputElement>('input[checked]')?.value).toBe('Engineering');
  expect(document.querySelector('fieldset')?.disabled).toBe(true);
  expect(document.querySelector('textarea')?.value).toBe('Preserve the error message.');
  expect(document.querySelector('textarea')?.disabled).toBe(true);
});

test('long option lists use the native select with no invented option or selected default', () => {
  const options = Array.from({ length: 8 }, (_, index) => `Exact option ${index + 1}`);
  const document = read({ ...approval, questions: [{ id: 'choice', question: 'Choose the target', options }] });
  expect(document.querySelector('select')?.value).toBe('');
  expect([...document.querySelectorAll('option')].map(option => option.value)).toEqual(['', ...options]);
});

test('only known native operation fields are surfaced without interpreting raw data or duplicating the title', () => {
  const command = { ...approval, kind: 'command' as const, title: 'Run checks', data: { method: 'item/commandExecution/requestApproval', params: { command: 'pnpm test --filter web', cwd: '/workspace/release', reason: 'Do not infer any extra permissions' } } };
  expect(approvalContext(command)).toEqual([{ label: 'Command', value: 'pnpm test --filter web' }, { label: 'Working directory', value: '/workspace/release' }]);
  expect(approvalContext({ ...command, title: 'pnpm test --filter web' })).toEqual([{ label: 'Working directory', value: '/workspace/release' }]);
  expect(approvalContext({ ...command, data: { command: 'unknown protocol field', cwd: '/unknown' } })).toEqual([]);
  expect(approvalContext({ ...approval, data: { tool: 'AskUserQuestion', input: { questions: approval.questions } } })).toEqual([]);
  expect(approvalContext({ ...approval, kind: 'file-change', data: { tool: 'Write', input: { file_path: '/workspace/release.md', content: '<script>not markup</script>' } } })).toEqual([{ label: 'Tool', value: 'Write' }, { label: 'File', value: '/workspace/release.md' }]);
  expect(approvalInstruction({ ...approval, questions: [] })).not.toContain('questions below');
});
