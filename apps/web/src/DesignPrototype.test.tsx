// @vitest-environment happy-dom
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { designPrototypeMediaType, designPrototypeTemplate, parseDesignPrototype, type DesignPrototype } from '@coform/contracts';
import { ArtifactContent } from './ArtifactPreview';
import { ArtifactAuthoring, artifactAuthoringError } from './ArtifactAuthoring';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const mounted: Array<{ root: Root; node: HTMLDivElement }> = [];
afterEach(async () => { for (const { root, node } of mounted.splice(0)) { await act(async () => root.unmount()); node.remove(); } });
async function mount(element: ReactNode) { const node = document.createElement('div'); document.body.append(node); const root = createRoot(node); mounted.push({ root, node }); await act(async () => root.render(element)); return { root, node }; }
async function click(node: HTMLElement, label: string) { const button = [...node.querySelectorAll('button')].find(item => item.textContent === label); expect(button, label).toBeDefined(); await act(async () => button!.click()); }
async function fill(element: HTMLInputElement | HTMLTextAreaElement, value: string) { await act(async () => { const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); }); }
const artifact = (prototype: DesignPrototype, id = 'design-a') => ({ id, digest: id, body: JSON.stringify(prototype), mediaType: designPrototypeMediaType });

test('navigation validates fields, preserves example values, shows local feedback and resets on immutable artifact identity changes', async () => {
  const prototype = designPrototypeTemplate(); const original = JSON.stringify(prototype);
  const { node, root } = await mount(<ArtifactContent artifact={artifact(prototype)} />);
  await click(node, 'Start request'); expect(document.activeElement?.textContent).toBe('Request details');
  await click(node, 'Review request'); expect(node.querySelector('[role=alert]')?.textContent).toContain('Check the highlighted fields'); expect(document.activeElement?.getAttribute('id')).toContain('name');
  const inputs = node.querySelectorAll('input'); await fill(inputs[0]!, 'Example Person'); await fill(inputs[1]!, 'not-an-email'); await fill(node.querySelector('textarea')!, 'Accessible request flow');
  await click(node, 'Review request'); expect(node.textContent).toContain('Enter an email address'); expect(document.activeElement).toBe(inputs[1]);
  await fill(inputs[1]!, 'example@example.com'); await click(node, 'Review request');
  expect(node.querySelector('.prototype-summary')?.textContent).toContain('Example Person'); expect(node.textContent).toContain('Your example request is ready to review.');
  await click(node, 'Send request'); expect(node.querySelector('[role=status]')?.textContent).toContain('Nothing was sent.');
  await click(node, 'Edit details'); expect(node.querySelector('input')!.value).toBe('Example Person');
  await act(async () => root.render(<ArtifactContent artifact={artifact(prototype, 'design-b')} />));
  expect(node.querySelector('.prototype-screen h3')?.textContent).toBe('Start a request'); await click(node, 'Start request'); expect(node.querySelector('input')!.value).toBe('');
  await fill(node.querySelector('input')!, 'Temporary'); await click(node, 'Restart prototype'); await click(node, 'Start request'); expect(node.querySelector('input')!.value).toBe('');
  expect(JSON.stringify(prototype)).toBe(original); expect(node.querySelector('form')).toBeNull();
});
test('choice and checkbox fields are labelled, validated and summarized without inherited object values', async () => {
  const prototype = designPrototypeTemplate();
  prototype.screens[1]!.blocks = [
    { kind: 'field', id: 'constructor', input: 'select', label: 'Priority', options: ['Normal', 'Urgent'], required: true },
    { kind: 'field', id: 'consent', input: 'checkbox', label: 'Confirm example', required: true },
    { kind: 'actions', buttons: [{ label: 'Continue', emphasis: 'primary', action: { kind: 'submit', screenId: 'review', message: 'Example selected.' } }] },
  ];
  prototype.screens[2]!.blocks = [{ kind: 'summary', title: 'Selection', fieldIds: ['constructor', 'consent'] }];
  const { node } = await mount(<ArtifactContent artifact={artifact(prototype)} />); await click(node, 'Start request');
  const select = node.querySelector('select')!; expect(select.value).toBe(''); expect(node.querySelector(`label[for="${select.id}"]`)?.textContent).toContain('Priority');
  await click(node, 'Continue'); expect(node.textContent).toContain('Priority is required.');
  await act(async () => { select.value = 'Urgent'; select.dispatchEvent(new Event('change', { bubbles: true })); node.querySelector<HTMLInputElement>('input[type=checkbox]')!.click(); });
  await click(node, 'Continue'); expect(node.querySelector('.prototype-summary')?.textContent).toContain('Urgent'); expect(node.querySelector('.prototype-summary')?.textContent).toContain('Yes');
});
test('authored markup remains inert text and unsupported design formats never mount controls or external assets', async () => {
  const prototype = designPrototypeTemplate(); prototype.screens[0]!.title = '<img src="https://outside.invalid" onerror="run()">';
  const { node, root } = await mount(<ArtifactContent artifact={artifact(prototype)} />);
  expect(node.querySelector('img,script,iframe,a[href],[onclick],[style]')).toBeNull(); expect(node.textContent).toContain(prototype.screens[0]!.title);
  await act(async () => root.render(<ArtifactContent artifact={{ ...artifact(prototype), body: JSON.stringify({ ...prototype, script: 'run()' }) }} />));
  expect(node.querySelector('button,input')).toBeNull(); expect(node.textContent).toContain('exact recorded source');
});
test('format and every prototype edit are controlled recovered draft values; unfinished text remains editable', async () => {
  let recorded = { body: '', mediaType: 'text/plain' };
  function Draft() { const [draft, setDraft] = useState(recorded); return <ArtifactAuthoring {...draft} title="Request alternative" onChange={value => { recorded = value; setDraft(value); }} />; }
  const { node } = await mount(<Draft />);
  const format = node.querySelector('select')!; await act(async () => { format.value = designPrototypeMediaType; format.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(parseDesignPrototype(recorded.body).title).toBe('Request alternative'); expect(recorded.mediaType).toBe(designPrototypeMediaType);
  const title = node.querySelector('input')!; await fill(title, ''); expect(node.querySelector('input')).toBe(title); expect(artifactAuthoringError(recorded.body, recorded.mediaType)).toContain('Finish the prototype');
  await fill(title, 'A clearer request flow'); expect(parseDesignPrototype(recorded.body).title).toBe('A clearer request flow');
  expect(artifactAuthoringError(recorded.body, recorded.mediaType)).toBe('');
});
test('switching formats preserves existing writing and invalid JSON remains recoverable instead of overwriting it with a template', async () => {
  let recorded = { body: 'Existing writing', mediaType: 'text/plain' };
  function Draft() { const [draft, setDraft] = useState(recorded); return <ArtifactAuthoring {...draft} title="Design" onChange={value => { recorded = value; setDraft(value); }} />; }
  const { node } = await mount(<Draft />); const format = node.querySelector('select')!;
  await act(async () => { format.value = designPrototypeMediaType; format.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(recorded.body).toBe('Existing writing'); expect(node.querySelector('button')?.disabled).toBe(true); expect(node.querySelector('textarea')?.value).toBe('Existing writing');
  await fill(node.querySelector('textarea')!, ''); await click(node, 'Use starter flow'); expect(parseDesignPrototype(recorded.body).screens).toHaveLength(3);
});
