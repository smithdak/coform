import { z } from 'zod';
import type { SubscriptionConnectionRef as CanonicalConnectionRef } from '@coform/contracts';

export const ISSUER = 'https://auth.openai.com';
export const RESOURCE = 'https://api.openai.com/v1';
export const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
export const CALLBACK_PATH = '/auth/callback';
const identifier = z.string().min(1).max(128);
export const SelectionSchema = z.object({ ownerId: identifier, connectionId: identifier }).strict();
export type Selection = z.infer<typeof SelectionSchema>;
export type SubscriptionConnectionRef = CanonicalConnectionRef;
export type ConnectionStatus = 'disconnected' | 'ready' | 'plan-disabled' | 'reauthorization-required' | 'refresh-uncertain';
export type SubscriptionObservation = {
  connection: SubscriptionConnectionRef; label: string; status: ConnectionStatus; planUsageEnabled: boolean;
};
export type OperationOptions = { signal?: AbortSignal };
export const IdentitySchema = z.object({ issuer: z.literal(ISSUER), subject: z.string().min(1).max(500), email: z.string().max(500).optional() }).strict();
export const CredentialsSchema = z.object({
  accessToken: z.string().min(1).max(32_768), refreshToken: z.string().min(1).max(32_768).optional(),
  idToken: z.string().min(1).max(32_768), idTokenNonce: z.string().min(1).max(500),
  scopes: z.array(z.string().min(1).max(200)).max(100), expiresAt: z.number().int().positive(),
  earliestRefreshAt: z.number().int().nonnegative(), savedAt: z.number().int().positive(),
}).strict();
export type Credentials = z.infer<typeof CredentialsSchema>;
export const TransferSchema = z.object({
  version: z.literal(1), app: z.literal('Coform'), transferId: z.string().uuid(), ownerId: identifier, connectionId: identifier,
  label: z.string().min(1).max(100), clientId: z.string().min(1).max(500).refine((v) => v !== 'dynamic_agent_client'),
  identity: IdentitySchema, credentials: CredentialsSchema, sourceHostId: z.string(), expiresAt: z.number().int().positive(),
}).strict();
export const RecordSchema = z.object({
  version: z.literal(1), app: z.literal('Coform'), ownerId: identifier, connectionId: identifier,
  bindingNonce: z.string().uuid(), hostId: z.string().regex(/^urn:uuid:[0-9a-f-]{36}$/),
  revision: z.number().int().positive(), label: z.string().min(1).max(100),
  clientId: z.string().min(1).max(500).refine((v) => v !== 'dynamic_agent_client').optional(),
  identity: IdentitySchema.optional(), credentials: CredentialsSchema.optional(),
  status: z.enum(['disconnected', 'ready', 'plan-disabled', 'reauthorization-required', 'refresh-uncertain', 'transferred']),
  refreshPending: z.boolean().default(false),
  pending: z.object({
    state: z.string(), nonce: z.string(), verifier: z.string(), redirectUri: z.string(),
    expiresAt: z.number().int(), phase: z.enum(['waiting', 'exchanging']),
  }).strict().optional(),
  remoteRevocation: z.enum(['confirmed', 'unconfirmed', 'not-requested']).optional(),
  transferPending: z.object({ path: z.string(), bundle: TransferSchema }).strict().optional(),
  importedTransferDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export type Registration = z.infer<typeof RecordSchema>;
export class SubscriptionAuthError extends Error {
  constructor(readonly code: string) { super(code); this.name = 'SubscriptionAuthError'; }
}
export function fail(code: string): never { throw new SubscriptionAuthError(code); }
