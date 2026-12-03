import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FREE_EMAIL_DOMAINS, isFreeEmail } from "./work-email";

describe("isFreeEmail", () => {
  it("flags consumer providers, ignoring case and spaces", () => {
    expect(isFreeEmail(" Someone@GMAIL.com ")).toBe(true);
    expect(isFreeEmail("a@hotmail.co.uk")).toBe(true);
  });
  it("allows company domains, including subdomains of nothing on the list", () => {
    expect(isFreeEmail("tavneet@signalcapital.com")).toBe(false);
    expect(isFreeEmail("hr@gmail.co.uk.acme.com")).toBe(false);
  });
});

it("matches the database list", () => {
  const sql = readFileSync("supabase/migrations/20261203130000_require_work_email.sql", "utf8");
  const block = sql.slice(sql.indexOf("ARRAY["), sql.indexOf("]::text[]"));
  const dbDomains = [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]).sort();
  expect(dbDomains).toEqual([...FREE_EMAIL_DOMAINS].sort());
});
