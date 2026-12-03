/**
 * Consumer email providers. New workspaces must use a work address.
 * Keep in sync with private.free_email_domains() in
 * supabase/migrations/20261203130000_require_work_email.sql (a test checks this).
 */
export const FREE_EMAIL_DOMAINS = [
  "aol.com", "btinternet.com", "btopenworld.com", "gmail.com", "gmx.com", "gmx.co.uk",
  "gmx.net", "googlemail.com", "hotmail.co.uk", "hotmail.com", "icloud.com", "live.co.uk",
  "live.com", "mac.com", "mail.com", "me.com", "msn.com", "ntlworld.com", "outlook.com",
  "pm.me", "proton.me", "protonmail.com", "sky.com", "talktalk.net", "tiscali.co.uk",
  "virginmedia.com", "yahoo.co.uk", "yahoo.com", "yandex.com", "ymail.com", "zoho.com",
] as const;

const FREE = new Set<string>(FREE_EMAIL_DOMAINS);

export const WORK_EMAIL_REQUIRED =
  "Please sign up with your work email. If your organisation doesn't have its own email domain, contact us and we'll set you up.";

export function isFreeEmail(email: string): boolean {
  const domain = email.trim().toLowerCase().split("@").pop() ?? "";
  return FREE.has(domain);
}
