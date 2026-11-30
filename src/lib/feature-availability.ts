import { workspaceEntitled, type WorkspaceFeature } from "./workspace-entitlements.ts";

type FeatureEnvironment = {
  AGENTFLOW_RELEASED_FEATURES?: string;
  AGENTFLOW_WORKSPACE_ENTITLEMENTS?: string;
  AGENTFLOW_FEATURE_PLANS?: string;
  AGENTFLOW_WORKSPACE_PLANS?: string;
  AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES?: string;
};

function includesEntry(entries: string | undefined, value: string): boolean {
  return entries?.split(",").some(entry => entry.trim() === value) ?? false;
}

export function featureAvailable(
  feature: WorkspaceFeature,
  workspaceId: string,
  environment: FeatureEnvironment = {
    AGENTFLOW_RELEASED_FEATURES: process.env.AGENTFLOW_RELEASED_FEATURES,
    AGENTFLOW_WORKSPACE_ENTITLEMENTS: process.env.AGENTFLOW_WORKSPACE_ENTITLEMENTS,
    AGENTFLOW_FEATURE_PLANS: process.env.AGENTFLOW_FEATURE_PLANS,
    AGENTFLOW_WORKSPACE_PLANS: process.env.AGENTFLOW_WORKSPACE_PLANS,
    AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES: process.env.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES,
  },
  preference?: boolean | null,
): boolean {
  const workspaceFeature = `${workspaceId}:${feature}`;
  return (
    includesEntry(environment.AGENTFLOW_RELEASED_FEATURES, feature) &&
    workspaceEntitled(feature, workspaceId, environment) &&
    (preference ?? includesEntry(environment.AGENTFLOW_WORKSPACE_FEATURE_PREFERENCES, workspaceFeature))
  );
}
