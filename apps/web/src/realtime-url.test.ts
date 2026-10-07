import { expect, test } from 'vitest';
import { collaborationUrl } from './realtime-url';

test('private HTTPS uses the same TLS origin and collaboration path, including an explicit external port', () => {
  expect(collaborationUrl(new URL('https://coform.example'), false)).toBe('wss://coform.example/collaboration');
  expect(collaborationUrl(new URL('https://coform.example:8443'), false)).toBe('wss://coform.example:8443/collaboration');
});
test('local evaluation and Vite proxy keep their working HTTP routes, including IPv6', () => {
  expect(collaborationUrl(new URL('http://localhost:3001'), false)).toBe('ws://localhost:3002/collaboration');
  expect(collaborationUrl(new URL('http://[::1]:3001'), false)).toBe('ws://[::1]:3002/collaboration');
  expect(collaborationUrl(new URL('http://localhost:5173'), true)).toBe('ws://localhost:5173/collaboration');
});
test('an explicit operator build setting remains authoritative', () => {
  expect(collaborationUrl(new URL('https://coform.example'), false, 'wss://coform.example/live')).toBe('wss://coform.example/live');
});
