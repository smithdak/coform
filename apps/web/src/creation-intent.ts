import { api, ApiError } from './api';
import { conversationSendFailure } from './conversation-drafts';

type Send = <T>(path: string, options: { method: string; body: unknown; idempotencyKey: string }) => Promise<T>;

/** One explicit creation command, including retries after an unknown response. */
export class CreationIntent<T> {
  readonly idempotencyKey = crypto.randomUUID();
  readonly body: unknown;
  saved: T | undefined;
  uncertain = false;
  private inFlight: Promise<T> | undefined;

  constructor(readonly path: string, body: unknown) {
    // Snapshot the wire representation before a form or source selection changes.
    this.body = freeze(JSON.parse(JSON.stringify(body)) as unknown);
  }

  execute(send: Send = api): Promise<T> {
    if (this.saved !== undefined) return Promise.resolve(this.saved);
    if (this.inFlight) return this.inFlight;
    this.inFlight = send<T>(this.path, { method: 'POST', body: this.body, idempotencyKey: this.idempotencyKey }).then((result) => {
      this.saved = result;
      this.uncertain = false;
      return result;
    }).catch((cause: unknown) => {
      // A later refusal cannot prove an earlier lost response did not commit.
      // Use the same trusted-response boundary as message creation: a gateway
      // timeout or unclassified 4xx does not prove that the command was refused.
      this.uncertain = conversationSendFailure({ wasUnconfirmed: this.uncertain,
        ...(cause instanceof ApiError ? { status: cause.status, code: cause.code } : {}),
      }) === 'unconfirmed';
      throw cause;
    }).finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }
}

function freeze(value: unknown): unknown {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
  return value;
}
