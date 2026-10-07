# Private-team HTTPS proxy verification

This rehearsal runs the repository's [Nginx template](../deploy/nginx.private-team.conf) against the actual API and realtime service with disposable PostgreSQL. It covers Secure session cookies, server-sent events and WebSocket collaboration through HTTPS on desktop and a 390-pixel mobile viewport. The certificate is self-signed and the identity provider signs synthetic OIDC tokens; no real tenant, certificate issuer, account or deployment is certified.

## Reproduce

Use Linux, a disposable PostgreSQL database published on `127.0.0.1`, workspace dependencies, OpenSSL, and a local Docker daemon at `/var/run/docker.sock`. Build the web application first. The fixture requires this exact image already cached and uses `--pull never`:

```text
nginx@sha256:0985e772fb9f729e6fa0980da05fca5d9c468e870eed43071545afa9d2e27d94
```

Run from the repository root:

```sh
pnpm --filter @coform/web build
COFORM_ONBOARDING_TEST_DATABASE_URL=<disposable-loopback-postgres-url> \
  pnpm exec playwright test --config playwright.proxy.config.ts
COFORM_ONBOARDING_TEST_DATABASE_URL=<disposable-loopback-postgres-url> \
  node --import tsx --test scripts/private-proxy-fixture.test.ts
```

Playwright Chromium must be installed; `PLAYWRIGHT_BROWSERS_PATH` or `COFORM_CHROMIUM_PATH` can point to an existing installation. The default fixture ports are HTTPS `3143`, API `3144` and realtime `3145`; set `COFORM_PROXY_FIXTURE_PORT` to move this consecutive range. The browser run refuses an existing server. Keep measured source and built web assets unchanged while it runs; the report records their SHA-256 hashes and an end-of-run assertion detects changes.

## Executed boundaries

Each viewport starts with zero human actors, engagements and identities. Two people use the real OIDC code/PKCE/session flow against signed synthetic identity responses, bootstrap a workspace and accept an invitation. Both receive `Secure`, `HttpOnly`, `SameSite=Lax` session cookies; browser JavaScript cannot read the session cookie.

An actual EventSource traverses Nginx and receives the exact posted message while the second participant sees it in the channel. Both participants then share a document over `wss://…/collaboration`. The second browser receives the edit, and an API read confirms its durable canonical content. The document view passes scoped WCAG A/AA axe checks, horizontal-overflow and visible-control bounds checks. Screenshots retain the desktop and mobile editor state.

A public, revision-checked membership revocation closes the participant's existing WebSocket and EventSource. Later document and event-stream requests return `403`. No provider is configured or invoked, and no customer acceptance is fabricated.

The startup regression deliberately occupies the realtime port and then the API port. Each case preserves the original bind error, closes every fixture service and leaves no new PostgreSQL schema. It also sends SIGTERM after the proxy installs its shutdown handlers but before startup finishes, then checks that no owned temporary directory or schema remains. The test is explicitly skipped without the disposable database URL.

## Isolation and cleanup

The fixture never reads `.env`, installed configuration, certificate files, private registry configuration or team data. It launches the API with a minimal environment, creates a fresh `coform_browser_*` schema, and generates a temporary one-day certificate. Nginx uses an empty private Docker configuration, a random owned container name, a read-only root, dropped capabilities, no privilege escalation, a numeric unprivileged UID, a 128 MB memory limit, one CPU and a 64-process limit. The host network is required to reach the loopback-only API and realtime services; the configured TLS listener also binds only `127.0.0.1`. This is a trusted proxy fixture, not a sandbox for untrusted code.

Proxy startup has a 45-second readiness deadline and bounded child commands. Shutdown waits for an in-flight startup operation before removing its container, so a delayed Docker create cannot occur after cleanup. The container has an owned random name before creation, allowing cleanup after a lost create response. The API fixture registers shutdown handling before optional realtime startup, explicitly catches its underlying HTTP bind error, attempts each cleanup independently, and bounds schema-drop queries. Forced child termination or missing cleanup confirmation is reported as a failure and retains the private fixture directory for inspection.

Playwright writes `artifacts/private-proxy-browser-report.json`, including measured-source hashes and per-viewport transport attachments. Screenshots are `artifacts/screenshots/private-proxy-live-desktop.png` and `private-proxy-live-mobile.png`. The automated browser assertions and screenshots cover this synthetic loopback profile. Trusted certificate issuance/renewal, DNS, an actual OIDC tenant, the final network perimeter and an independent operator's installation remain separate release gates.

The October 7, 2026 run passed both browser journeys in 15.2 seconds, with no skipped or flaky tests. Each viewport retained seven received WebSocket frames, confirmed durable shared content, and observed revocation of both open transports. All 37 measured source/asset hashes stayed unchanged. The startup regression passed its three fault cases in 2.4 seconds. Screenshots were inspected at both viewport sizes; no document controls were clipped. The owned Nginx container list was empty after cleanup.
