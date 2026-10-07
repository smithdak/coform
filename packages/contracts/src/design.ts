import { z } from 'zod';

export const designPrototypeMediaType = 'application/vnd.coform.design-prototype+json';
export const designPrototypeMaxLength = 120_000;
const id = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/u);
const text = (max: number) => z.string().max(max).refine(value => !value.includes('\0'), 'Text cannot contain null characters');
const tone = z.enum(['neutral', 'success', 'warning']);
export const DesignActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('navigate'), screenId: id }),
  z.strictObject({ kind: z.literal('submit'), screenId: id, message: text(500) }),
  z.strictObject({ kind: z.literal('notice'), message: text(500), tone }),
  z.strictObject({ kind: z.literal('reset') }),
]);
export const DesignFieldSchema = z.strictObject({
  kind: z.literal('field'), id, label: text(120), input: z.enum(['text', 'email', 'textarea', 'select', 'checkbox']), required: z.boolean(),
  hint: text(400).optional(), options: z.array(text(80)).min(1).max(12).optional(),
});
export const DesignBlockSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('text'), text: text(2000) }),
  z.strictObject({ kind: z.literal('callout'), text: text(1000), tone }),
  DesignFieldSchema,
  z.strictObject({ kind: z.literal('summary'), title: text(120), fieldIds: z.array(id).min(1).max(20) }),
  z.strictObject({ kind: z.literal('actions'), buttons: z.array(z.strictObject({ label: text(80), emphasis: z.enum(['primary', 'secondary']), action: DesignActionSchema })).min(1).max(4) }),
]);
/** Editor shape permits unfinished text; only DesignPrototypeSchema is publishable. */
export const DesignPrototypeDraftSchema = z.strictObject({
  schemaVersion: z.literal(1), title: text(240), rationale: text(4000), accessibilityNotes: text(4000), initialScreenId: id,
  screens: z.array(z.strictObject({ id, title: text(160), description: text(1000).optional(), blocks: z.array(DesignBlockSchema).min(1).max(24) })).min(1).max(8),
});
export const DesignPrototypeSchema = DesignPrototypeDraftSchema.superRefine((prototype, ctx) => {
  function checkText(value: unknown, path: Array<string | number>) {
    if (typeof value === 'string' && !value.trim()) ctx.addIssue({ code: 'custom', path, message: 'Provide readable text' });
    else if (Array.isArray(value)) value.forEach((item, index) => checkText(item, [...path, index]));
    else if (value && typeof value === 'object') Object.entries(value).forEach(([key, item]) => checkText(item, [...path, key]));
  }
  checkText(prototype, []);
  const screens = new Set(prototype.screens.map(screen => screen.id));
  if (screens.size !== prototype.screens.length) ctx.addIssue({ code: 'custom', path: ['screens'], message: 'Screen IDs must be unique' });
  if (!screens.has(prototype.initialScreenId)) ctx.addIssue({ code: 'custom', path: ['initialScreenId'], message: 'Choose an existing starting screen' });
  const fields = prototype.screens.flatMap(screen => screen.blocks.filter(block => block.kind === 'field'));
  const fieldIds = new Set(fields.map(field => field.id));
  if (fields.length > 40 || fields.length !== fieldIds.size) ctx.addIssue({ code: 'custom', path: ['screens'], message: 'Use at most 40 fields with unique IDs' });
  prototype.screens.forEach((screen, screenIndex) => screen.blocks.forEach((block, blockIndex) => {
    const path = ['screens', screenIndex, 'blocks', blockIndex];
    if (block.kind === 'field') {
      if (block.input === 'select' && !block.options) ctx.addIssue({ code: 'custom', path: [...path, 'options'], message: 'Select fields need options' });
      if (block.input !== 'select' && block.options) ctx.addIssue({ code: 'custom', path: [...path, 'options'], message: 'Only select fields have options' });
      if (block.options && new Set(block.options).size !== block.options.length) ctx.addIssue({ code: 'custom', path: [...path, 'options'], message: 'Options must be unique' });
    }
    if (block.kind === 'summary' && (block.fieldIds.some(field => !fieldIds.has(field)) || new Set(block.fieldIds).size !== block.fieldIds.length)) ctx.addIssue({ code: 'custom', path, message: 'Summary fields must refer to unique existing fields' });
    if (block.kind === 'actions') block.buttons.forEach((button, buttonIndex) => {
      if ('screenId' in button.action && !screens.has(button.action.screenId)) ctx.addIssue({ code: 'custom', path: [...path, 'buttons', buttonIndex, 'action'], message: 'Actions must target an existing screen' });
    });
  }));
  if (JSON.stringify(prototype).length > designPrototypeMaxLength) ctx.addIssue({ code: 'custom', message: 'Prototype exceeds the size limit' });
});
export type DesignPrototype = z.infer<typeof DesignPrototypeSchema>;
export type DesignField = z.infer<typeof DesignFieldSchema>;
export type DesignAction = z.infer<typeof DesignActionSchema>;
export type DesignBlock = z.infer<typeof DesignBlockSchema>;

