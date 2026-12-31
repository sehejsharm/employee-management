import "server-only";
import { createHmac } from "node:crypto";

/**
 * Launch tickets for the single Focus Realm website: short-lived, signed
 * proof that the Workspace just authenticated and authorized someone for the
 * HR console, the Sales CRM or Mail Merge, handed off via /launch/hr,
 * /launch/crm and /launch/mail.
 *
 * Ticket: base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, that
 * first part)) — the HMAC covers the base64url TEXT of the payload, not the
 * raw JSON bytes. This exact format is verified on the HR console side by
 * lib/onboarding/hub.server.ts (sehejsharm/focusrealmhr); keep the two in sync.
 *
 * Payload: { v: 1, app: <LaunchApp>, sub: <employeeCode>,
 * name: <full name>, role: <Role>, email?: <work email — "mail" only>,
 * ownEmail?: <true if nobody else here uses that email — "mail" only>,
 * iat: <now, seconds>, exp: <now + TICKET_LIFETIME_SECONDS> }.
 */
/** "crm-access" opens nothing: it only asks the CRM whether someone has a login there (./crm-access.ts). */
export type LaunchApp = "hr" | "crm" | "mail" | "crm-access";

export const TICKET_LIFETIME_SECONDS = 60;

export interface LaunchPayload {
  v: 1;
  app: LaunchApp;
  sub: string;
  name: string;
  role: string;
  /** Only in "mail" tickets. */
  email?: string;
  /** Only in "mail" tickets: the email is theirs alone, so Mail Merge may link an account made with it. */
  ownEmail?: boolean;
  iat: number;
  exp: number;
}

/** Signs a launch ticket for `person` into `app`, valid for TICKET_LIFETIME_SECONDS. */
export function signLaunchTicket(secret: string, app: LaunchApp, person: { employeeCode: string; name: string; role: string; email?: string; ownEmail?: boolean }): string {
  const iat = Math.floor(Date.now() / 1000);
  const payload: LaunchPayload = {
    v: 1,
    app,
    sub: person.employeeCode,
    name: person.name,
    role: person.role,
    ...(app === "mail" && person.email ? { email: person.email, ownEmail: Boolean(person.ownEmail) } : {}),
    iat,
    exp: iat + TICKET_LIFETIME_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}
