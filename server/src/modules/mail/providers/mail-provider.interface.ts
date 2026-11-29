import type { MailDispatchPayload, MailDispatchResult, MailProviderKind } from '../mail.types.js';

export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');

export class MailDeliveryUncertainError extends Error {}

export interface MailProvider {
  readonly kind: MailProviderKind;
  readonly dispatchBudgetMs?: number;
  close?(): void;
  send(payload: MailDispatchPayload): Promise<MailDispatchResult>;
}
