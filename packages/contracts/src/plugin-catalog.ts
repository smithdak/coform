import { PluginManifestSchema, type PluginManifest } from './plugins.js';

export const coformPluginCatalog: readonly PluginManifest[] = [PluginManifestSchema.parse({
  format: 'coform-plugin@1', id: 'coform.agency-workflows', version: '1.0.0',
  name: 'Agency delivery workflows', publisher: 'Coform',
  description: 'Reusable discovery, strategy, architecture, and delivery planning briefs for your client team.',
  workflows: [
    { id: 'discovery', name: 'Discovery', title: 'Discover the client experience', documentProfile: 'discovery@1', objective: 'Map stakeholders, customer journeys, existing evidence, constraints, and unanswered questions. Propose observable success criteria and distinguish verified findings from assumptions.' },
    { id: 'strategy', name: 'Digital strategy', title: 'Define the digital experience strategy', documentProfile: 'strategy@1', objective: 'Compare audience needs and strategic opportunities using the selected evidence. Recommend priorities, measurable hypotheses, experiments, and ownership. State missing baselines and uncertainties.' },
    { id: 'architecture', name: 'Solution architecture', title: 'Review the solution architecture', documentProfile: 'architecture@1', objective: 'Compare technical approaches for the accepted experience. Describe interfaces, data ownership, accessibility, security boundaries, migration, verification, and recovery. Record tradeoffs and platform questions.' },
    { id: 'delivery', name: 'Delivery planning', title: 'Plan a multidisciplinary delivery', documentProfile: 'delivery-plan@1', objective: 'Propose reviewable outcomes for strategy, design, and engineering. Identify dependencies, specialist assignments, safe parallel work, capacity assumptions, and decisions needed before execution.' },
  ], integrations: [],
}), PluginManifestSchema.parse({
  format: 'coform-plugin@1', id: 'coform.github-references', version: '1.0.0',
  name: 'GitHub reference tools', publisher: 'Coform',
  description: 'Import, read, and search exact Markdown references from repositories already approved for this client.',
  workflows: [], integrations: [{ id: 'references', kind: 'github-markdown', name: 'GitHub references', description: 'Use allowed repository files at exact commits. Current repository access and source permissions apply to every read.' }],
})];
