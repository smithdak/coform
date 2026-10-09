# Client plugins

Open **Settings → Plugins** to customize the selected client. An administrator can review and install a catalog package or upload a Coform plugin JSON file. Internal team members can use enabled workflows and tools. Client reviewers do not receive the plugin workspace.

The first catalog contains:

- **Agency delivery workflows**: discovery, digital strategy, solution architecture, and delivery planning. Each opens the normal task proposal form with an editable brief and deliverable profile. Choose the assignee and accepted conditions, then explicitly start the task.
- **GitHub reference tools**: import an exact Markdown version from an approved repository, read it, and search authorized references. Configure repository access using the [GitHub source guide](github-sources.md). Installing a plugin does not grant repository access.

## Custom packages

Download the example package in Plugins, edit it, and upload the JSON file. The review shows the exact package before installation. Packages are limited to 120 KB in the browser and the supported schema in `packages/contracts/src/plugins.ts`.

```json
{
  "format": "coform-plugin@1",
  "id": "agency.content-planning",
  "version": "1.0.0",
  "name": "Content planning",
  "description": "A reusable content discovery workflow for client engagements.",
  "publisher": "Your agency",
  "workflows": [
    {
      "id": "content-audit",
      "name": "Content audit",
      "title": "Assess the current content experience",
      "objective": "Review selected sources for audience needs, content gaps, ownership, and opportunities. Distinguish observed findings from assumptions.",
      "documentProfile": "discovery@1"
    }
  ],
  "integrations": []
}
```

The publisher field is a declaration supplied by the package, not a verified signature. A package cannot contain executable scripts, credentials, arbitrary network endpoints, or new authority. Unsupported fields and integration types are rejected before installation.

Optional `team` definitions use `AgencyTeamDefinitionSchema`: an ID, integer version, name, description, and up to 40 roles. Each role declares its name, responsibility, department (`strategy`, `design`, or `engineering`), level (`lead` or `specialist`), and channel names. A specialist names its `leadRoleId` from the same department; `platform` may describe its specialization. Installing the definition creates idle agents and scoped internal channels. It does not call a provider, grant execution, or start work. Retained roles and revoked access are never silently replaced or restored.

The supported tool adapter is currently `github-markdown`. For example:

```json
{
  "id": "references",
  "kind": "github-markdown",
  "name": "Client repository references",
  "description": "Read approved repository references at exact commits."
}
```

Place that object inside `integrations`. The adapter uses the ordinary Sources interface and its current audience, file allowlist, GitHub authorization, and revocation checks. General MCP servers, executable third-party plugins, and additional platform adapters are extensions; importing a package does not install them.

## Updates, disablement, and recovery

An installed version has immutable contents and a recorded fingerprint. To change a package, increment its version and review the new file. Concurrent changes require a fresh review. Reusing a version number with different bytes is refused.

Disabling a plugin removes its workflow and tool shortcuts. It preserves previously created agents, tasks, and package history. Change agent membership separately when access should be revoked. Existing repository authorization is managed in Sources.

If a save response is lost, use **Resolve saved request**. Coform retains the original request instead of creating another installation. A complete installation backup includes plugin versions and configuration; restore carries forward current disablement and refuses rewritten or missing package history.
