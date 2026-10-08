# Realtime document shutdown and recovery

The room service confirms a save only after the API commits the canonical document state and the current audience remains authorized. A disconnected client, a lost response or a failed shutdown does not prove that its last write failed. Reconnect through the current authorized service to reload durable API state; do not replace the document with an older client snapshot to resolve uncertainty.

Graceful shutdown rejects new authentication, synchronization and presence work. It stops listening, drains accepted API requests and room queues, including documents that are still initializing, then closes the remaining TCP transports. Concurrent stop calls share the same result. A stopped service object cannot be restarted; a new process or service instance loads the API's canonical state and rechecks current session and membership access.

The drain has a 15-second deadline. API requests retain their existing ten-second transport deadline. If an installation check or another drain operation stalls, shutdown closes the remaining transports and rejects with an explicit unconfirmed-operation error. The executable records `realtime.shutdown.failed`; a failed signal-driven shutdown exits with status 1 after transports close, and lifecycle fencing retains its separate hard-stop deadline. A delayed installation check cannot initiate a later API request, and a delayed write response cannot publish a save receipt after shutdown. Any write already sent to the API retains its actual durable outcome, which the replacement must read.

Focused verification uses a separately selected test PostgreSQL database and fresh disposable schemas:

```sh
COFORM_REALTIME_RESTART_TEST_DATABASE_URL="$COFORM_TEST_DATABASE_URL" \
  node --import tsx --test scripts/verification/realtime-restart-fixture.test.ts
pnpm exec playwright test e2e/realtime-access.spec.ts
```

The fixture covers actual transport reconnect, durable reload, revoked membership, pending initialization before commit, committed initialization with a lost response, failed initialization, and an installation check that outlives the real shutdown deadline. Provider calls and installed service restarts are absent. These protocol checks complement the separately reviewed container restart procedure; they do not themselves certify an installed image or independent operator acceptance.

The later [installed current-image rehearsal](../artifacts/installed-core-restart-verification.json) also passes a reviewed restart of the exact realtime container with an API-created document, an existing WebSocket client, automatic reconnect, fresh durable reload and revoked-member refusal. It runs `35b847f` application bytes with `a60eeb3` tooling alongside all core-role epochs and a complete second backup. Its [independent audit](../artifacts/installed-core-restart-independent-audit.json) confirms source and cleanup evidence; later runtime changes and independent installed acceptance remain separate.
