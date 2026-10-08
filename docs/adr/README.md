# Architecture decisions

[Documentation](../README.md) · [Product architecture](../../Coform-Architecture.md) · [Implementation status](../implementation-status.md)

The decisions behind Coform’s shared workspace, execution boundaries, and delivery flow. Each record preserves the status and evidence available when that decision was recorded; later implementation may have advanced beyond it.

## Read by topic

| Topic | Decisions |
| :--- | :--- |
| Foundation | [Build order and local development](0001-build-order-and-local-development.md) |
| Execution and delivery | [Captured context](0002-context-and-delivery-boundaries.md) · [Shared allowance](0003-execution-reservations.md) · [Engineering runtime](0004-engineering-runtime-boundary.md) · [Business acceptance](0005-business-acceptance.md) |
| Collaborative documents | [Canonical state and proposals](0006-canonical-document-proposals.md) · [Fenced agent suggestions](0007-fenced-document-suggestions.md) · [Linked discussion](0008-linked-document-discussion.md) |
| Planning and scheduling | [Reviewed dependencies](0009-reviewed-dependency-plans.md) · [Durable dispatch](0010-durable-dispatcher-progress.md) |

## Decision register

| ADR | Decision | Companion guide |
| :--- | :--- | :--- |
| **0001** | [Build shared foundations as vertical slices](0001-build-order-and-local-development.md) | [Local development](../local-development.md) |
| **0002** | [Capture execution inputs and preserve the delivery boundary](0002-context-and-delivery-boundaries.md) | [Local delivery](../local-delivery.md) |
| **0003** | [Persist shared execution reservations before dispatch](0003-execution-reservations.md) | [Execution allowance](../execution-limits.md) |
| **0004** | [Produce repository candidates through a bounded runtime](0004-engineering-runtime-boundary.md) | [Local engineering](../local-engineering.md) |
| **0005** | [Preserve accepted business conditions through delivery](0005-business-acceptance.md) | [Business acceptance](../local-business-acceptance.md) |
| **0006** | [Persist canonical document edits before broadcasting proposals](0006-canonical-document-proposals.md) | [Document suggestions](../local-document-proposals.md) |
| **0007** | [Produce document suggestions through fenced executions](0007-fenced-document-suggestions.md) | [Agent suggestion requests](../local-document-proposals.md#ask-the-assigned-agent) |
| **0008** | [Keep a document and its originating discussion together](0008-linked-document-discussion.md) | [Linked discussion](../local-document-discussion.md) |
| **0009** | [Review dependency plans and exact prerequisite acceptance](0009-reviewed-dependency-plans.md) | [Dependency plans](../local-dependency-plans.md) |
| **0010** | [Persist dispatcher progress and pending work](0010-durable-dispatcher-progress.md) | [Dispatcher configuration](../local-dispatcher.md) |
| **0011** | [Connect ChatGPT plan access to bounded shared execution](0011-subscription-shared-execution.md) | [Release backlog](../release-program.json) |

## Use a decision record

1. Read the decision and its scope before changing the corresponding boundary.
2. Follow the companion guide for setup and supported operating procedures.
3. Check [implementation status](../implementation-status.md) for current evidence and the [roadmap](../remaining-architecture.md) for remaining work.

Acceptance of an architecture decision does not establish completion of the full product or certification of a live provider, deployment, or customer outcome.
