import assert from "node:assert/strict";
import { test } from "node:test";
import { formatMicrodollars } from "../src/lib/whatsapp/cost-format.ts";

test("provider cost displays preserve exact integer microdollars", () => {
  assert.equal(formatMicrodollars(0), "$0.00");
  assert.equal(formatMicrodollars("18"), "$0.000018");
  assert.equal(formatMicrodollars(-18), "-$0.000018");
  assert.equal(formatMicrodollars(BigInt("9007199254740993")), "$9,007,199,254.740993");
});
