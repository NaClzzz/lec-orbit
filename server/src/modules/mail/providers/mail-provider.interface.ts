import type { MailDispatchPayload, MailDispatchResult, MailProviderKind } from '../mail.types.js';

export const MAIL_PROVIDER = Symbol('MAIL_PROVIDER');

export interface MailProvider {
  readonly kind: MailProviderKind;
  send(payload: MailDispatchPayload): Promise<MailDispatchResult>;
}
