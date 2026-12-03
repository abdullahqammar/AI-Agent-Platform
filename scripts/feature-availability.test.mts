import assert from "node:assert/strict";
import { test } from "node:test";
import { readWorkspaceEntitlement } from "../src/lib/workspace-entitlements.ts";
import { featureAvailable } from "../src/lib/feature-availability.ts";

const workspace = "73179cd5-eaf8-4cea-8f22-5cfa1742d201";
const enabled = {
  AGENTFLOW_RELEASED_FEATURES: "local-inference",
  AGENTFLOW_WORKSPACE_ENTITLEMENTS: `${workspace}:local-inference`,
  AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES: `${workspace}:local-inference`,
};

test("local inference requires all three feature controls", () => {
  for (const control of Object.keys(enabled)) {
    assert.equal(featureAvailable("local-inference", workspace, { ...enabled, [control]: undefined }), false, control);
  }
  assert.equal(featureAvailable("local-inference", workspace, enabled), true);
});

test("another workspace's grant or preference never enables local inference", () => {
  assert.equal(featureAvailable("local-inference", "6d35c7ed-abc5-4c09-ad0d-905a0baf6707", enabled), false);
  assert.equal(featureAvailable("local-inference", workspace, {}), false);
});

test("an explicit workspace preference overrides only the deployment preference", () => {
  assert.equal(featureAvailable("local-inference", workspace, enabled, false), false);
  assert.equal(featureAvailable("local-inference", workspace, enabled, null), true);
  const noPreference = { ...enabled, AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES: undefined };
  assert.equal(featureAvailable("local-inference", workspace, noPreference, true), true);
  assert.equal(featureAvailable("local-inference", workspace, { ...noPreference, AGENTFLOW_RELEASED_FEATURES: undefined }, true), false);
  assert.equal(featureAvailable("local-inference", workspace, { ...noPreference, AGENTFLOW_WORKSPACE_ENTITLEMENTS: undefined }, true), false);
});

test("workspace plans determine entitlements independently of preference and release", () => {
  const second = "6d35c7ed-abc5-4c09-ad0d-905a0baf6707";
  const planEnvironment = {
    ...enabled,
    AGENTFLOW_FEATURE_PLANS: JSON.stringify({ standard: [], managed: ["local-inference"] }),
    AGENTFLOW_WORKSPACE_PLANS: JSON.stringify({ [workspace]: "standard", [second]: "managed" }),
  };
  assert.equal(featureAvailable("local-inference", workspace, planEnvironment, true), false);
  assert.equal(featureAvailable("local-inference", second, planEnvironment, true), true);
  assert.equal(featureAvailable("local-inference", second, planEnvironment, false), false);
  assert.equal(featureAvailable("local-inference", second, { ...planEnvironment, AGENTFLOW_RELEASED_FEATURES: "" }, true), false);
});

test("invalid and missing plan configuration denies rather than using legacy grants", () => {
  const catalog = JSON.stringify({ standard: ["local-inference"] });
  for (const planEnvironment of [
    { AGENTFLOW_FEATURE_PLANS: catalog },
    { AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: "invalid" },
    { AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: "{}" },
    { AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: JSON.stringify({ [workspace]: "unknown" }) },
    { AGENTFLOW_FEATURE_PLANS: JSON.stringify({ standard: ["unregistered-feature"] }), AGENTFLOW_WORKSPACE_PLANS: JSON.stringify({ [workspace]: "standard" }) },
  ]) {
    assert.equal(featureAvailable("local-inference", workspace, { ...enabled, ...planEnvironment }, true), false);
  }
});

test("entitlement diagnostics distinguish direct grants, empty plans and configuration failures", () => {
  assert.deepEqual(readWorkspaceEntitlement(workspace, enabled), {
    source: "direct", features: ["local-inference"],
  });
  const catalog = JSON.stringify({ standard: [] });
  const assignment = (plan: string) => JSON.stringify({ [workspace]: plan });
  assert.deepEqual(readWorkspaceEntitlement(workspace, {
    ...enabled, AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: assignment("standard"),
  }), { source: "plan", plan: "standard", features: [] });
  for (const [workspacePlans, expected] of [
    ["{}", "unassigned"],
    [assignment("missing"), "missing-plan"],
    [assignment("constructor"), "missing-plan"],
    ["invalid", "invalid"],
  ] as const) {
    assert.deepEqual(readWorkspaceEntitlement(workspace, {
      ...enabled, AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: workspacePlans,
    }), { source: expected, features: [] });
  }
});

test("entitlement lookup invalidates cached grants when configuration changes", () => {
  const environment = {
    ...enabled,
    AGENTFLOW_FEATURE_PLANS: JSON.stringify({ managed: ["local-inference"] }),
    AGENTFLOW_WORKSPACE_PLANS: JSON.stringify({ [workspace]: "managed" }),
  };
  assert.equal(featureAvailable("local-inference", workspace, environment), true);
  environment.AGENTFLOW_WORKSPACE_PLANS = "{}";
  assert.equal(featureAvailable("local-inference", workspace, environment), false);
  environment.AGENTFLOW_WORKSPACE_PLANS = JSON.stringify({ [workspace]: "managed" });
  environment.AGENTFLOW_FEATURE_PLANS = "invalid";
  assert.equal(featureAvailable("local-inference", workspace, environment), false);
  environment.AGENTFLOW_FEATURE_PLANS = JSON.stringify({ managed: [] });
  assert.equal(featureAvailable("local-inference", workspace, environment), false);
});
