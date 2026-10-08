# Private team sign-in and first setup

The supported private-team profile uses one OpenID Connect provider and PostgreSQL. Coform uses the provider for identity, then creates its own revocable browser sessions and engagement memberships. It does not accept open registration or derive membership roles from identity-provider claims.

## Configure the installation

Create a confidential web application in your organization’s OIDC provider. Register exactly `https://coform.your-domain.example/api/auth/oidc/callback` as its authorization-code redirect URI. Enable the `openid email profile` scopes and S256 PKCE. The provider must issue an ID token containing `sub`, `email`, and boolean `email_verified: true`, and publish its signing keys through discovery. Coform validates signatures, issuer, audience, expiry, state, nonce, and the PKCE exchange using pinned `openid-client`.

Use a fresh checkout with no `.env`, no retained `data` contents, and fresh PostgreSQL/Temporal volumes. The initial installer supports the repository’s single-host Compose PostgreSQL profile. Existing sample installations must stay separate. Existing private-team installations retain their credentials and use the [installation lifecycle upgrade procedure](installation-lifecycle.md).

Save a private JSON configuration, owned by your operator account and readable only by that account (`chmod 600 /private/coform-team.json`):

```json
{
  "webOrigin": "https://coform.your-domain.example",
  "oidc": {
    "issuer": "https://identity.your-domain.example",
    "clientId": "coform",
    "clientSecret": "YOUR_CONFIDENTIAL_CLIENT_SECRET",
    "bootstrapEmail": "owner@your-domain.example",
    "label": "your team account"
  }
}
```

From the fresh checkout, run:

```sh
pnpm install --frozen-lockfile
pnpm setup:team --config /private/coform-team.json
pnpm private:up
```

For a release package and an installation intended to support reviewed operational
removal, use the [private bind-store profile](private-team-storage.md) instead of
the abbreviated `private:up` path above. Its explicit `--data-directory` provisions
separate private API, runner and Temporal roots and requires its generated Compose
overlay on every command. PostgreSQL retains its ordinary dedicated named volume.
Existing installations are unchanged unless this option is explicitly selected
during their first setup; it cannot migrate an existing deployment.

`setup:team` creates a mode-600 `.env` containing generated PostgreSQL and service credentials, the validated OIDC callback, an active private installation generation, and stable dispatcher identities. It creates no sample users, local access-token file, provider key, or paid execution allowance. Repeat `pnpm setup:team` to validate and preserve the exact current installation. A different supplied identity configuration is rejected; this command is not a credential-rotation tool. The setup command makes no database, identity-provider, or model calls.

Configure your HTTPS reverse proxy before allowing sign-in. Route the configured origin to the built application and API on loopback port 3001 and proxy the realtime WebSocket endpoint to loopback port 3002, using the [example Nginx server block](../deploy/nginx.private-team.conf) or equivalent proxy settings. The browser uses `wss://<configured-origin>/collaboration` for HTTPS; the proxy must forward WebSocket Upgrade and Origin headers and leave API event streams unbuffered. Certificate provisioning and reverse-proxy reload are operator deployment actions; this setup command does not perform them. Keep generated PostgreSQL and Temporal volumes with this installation’s identity. The standard Compose project is named `coform`; use a clean host or an explicitly separate Compose project and ports when another installation already exists. The host operator and standard container must use the matching UID described in the lifecycle guide.

The control directory defaults outside installed data at `~/.local/state/coform/<checkout-path-hash>/control`; `--control-directory /absolute/operator/control` can select another private canonical path. Keep it outside every captured backup data root. Setup preserves `.env.team.pending` credentials if publication is interrupted and resumes the same generation. A retained `.env.setup.lock` means another setup may be active: only remove a stale lock after confirming the previous process has stopped. A mismatched or partially written `.env.team.ready` is preserved for operator inspection rather than overwritten. No setup retry revives a retired generation.

For an operator-managed secret environment, the equivalent core settings are:

```dotenv
DATABASE_URL=postgres://USER:PASSWORD@DATABASE_HOST/coform
WEB_ORIGIN=https://coform.your-domain.example
COFORM_SECURE_COOKIES=true
COFORM_OIDC_CONFIG={"issuer":"https://identity.your-domain.example","clientId":"coform","clientSecret":"YOUR_CONFIDENTIAL_CLIENT_SECRET","redirectUri":"https://coform.your-domain.example/api/auth/oidc/callback","bootstrapEmail":"owner@your-domain.example","label":"your team account"}
```

Also supply the private lifecycle and dispatcher settings provisioned by `setup:team`; the API refuses an unguarded private-team launch. Keep `COFORM_SESSION_TOKENS` unset for this profile. Start against a fresh database. When OIDC is enabled the API does not seed sample people, memberships, clients, or work. Existing development databases with seeded memberships are deliberately not eligible for owner bootstrap; do not point a fresh team installation at a sample database. The normal application startup applies the identity migration alongside existing migrations.

