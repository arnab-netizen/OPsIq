/**
 * Canonical public mailboxes for OpsIQ (owner-confirmed). Two separate existing accounts with distinct purposes:
 *
 * - SUPPORT_EMAIL: customer and technical support, account and data requests (access, correction, deletion, export),
 *   privacy requests, refund and billing help, error-page help, and security vulnerability reports.
 * - CONTACT_EMAIL: general, commercial and editorial enquiries (pricing questions, partnerships, press, outreach footers).
 *
 * Every customer-facing link reads from here so a future mailbox change is one edit. Do not add another address
 * without explicit owner confirmation and do not substitute one mailbox for the other. Having an address says
 * nothing about response-time commitments.
 */
export const SUPPORT_EMAIL = "support@opsiq.solutions";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;
export const CONTACT_EMAIL = "contact.us@opsiq.solutions";
export const CONTACT_MAILTO = `mailto:${CONTACT_EMAIL}`;
