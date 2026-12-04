import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { credentialEncryptionAvailable, platformOpenAIKey, platformOpenAIKeyStatus, sealPlatformOpenAIKey } from "../src/lib/assistant/credential-vault.ts";

test("credential encryption authenticates the key version and revocation blocks fallback", () => {
  const previousRing = process.env.AGENTFLOW_AI_KEYRING;
  const previousActive = process.env.AGENTFLOW_AI_ACTIVE_KEY;
  try {
    const first = randomBytes(32).toString("base64");
    const second = randomBytes(32).toString("base64");
    process.env.AGENTFLOW_AI_KEYRING = JSON.stringify({ v1: first, v2: second });
    process.env.AGENTFLOW_AI_ACTIVE_KEY = "v1";
    assert.equal(credentialEncryptionAvailable(), true);
    const synthetic = "synthetic-provider-credential";
    const sealed = sealPlatformOpenAIKey(synthetic);
    assert.equal(sealed.version, "v1");
    assert.notEqual(sealed.encrypted, sealPlatformOpenAIKey(synthetic).encrypted);
    const row = { encrypted_key: sealed.encrypted, key_version: sealed.version };
    assert.equal(platformOpenAIKey(row, "synthetic-deployment-key"), synthetic);
    assert.equal(platformOpenAIKeyStatus(row, "synthetic-deployment-key"), "Encrypted key stored and readable");
    assert.equal(platformOpenAIKeyStatus({ encrypted_key: null, key_version: null }, "synthetic-deployment-key"), "Revoked");
    assert.equal(platformOpenAIKeyStatus(undefined, "synthetic-deployment-key"), "Deployment key configured");
    assert.equal(platformOpenAIKeyStatus(undefined), "No key configured");
    assert.equal(platformOpenAIKey(undefined, "invalid synthetic key"), undefined);
    assert.equal(platformOpenAIKeyStatus(undefined, "invalid synthetic key"), "Deployment key format is invalid");
    const bad = sealPlatformOpenAIKey("invalid synthetic key");
    const badRow = { encrypted_key: bad.encrypted, key_version: bad.version };
    assert.equal(platformOpenAIKey(badRow, "synthetic-deployment-key"), undefined);
    assert.equal(platformOpenAIKeyStatus(badRow), "Stored key format is invalid");
    assert.equal(platformOpenAIKey({ ...row, key_version: "v2" }, "synthetic-deployment-key"), undefined);
    const tampered = Buffer.from(row.encrypted_key, "base64");
    tampered[28] ^= 1;
    assert.equal(platformOpenAIKey({ ...row, encrypted_key: tampered.toString("base64") }, "synthetic-deployment-key"), undefined);
    assert.equal(platformOpenAIKey({ encrypted_key: null, key_version: null }, "synthetic-deployment-key"), undefined);
    assert.equal(platformOpenAIKey(undefined, "synthetic-deployment-key"), "synthetic-deployment-key");
    process.env.AGENTFLOW_AI_ACTIVE_KEY = "v2";
    const sealForV2 = sealPlatformOpenAIKey(synthetic);
    assert.equal(sealForV2.version, "v2");
    process.env.AGENTFLOW_AI_KEYRING = JSON.stringify({ v2: second });
    assert.equal(platformOpenAIKey(row, "synthetic-deployment-key"), undefined);
    assert.equal(platformOpenAIKeyStatus(row, "synthetic-deployment-key"), "Stored key cannot be decrypted");
    process.env.AGENTFLOW_AI_ACTIVE_KEY = "missing";
    assert.equal(credentialEncryptionAvailable(), false);
    assert.throws(() => sealPlatformOpenAIKey("synthetic-replacement"), { message: "Credential encryption key unavailable" });
    assert.equal(platformOpenAIKey({ encrypted_key: sealForV2.encrypted, key_version: sealForV2.version }), synthetic);
    process.env.AGENTFLOW_AI_ACTIVE_KEY = "v2";
    process.env.AGENTFLOW_AI_KEYRING = "malformed";
    assert.equal(credentialEncryptionAvailable(), false);
  } finally {
    if (previousRing === undefined) delete process.env.AGENTFLOW_AI_KEYRING;
    else process.env.AGENTFLOW_AI_KEYRING = previousRing;
    if (previousActive === undefined) delete process.env.AGENTFLOW_AI_ACTIVE_KEY;
    else process.env.AGENTFLOW_AI_ACTIVE_KEY = previousActive;
  }
});