Serve the web app and `/api` under the configured primary `WEB_ORIGIN`. The callback origin must match that origin. HTTPS requires secure cookies. HTTP is allowed only for a localhost callback; the identity issuer must still use HTTPS. The callback never trusts a request Host header or a caller-provided return URL.

Only the configured bootstrap email, verified by the configured issuer, can claim a database with no engagements or memberships. After that first sign-in, the owner is permanently bound to the provider’s issuer and subject. A later account with the same email cannot take over that identity. Changing `bootstrapEmail` cannot create another owner or override existing memberships.

## Create the workspace and invite people

1. The configured owner chooses **Continue with your team account** and signs in through the organization’s identity provider.
2. Coform asks for the organization, workspace, first client, and first engagement. Completing the form creates an administrator membership and general, discovery, design, engineering, and releases channels. Concurrent setup submissions create only one engagement.
3. Open **Settings → People & access**. Enter the invited person’s exact email address, choose their role, and select their channels. Create the invitation and share its link with that person using your normal communication channel.
4. The recipient opens the link and signs in with the invited account. The invitation is valid for seven days and can be accepted only once. Coform rechecks the inviter’s current administrator authority and channel access at acceptance.
5. Administrators can revoke pending invitations or remove current engagement access from the same settings screen. The final administrator cannot be removed in the OIDC profile; invite another administrator first.

If creation reports an unconfirmed result, choose **Retry same invitation**. Coform retains the original request and recovers its original link without creating another invitation or extending its expiry. Closing and reopening Settings preserves this request in the current signed-in page; **Create another invitation** starts a separate request only after the first result is confirmed. The private link is shown only after current administrator access and invitation status are checked. Accepted, revoked, expired, or inaccessible invitations do not display a retained link. Source channel access is checked again when retrying the original command.

This recovery is held in memory, not browser storage. Reloading the page or signing out clears it. If that happens after an uncertain result, inspect pending invitations and revoke any unused invitation before creating a replacement.

Client reviewers can be invited only to client-visible channels. Create a client channel in channel management before inviting a reviewer. Their membership does not grant access to internal channels, tasks, documents, or private sessions. The dedicated client view is read-only and shows only currently shared client channels and their current participants. Internal navigation, team rosters, engagement details, agent/provider configuration, and raw event payloads are not exposed. Membership removal closes existing event streams and clears cached conversations when current access fails. Formal customer acceptance surfaces remain separate work; this view cannot authorize delivery.

Invitations cannot silently replace or elevate an existing membership. An administrator must first remove an existing membership before inviting that person with a different role. Existing authored work and decisions retain attribution. Removing the membership revokes access to the engagement and fences assigned runs using the existing revocation path.

To change an existing person's or agent's channels while keeping their current
engagement role, use [Manage channels → Manage access](channel-access.md).
Review the existing history being shared and any dependent work that must stop.
This does not require removing and reinviting the engagement member.

The provider’s access and ID tokens are used only during sign-in and are not sent to the browser or retained. Browser sessions last 12 hours and logout deletes the session server-side. Sessions and login state use HttpOnly cookies. State and PKCE transactions expire after ten minutes and are consumed once; authorization codes and invitation secrets are not stored in browser local storage. Invitations keep a hashed secret in their authority table; the originating administrator’s durable command receipt includes the generated link for idempotent delivery and must remain private with the database.

## Add your first engagement agent

Open **Settings → Agents & execution → Your engagement agents** as an administrator. Give the agent a name and responsibility, select its channels, and choose **Create agent**. The new identity becomes available for task assignment in this engagement. It receives no provider credentials or execution grant from creation; execution still requires the task’s explicit controls, accepted context, configured runtime, and available allowance.

The same screen lists the repositories and coding runtimes configured for this engagement. These entries are installation settings, not proof of a working provider connection. Your operator must configure a repository, runtime, and its verification evidence for the generated engagement scope before engineering can run. Configured fixture runtimes remain visibly labeled as deterministic fixtures.

## Verification and recovery

Fresh onboarding stores the installation's client and engagement indexes with its
scoped record. An earlier pre-release version left both indexes empty, which the
strict recovery snapshot correctly rejects. After updating to the corrected
release, the original installation owner can repair this specific condition by
repeating the authenticated `POST /api/onboarding` request with the four setup
names. It returns the original scope and ignores replacement names; it preserves
the installation record, timestamps, events and memberships. This repair requires
the original owner's current session and applies only when both indexes are
empty. A nonempty mismatch still requires investigation; recovery validation is
not relaxed. [Regression evidence](../artifacts/onboarding-scope-index-verification.json)
records the failing checks before the fix and the passing database suites.

