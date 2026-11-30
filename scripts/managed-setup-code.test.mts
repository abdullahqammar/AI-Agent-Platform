import assert from "node:assert/strict";
import { test } from "node:test";
import { issueManagedSetupCode, verifyManagedSetupCode } from "../src/lib/managed-setup-code.ts";

test("managed setup codes bind the signed-in subject and expire", () => {
  const secret = "synthetic-managed-setup-test-secret";
  const now = 1700000000000;
  const code = issueManagedSetupCode("customer-subject", secret, now);
  const verified = verifyManagedSetupCode(code, secret, now);
  assert.equal(verified?.subject, "customer-subject");
  assert.match(verified?.nonce ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(verifyManagedSetupCode(code, secret, now + 15 * 60 * 1000), undefined);
  assert.equal(verifyManagedSetupCode(code, secret + "-other", now), undefined);
  const [payload, signature] = code.split(".");
  const tampered = Buffer.from(JSON.stringify({ ...verified, subject: "different-account" })).toString("base64url");
  assert.equal(verifyManagedSetupCode(tampered + "." + signature, secret, now), undefined);
  assert.equal(verifyManagedSetupCode(payload + ".A", secret, now), undefined);
});
