# 0011 — Connect ChatGPT plan access to bounded shared execution

Date: 8 October 2026

Status: implementation in progress; live account and release acceptance unverified.

## Context

The initial release requires one real coding provider. It does not require separate API billing. Private Codex sessions already support ChatGPT authentication, but shared document, participation and protected engineering execution were wired only to API credentials. Sharing a private session's final response does not certify an implementation or give it delivery authority.

OpenAI documents a Sign in with ChatGPT flow for eligible local and open-source applications, including self-hosted operation. This flow can authorize public Responses API requests using the user's ChatGPT plan. Account eligibility and completed inference must be verified; an identity login or populated model picker is insufficient.

## Decision

Implement a Coform-owned subscription connection and use it for shared requirements documents, discipline deliverables, document suggestions, shared responses and brokered engineering. Keep private native sessions separate. The subscription transport invokes the public Responses endpoint without launching a native process with shell or filesystem tools. Existing broker operations, source checks, immutable checkpoints, independent build/verification, and distinct human integration and release decisions remain authoritative.

Each connection belongs to a Coform user. Shared execution requires explicit, current consent bound to that connection's generation, scope, agent, purpose and model. Admission captures an immutable binding; revocation or a changed registration cannot authorize old work. Credentials stay in protected runtime storage, never browser state, public DTOs, artifacts, Git, or private-session history. The connection uses its own authorization flow; it does not import another application's authentication cache.

Use authorization code with PKCE, state and nonce, validate the ID token and granted plan-use scope, and retain the issued client registration before exchanging a code. Serialize rotating refreshes and replace credentials atomically. Local callbacks bind only to loopback. Self-hosted setup may securely transfer the same application's selected credential session, preserving the destination host identity and giving that host ownership of subsequent refreshes.

Requests use streaming with storage disabled and explicit bounded context. Only a completed response can produce a result. Partial output, failure events and disconnected streams cannot publish artifacts or trigger tools. Engineering exposes only the existing authorized broker operations. Cancellation stops local processing and tool effects; it does not assert the provider stopped remote computation. Durable dispatch records prevent blind replay after interruption.

Subscription execution still consumes persisted runtime, attempt and concurrency allowances. Observed tokens are recorded when supplied. Local limits cannot promise an exact remote token or invoice cap: the documented subscription route does not accept `max_output_tokens`. Show plan usage and unknown observations truthfully, alongside provider-managed plan controls. Do not fabricate a zero-dollar bill or silently fall back to a paid API key.

## Verification and release boundary

Protocol tests must cover identity validation, scope/owner isolation, refresh races, revoked consent, configuration drift, SSE terminal failures, bounded broker calls, interrupted requests and non-replay. They use synthetic OAuth and model responses and cannot establish a real account entitlement. Existing browser, PostgreSQL, delivery and recovery checks remain required for affected paths.

A real owner must complete Coform's sign-in and authorize the scoped evaluation. A completed useful engagement, independent verification, reviewed delivery, recovery rehearsal and independent operator acceptance remain release requirements. Existing historical evidence retains its original source and profile boundaries.

## Official references

- [ChatGPT plan usage](https://developers.openai.com/siwc/token-sharing-open-source)
- [Registration and sign-in](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
- [Accounts and sessions](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
- [Models and inference](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
- [Preview limitations](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)
- [Self-hosted VMs](https://developers.openai.com/siwc/token-sharing-open-source/self-hosted-vms)
