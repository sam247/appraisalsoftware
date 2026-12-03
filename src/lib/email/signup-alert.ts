import { escapeHtml } from "@/lib/documents/print-html";

export type SignupAlertPayload = {
  org_name?: string | null;
  owner_email?: string | null;
  owner_name?: string | null;
  created_at?: string | null;
};

/** Plain internal notice: who signed up, so they can be contacted quickly. */
export function buildSignupAlert(payload: SignupAlertPayload): { text: string; html: string } {
  const when = payload.created_at
    ? new Date(payload.created_at).toLocaleString("en-GB", { timeZone: "Europe/London" })
    : "Unknown";
  const text = [
    "New Appraisal Software sign-up",
    "",
    `Workspace: ${payload.org_name || "Not supplied"}`,
    `Name: ${payload.owner_name || "Not supplied"}`,
    `Email: ${payload.owner_email || "Not supplied"}`,
    `Signed up: ${when} (UK time)`,
  ].join("\n");
  return { text, html: `<div style="white-space:pre-wrap;font-family:sans-serif">${escapeHtml(text)}</div>` };
}
