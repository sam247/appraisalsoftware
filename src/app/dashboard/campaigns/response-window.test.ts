import { describe, expect, it } from "vitest";
import { earliestCloseDate, extendDateBounds } from "./presentation";
import { buildSignupAlert } from "@/lib/email/signup-alert";

describe("earliestCloseDate", () => {
  it("is three days after the send date", () => {
    expect(earliestCloseDate("2026-12-30", "Europe/London")).toBe("2027-01-02");
  });
  it("counts from today in the campaign timezone when sending now", () => {
    // 23:30 UTC on 3 Dec is already 4 Dec in Auckland.
    const now = new Date("2026-12-03T23:30:00Z");
    expect(earliestCloseDate("", "Europe/London", now)).toBe("2026-12-06");
    expect(earliestCloseDate("", "Pacific/Auckland", now)).toBe("2026-12-07");
  });
});

describe("extendDateBounds", () => {
  const now = Date.parse("2026-12-03T12:00:00Z");
  it("suggests two weeks out when the campaign has closed", () => {
    expect(extendDateBounds("2026-11-30T23:59:59Z", "Europe/London", now)).toEqual({
      earliest: "2026-12-04",
      suggested: "2026-12-17",
    });
  });
  it("keeps a future close date as the suggestion", () => {
    expect(extendDateBounds("2026-12-20T23:59:59Z", "Europe/London", now).suggested).toBe("2026-12-20");
  });
});

describe("buildSignupAlert", () => {
  it("lists the workspace and owner and escapes HTML", () => {
    const { text, html } = buildSignupAlert({
      org_name: "Acme <Ltd>",
      owner_email: "a@acme.test",
      owner_name: null,
      created_at: "2026-12-03T09:00:00Z",
    });
    expect(text).toContain("Workspace: Acme <Ltd>");
    expect(text).toContain("Name: Not supplied");
    expect(html).toContain("Acme &lt;Ltd&gt;");
  });
});