Run the same integration suite against disposable PostgreSQL. The setup launch rehearsal additionally requires permission to create and drop its uniquely named temporary database:

```sh
COFORM_TEAM_TEST_COMPOSE=true TEST_DATABASE_URL=postgres://USER:PASSWORD@localhost/coform_test node --import tsx scripts/setup-team.test.ts
TEST_DATABASE_URL=postgres://USER:PASSWORD@localhost/coform_test pnpm --filter @coform/api exec vitest run tests/auth.test.ts
pnpm --filter @coform/api exec vitest run tests/client-visibility.test.ts tests/delivery.test.ts
pnpm --filter @coform/web exec vitest run src/Onboarding.test.tsx src/ClientReview.test.tsx
pnpm --filter @coform/web build
pnpm exec playwright test --config playwright.onboarding.config.ts
```

Installer tests launch the actual API process with generated private-team settings and a fresh temporary PostgreSQL database, verify that only the configured workflow service exists before sign-in, reject local token login, and retire the generation to verify process shutdown. CLI tests cover private file permissions, repeated setup, interrupted publication, stale development state, identity-change refusal, and retired-generation refusal. With `COFORM_TEAM_TEST_COMPOSE=true`, Docker Compose rendering also verifies that the literal OIDC secret, PostgreSQL password, and private installation binding reach the intended services without interpolation changes. The database launch check is skipped unless `TEST_DATABASE_URL` is set and runs in integration CI. This startup rehearsal does not contact the configured issuer.

The API tests use a local injected OIDC transport with real RSA-signed ID tokens; they make no account or identity-provider network calls. They verify setup, session revocation, signed claims, callback replay/expiry/browser binding, scoped member and client invitations, invitation expiry/revocation, revoked inviter authority, and protection against email-based account linking or invitation role elevation. This is protocol and application verification, not certification against a live identity-provider tenant.

The dedicated browser suite starts and disposes its own loopback server on port 3112 and an empty PGlite database by default. Set `COFORM_ONBOARDING_TEST_DATABASE_URL` to an explicit disposable PostgreSQL URL on `127.0.0.1` to run the same journeys in a newly generated `coform_browser_<uuid>` schema. It drops only that schema during normal fixture shutdown. Browser CI uses a separate PostgreSQL service and this mode. The fixture never loads `.env` or installed configuration. It uses the normal `openid-client` discovery, PKCE exchange, signature verification, callback, session, and invitation routes; only the identity transport and account-selection page are synthetic. Desktop (1440 × 1000) and mobile (390 × 844) walkthroughs create the owner workspace and first agent, accept a scoped member invitation in a second browser, post a channel message, remove membership, and verify denied engagement access and repeat sign-in. Assertions check the actual database backend, persisted identities/memberships, page and dialog reflow, sign-in keyboard activation, control labels, and mobile input legibility. The guest walkthrough also accepts a client-only invitation, opens a thread by keyboard, receives a live shared update, rejects an internal-channel deep link, and removes already-open access without reloading. Desktop/mobile screenshots and scoped axe WCAG 2 A/AA, 2.1 AA, and 2.2 AA checks cover both readable and revoked client views. These checks are narrower than a full accessibility audit.

The browser runner records its database/identity/provider profile in the JSON report. PGlite writes `artifacts/onboarding-browser-report.json`; PostgreSQL writes `artifacts/onboarding-postgres-browser-report.json`. Failure traces use the corresponding `test-results/onboarding` or `test-results/onboarding-postgres` directory. Screenshots are under `artifacts/screenshots/onboarding-*.png`. `COFORM_ONBOARDING_FIXTURE_PORT` selects another loopback port if needed. Chromium must be installed using the repository’s pinned Playwright version. Screenshots contain synthetic invitation links for the already disposed fixture, never real account credentials.

```sh
COFORM_ONBOARDING_TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/coform_test \
  pnpm test:browser:onboarding
```

The selected database must be disposable, and its user must be able to create and
drop fixture schemas. An abruptly killed fixture may leave its uniquely named
schema for operator cleanup; it never truncates a preexisting application schema.
The PostgreSQL browser path is still a synthetic identity/provider rehearsal,
separate from verification against a real OIDC tenant and paid coding account.

Backup the `identities` and `invitations` tables with the rest of the database. Invalidate browser sessions and `login_transactions` during a disaster-recovery restore; an interrupted sign-in should restart from the login screen. The current recovery procedure documents which transient records it resets.

The implementation follows the [openid-client OIDC example](https://github.com/panva/openid-client/blob/main/examples/oidc.ts) and enables its [signature verification option](https://github.com/panva/openid-client/blob/main/docs/functions/enableNonRepudiationChecks.md). Live tenant configuration and an independent operator onboarding walkthrough remain release evidence to collect with the chosen identity account.
