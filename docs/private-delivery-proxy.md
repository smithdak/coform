# Protected staging over HTTPS

Remote teammates need a preview URL on the server, with a hostname separate from
Coform. [Fresh delivery setup](provider-delivery.md) pins that `previewOrigin`
while the delivery worker continues listening on `127.0.0.2`. Changing the port
alone does not isolate browser cookies.

Review [the Nginx template](../deploy/nginx.private-preview.conf) for the selected
hostname, certificate paths and backend port. Keep the preview within the same
private network perimeter as Coform. The proxy runs on the worker's host and
forwards only the preview cookie, forces the exact backend Host header, adds the
cookie's Secure flag, and preserves the worker's per-asset authorization and
security headers. It does not serve files directly from staging.

The template disables access and error logging because preview tickets appear in
`/open/` URLs. Any proxy in front of it must also avoid recording those URLs.
Keep certificates and private configuration outside source control. Installing
or reloading a proxy and configuring DNS/TLS are separate operator actions;
preparing delivery configuration does not perform them.

An unauthenticated request to the preview root returns 403. An authorized user
opens staging through the delivery review in Coform, which issues a short-lived
ticket for the current confirmed release. The preview's host-only HttpOnly cookie
does not contain the Coform session. Each subsequent asset request checks current
access; a cached page or old ticket cannot restore revoked server access.

## Reproduce the isolated transport check

Cache the pinned Node/build, protected-browser and Nginx images used by the
delivery and proxy guides. Install Playwright Chromium, then run against a
disposable local PostgreSQL database:

```bash
pnpm exec playwright install --with-deps chromium
TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx scripts/verify-delivery-proxy.ts
TEST_DATABASE_URL=postgres://USER:PASSWORD@127.0.0.1:PORT/DISPOSABLE_DB \
  node --import tsx --test scripts/delivery-proxy-interruption.test.ts
```

The [recorded rehearsal](../artifacts/private-delivery-proxy-report.json) passed
desktop and mobile checks in 28.68 seconds. It uses an actual PostgreSQL API,
Git repository, engineering broker, offline Docker build, protected application
verification, explicit synthetic human integration/release actions, and staged
files served through the exact Nginx template. It verifies:

- API-issued links use the reviewed HTTPS origin; an unexpected Host is denied.
- Preview cookies are Secure, HttpOnly, SameSite=Lax and isolated from Coform.
- Keyboard entry, completion and browser-local persistence work on desktop and
  mobile, with no scoped WCAG A/AA violations or horizontal overflow.
- Every staged asset matches the independently verified bytes and has no-store.
- Public membership revocation denies existing cookies and ticket reopening.
- Ticket URLs are absent from container logs, and all owned resources are removed.

All 330 measured source/asset hashes remained unchanged during that run. Both
screenshots were visually inspected. The first exploratory run exercised the
same browser behavior but failed its source-stability check after a type-only
test edit; only the subsequent unchanged-source run is recorded as passing.

The [interruption regression](../artifacts/private-delivery-proxy-interruption-report.json)
sends SIGTERM after the actual proxy starts. It separately checks that the exact
Docker container, PostgreSQL schema and private resource directory are gone.
The child handles the signal and reports an interrupted verification, rather
than a successful browser check. Startup settles before cleanup, including an
in-flight Docker creation; uncertain cleanup retains private evidence and fails.

Identities and engineering responses are synthetic. TLS uses a self-signed
loopback certificate. This does not certify a real issuer, trusted certificate,
DNS, installed perimeter, coding provider, external deployment or independent
human acceptance. The separate setup report establishes registration behavior;
this report establishes the declared physical delivery and HTTPS transport path.
