import { expect, test } from 'vitest';
import { DesignPrototypeSchema, designPrototypeMaxLength, designPrototypeMediaType, designPrototypeTemplate, parseDesignPrototype, validateDesignArtifact } from './design.js';

test('a three-screen template has only bounded local actions and exact versioned publication identity', () => {
  const value = designPrototypeTemplate('Design alternative A'); const body = JSON.stringify(value, null, 2);
  expect(parseDesignPrototype(body)).toEqual(value);
  expect(() => validateDesignArtifact(body, `${designPrototypeMediaType}; charset=utf-8`)).not.toThrow();
  expect(() => validateDesignArtifact('unstructured', 'text/plain')).not.toThrow();
  expect(body).toBe(JSON.stringify(value, null, 2));
});
test.each([
  ['future version', (value: any) => { value.schemaVersion = 2; }],
  ['script', (value: any) => { value.script = 'fetch("https://outside.invalid")'; }],
  ['HTML', (value: any) => { value.screens[0].blocks.push({ kind: 'html', html: '<script>run()</script>' }); }],
  ['asset', (value: any) => { value.screens[0].blocks[0].url = 'https://outside.invalid/image'; }],
  ['remote action', (value: any) => { value.screens[0].blocks[1].buttons[0].action = { kind: 'navigate', url: 'https://outside.invalid' }; }],
  ['invalid action target', (value: any) => { value.screens[0].blocks[1].buttons[0].action.screenId = 'absent'; }],
  ['invalid starting screen', (value: any) => { value.initialScreenId = 'absent'; }],
  ['duplicate screen', (value: any) => { value.screens.push(value.screens[0]); }],
  ['duplicate field', (value: any) => { value.screens[1].blocks[1].id = 'name'; }],
  ['unknown summary field', (value: any) => { value.screens[2].blocks[0].fieldIds = ['absent']; }],
  ['choice without options', (value: any) => { value.screens[1].blocks[0].input = 'select'; }],
  ['blank required text', (value: any) => { value.rationale = ' '; }],
  ['too many screens', (value: any) => { value.screens = Array.from({ length: 9 }, (_, index) => ({ ...value.screens[0], id: `screen-${index}` })); }],
])('rejects %s instead of interpreting arbitrary content', (_name, mutate) => {
  const value = designPrototypeTemplate(); mutate(value); expect(DesignPrototypeSchema.safeParse(value).success).toBe(false);
  expect(() => validateDesignArtifact(JSON.stringify(value), designPrototypeMediaType)).toThrow();
});
test('rejects malformed or oversized bodies before parsing and treats text that resembles code as literal text', () => {
  expect(() => parseDesignPrototype('{invalid')).toThrow(); expect(() => parseDesignPrototype(' '.repeat(designPrototypeMaxLength + 1))).toThrow('120,000');
  const value = designPrototypeTemplate(); value.rationale = '<script>window.bad=true</script> https://outside.invalid';
  expect(parseDesignPrototype(JSON.stringify(value)).rationale).toBe(value.rationale);
});
