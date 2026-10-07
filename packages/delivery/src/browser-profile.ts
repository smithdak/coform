import { z } from 'zod';
import { IdSchema } from '@coform/contracts';
import { digest } from './shared.js';

/** Version-matched registry manifest observed on 2026-10-07; linux/amd64 only. */
export const supportedBrowserImage = 'mcr.microsoft.com/playwright@sha256:bc6ab0d6d44ff4826e4cb8c1e6d801e185bfc42bb0753f8e2a30efc70db054c7';
export const supportedPlaywrightVersion = '1.63.0';
export const supportedAxeVersion = '4.14.0';
const localPath = z.string().max(240).refine((value) => value === '/' || /^\/[A-Za-z0-9._/-]+$/.test(value) && value.slice(1).split('/').every(part => part && part !== '.' && part !== '..'), 'Only exact local artifact paths are permitted');
export const BrowserTargetSchema = z.strictObject({
  role: z.enum(['button', 'textbox', 'searchbox', 'checkbox', 'combobox', 'heading', 'link', 'status', 'list', 'listitem', 'region']),
  name: z.string().min(1).max(200),
});
export const BrowserStepSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('navigate'), path: localPath }),
  z.strictObject({ action: z.literal('reload') }),
  z.strictObject({ action: z.literal('fill'), target: BrowserTargetSchema, value: z.string().max(2000) }),
  z.strictObject({ action: z.literal('click'), target: BrowserTargetSchema }),
  z.strictObject({ action: z.literal('press'), target: BrowserTargetSchema, key: z.enum(['Enter', 'Space', 'Tab', 'Shift+Tab', 'ArrowDown', 'ArrowUp', 'Escape']) }),
  z.strictObject({ action: z.literal('select'), target: BrowserTargetSchema, value: z.string().max(200) }),
  z.strictObject({ action: z.literal('assert-text'), target: BrowserTargetSchema, text: z.string().min(1).max(2000) }),
  z.strictObject({ action: z.literal('assert-count'), target: BrowserTargetSchema, count: z.number().int().min(0).max(100) }),
  z.strictObject({ action: z.literal('assert-focused'), target: BrowserTargetSchema }),
  z.strictObject({ action: z.literal('assert-checked'), target: BrowserTargetSchema, checked: z.boolean() }),
  z.strictObject({ action: z.literal('assert-visible'), target: BrowserTargetSchema }),
  z.strictObject({ action: z.literal('assert-no-overflow') }),
  z.strictObject({ action: z.literal('assert-accessibility') }),
]);
export type BrowserStep = z.infer<typeof BrowserStepSchema>;
export const BrowserScenarioSchema = z.strictObject({
  requirementVersion: z.string().regex(/^[a-z][a-z0-9-]{0,79}@[1-9][0-9]{0,3}$/),
  viewport: z.strictObject({ width: z.number().int().min(320).max(1920), height: z.number().int().min(480).max(1200) }),
  steps: z.array(BrowserStepSchema).min(2).max(32),
}).refine((scenario) => scenario.steps[0]?.action === 'navigate', 'Each independent scenario must start by navigating to the artifact');
export const ProtectedBrowserProfileSchema = z.strictObject({
  version: z.literal('browser-application-verifier@1'), verifierActorId: IdSchema,
  browserImage: z.literal(supportedBrowserImage), playwrightVersion: z.literal(supportedPlaywrightVersion), axeVersion: z.literal(supportedAxeVersion),
  scenarios: z.array(BrowserScenarioSchema).min(2).max(8),
}).superRefine((profile, context) => {
  if (new Set(profile.scenarios.map(scenario => scenario.requirementVersion)).size !== profile.scenarios.length) context.addIssue({ code: 'custom', message: 'Scenario requirement versions must be unique' });
  if (profile.scenarios.some(scenario => ['contained-browser-requests@1', 'browser-runtime-errors@1'].includes(scenario.requirementVersion))) context.addIssue({ code: 'custom', message: 'Scenario IDs cannot replace the mandatory browser boundary checks' });
  if (profile.scenarios.reduce((sum, scenario) => sum + scenario.steps.length, 0) > 96) context.addIssue({ code: 'custom', message: 'The profile supports at most 96 scenario steps' });
  if (!profile.scenarios.some(scenario => scenario.viewport.width <= 480) || !profile.scenarios.some(scenario => scenario.viewport.width >= 1024)) context.addIssue({ code: 'custom', message: 'The application profile requires both mobile and desktop scenarios' });
  for (const scenario of profile.scenarios) if (!scenario.steps.some(step => step.action === 'assert-accessibility') || !scenario.steps.some(step => step.action === 'assert-no-overflow')) context.addIssue({ code: 'custom', message: 'Each scenario requires independent accessibility and overflow checks' });
});
export type ProtectedBrowserProfile = z.infer<typeof ProtectedBrowserProfileSchema>;
export const browserProfileDigest = (profile: ProtectedBrowserProfile) => digest(JSON.stringify(ProtectedBrowserProfileSchema.parse(profile)));
export const browserRequirementVersions = (profile: ProtectedBrowserProfile) => [...profile.scenarios.map(scenario => scenario.requirementVersion), 'contained-browser-requests@1', 'browser-runtime-errors@1'];
