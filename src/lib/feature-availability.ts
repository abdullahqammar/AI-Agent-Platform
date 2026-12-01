import { workspaceEntitled, type WorkspaceFeature } from "./workspace-entitlements.ts";

type FeatureEnvironment = {
  AGENTFLOW_RELEASED_FEATURES?: string;
  AGENTFLOW_WORKSPACE_ENTITLEMENTS?: string;
  AGENTFLOW_FEATURE_PLANS?: string;
  AGENTFLOW_WORKSPACE_PLANS?: string;
  AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES?: string;
};

function featureEnvironment(): FeatureEnvironment {
  return {
    AGENTFLOW_RELEASED_FEATURES: process.env.AGENTFLOW_RELEASED_FEATURES,
    AGENTFLOW_WORKSPACE_ENTITLEMENTS: process.env.AGENTFLOW_WORKSPACE_ENTITLEMENTS,
    AGENTFLOW_FEATURE_PLANS: process.env.AGENTFLOW_FEATURE_PLANS,
    AGENTFLOW_WORKSPACE_PLANS: process.env.AGENTFLOW_WORKSPACE_PLANS,
    AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES: process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES,
  };
}

function includesEntry(entries: string | undefined, value: string): boolean {
  return entries?.split(",").some(entry => entry.trim() === value) ?? false;
}

export function featureReleaseAndPreference(
  feature: WorkspaceFeature,
  workspaceId: string,
  environment: FeatureEnvironment = featureEnvironment(),
  preference?: boolean | null,
) {
  return {
    released: includesEntry(environment.AGENTFLOW_RELEASED_FEATURES, feature),
    preferred: preference ?? includesEntry(environment.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES, `${workspaceId}:${feature}`),
  };
}

export function featureAvailable(
  feature: WorkspaceFeature,
  workspaceId: string,
  environment: FeatureEnvironment = featureEnvironment(),
  preference?: boolean | null,
): boolean {
  const { released, preferred } = featureReleaseAndPreference(feature, workspaceId, environment, preference);
  return released && preferred && workspaceEntitled(feature, workspaceId, environment);
}
