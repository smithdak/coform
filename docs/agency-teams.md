# Project agency teams

Each newly created project starts with twelve idle agents, organized under three department leads:

| Department | Lead | Specialists |
| --- | --- | --- |
| Digital strategy | Digital Strategy Lead | Experience Strategist, Content Strategist, Analytics Specialist |
| Design | Design Lead | UX Researcher, Product Designer, Design Systems Specialist |
| Engineering | Engineering Lead | Frontend Engineer, Backend Engineer, Quality Engineer |

A new installation starts with one client and its first workspace/project, with a team created during onboarding. Use **one client per installation**, with multiple projects for that client. An engagement administrator can add another project under the same client from **Settings → Project setup → Add a project**. Each project has a distinct engagement identity, fresh agent identities and internal channels. The administrator is its only initial human member; existing teammates are not granted access automatically. Invitations, execution allowances, subscription consent and provider credentials are configured separately.

The API represents projects as engagements: `POST /api/engagements/:id/projects` accepts only `{ "engagementName": "Website redesign" }`. The existing organization, workspace, client and client-space IDs stay fixed; only the engagement ID is new. Project names must be unique within that workspace’s client, with a limit of 100 projects. Creating another client through `/clients` is refused. Legacy workspaces with multiple clients remain readable, and new projects can be explicitly added under an existing selected client; historical scope IDs, records and permissions are never merged or rewritten.

Initial onboarding is serialized for the installation owner. Repeating it returns the existing scope instead of creating another workspace or client. The product has no additional workspace/client creation route after onboarding.

## Client separation

Projects are permission boundaries inside a shared installation. Current membership binds the organization, workspace, client, client-space and engagement IDs; channel membership and artifact/source audiences add further checks. Agent context contains explicitly authorized sources from the exact engagement, and retrieval and readable exports reauthorize those sources. Creating a project does not copy teammates, messages, tasks, source connections, provider declarations, consent or execution allowances.

These checks are application authorization, not separate databases or processes. An installation shares its API and workers, PostgreSQL tables/session store, artifact storage root, Temporal history, operator configuration and backup/recovery boundary. The trusted installation operator can administer that infrastructure. A person's native Codex/Claude provider profile is also shared across that person's authorized projects; its private session/worktree records remain owner- and scope-bound. Subscription consent is explicitly scoped, but using the same provider account across projects shares that account's quota and does not create separate provider tenancy.

For different clients, deploy separate Coform installations with separate PostgreSQL databases and credentials, storage and worker journals, Temporal state, service/operator secrets, provider/authentication directories, and backup destinations. Use separate host or VM administration where separation from another client's operator or a compromised service is required. Multiple workspaces on one installation do not provide that infrastructure boundary. Existing historical multi-client data is not migrated automatically; moving it requires a separately reviewed migration that preserves original permissions and provenance.

For an existing project, open **Settings → Agency team → Add missing agency defaults**. This adds only missing roles and internal rooms. It preserves existing assignments and access, including revoked roles. It refuses inaccessible or client-visible rooms, conflicting names, and channel history that cannot be shared safely. Adding a team cannot restore revoked access.

Department cards show each agent’s responsibility and selected channels. Use **Propose a task for … Lead** to open a task proposal assigned to that lead. The prefilled objective asks for a bounded specialist plan. A proposal starts no execution: select accepted conditions, configure an execution allowance and runtime, and explicitly review the work. Specialist orchestration uses the existing reviewed delegation mandate; team membership alone never authorizes automatic agent-to-agent dispatch or spending.

Use **Add an agent or platform specialist** to select a current lead, describe the responsibility, choose channels and optionally label a platform such as Shopify or WordPress. A platform label does not connect tools or grant platform credentials. Plugins can supply validated team definitions through the same provisioner; disabling a plugin does not remove historical team memberships.

At execution, the immutable context records the assigned agent’s responsibility, membership revision and visible current parent or specialists. Shared responses restrict that view to their channel. These descriptive fields are included in the context digest and existing size limit. Active document preparation and shared responses recheck current role consistency. Engineering retains its pinned descriptive context while existing source and execution permission checks continue to apply. Historical context retains its original wording after staffing changes or the author's departure; the current reader's scope and channel access still protect named participants.