/** Validate without rewriting: the exact submitted body remains the immutable artifact. */
export function parseDesignPrototype(body: string): DesignPrototype {
  if (body.length > designPrototypeMaxLength) throw new Error('Design prototypes must be 120,000 characters or fewer.');
  return DesignPrototypeSchema.parse(JSON.parse(body) as unknown);
}

/** Publication routes call this after their ordinary scope/revision authorization. */
export function validateDesignArtifact(body: string, mediaType: string): void {
  if (mediaType.split(';')[0]!.trim().toLowerCase() === designPrototypeMediaType) parseDesignPrototype(body);
}

export function designPrototypeTemplate(title = 'Request review'): DesignPrototype {
  return {
    schemaVersion: 1, title: title.slice(0, 240) || 'Request review',
    rationale: 'A short guided request flow keeps the next action clear and lets people review their information before moving on.',
    accessibilityNotes: 'Every control has a visible label. Required fields show inline errors, screen changes move focus to the heading, and all actions work with a keyboard. Test the wording and flow with representative users.',
    initialScreenId: 'welcome', screens: [
      { id: 'welcome', title: 'Start a request', description: 'Tell us what you need and review the next step.', blocks: [
        { kind: 'text', text: 'This takes about a minute. You can go back and change your answers.' },
        { kind: 'actions', buttons: [{ label: 'Start request', emphasis: 'primary', action: { kind: 'navigate', screenId: 'details' } }] },
      ] },
      { id: 'details', title: 'Request details', blocks: [
        { kind: 'field', id: 'name', label: 'Your name', input: 'text', required: true },
        { kind: 'field', id: 'email', label: 'Email address', input: 'email', required: true, hint: 'Use an example address while reviewing this prototype.' },
        { kind: 'field', id: 'request', label: 'What do you need?', input: 'textarea', required: true },
        { kind: 'actions', buttons: [
          { label: 'Back', emphasis: 'secondary', action: { kind: 'navigate', screenId: 'welcome' } },
          { label: 'Review request', emphasis: 'primary', action: { kind: 'submit', screenId: 'review', message: 'Your example request is ready to review.' } },
        ] },
      ] },
      { id: 'review', title: 'Review your request', description: 'Check these example details before continuing.', blocks: [
        { kind: 'summary', title: 'Request summary', fieldIds: ['name', 'email', 'request'] },
        { kind: 'callout', tone: 'neutral', text: 'In the finished product, this step would send the request to the team.' },
        { kind: 'actions', buttons: [
          { label: 'Edit details', emphasis: 'secondary', action: { kind: 'navigate', screenId: 'details' } },
          { label: 'Send request', emphasis: 'primary', action: { kind: 'notice', tone: 'success', message: 'Example success: your request has been received. Nothing was sent.' } },
        ] },
      ] },
    ],
  };
}
