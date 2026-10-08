import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { subscriptionEngineeringRecoveryTransport, type SubscriptionEngineeringTransportProfile } from './subscription-engineering-recovery-transport.js';

// Test-only host preload. A clean process with ordinary immutable authority is
// observed separately before and after this declared inference substitution.
const path = process.env['COFORM_SYNTHETIC_ENGINEERING_PROFILE'];
assert.ok(path && path.startsWith('/tmp/coform-subscription-installation-'));
const bytes = readFileSync(path); assert.ok(bytes.length < 120_000);
const profile = JSON.parse(bytes.toString('utf8')) as SubscriptionEngineeringTransportProfile;
globalThis.fetch = subscriptionEngineeringRecoveryTransport(profile, globalThis.fetch, value => process.stdout.write(JSON.stringify(value) + '\n'));
