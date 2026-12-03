import { z } from "zod";

export const workspaceFeature = z.enum(["local-inference", "whatsapp-automation"]);
export type WorkspaceFeature = z.infer<typeof workspaceFeature>;

const planKey = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
const plans = z.record(planKey, z.array(workspaceFeature));
const assignments = z.record(z.uuid(), planKey);

type EntitlementEnvironment = {
  AGENTFLOW_FEATURE_PLANS?: string;
  AGENTFLOW_WORKSPACE_PLANS?: string;
  AGENTFLOW_WORKSPACE_ENTITLEMENTS?: string;
};

export type WorkspaceEntitlement = { features: readonly WorkspaceFeature[] } & (
  | { source: "plan"; plan: string }
  | { source: "direct" | "unassigned" | "missing-plan" | "invalid" }
);

function entitlementEnvironment(): EntitlementEnvironment {
  return {
    AGENTFLOW_FEATURE_PLANS: process.env.AGENTFLOW_FEATURE_PLANS,
    AGENTFLOW_WORKSPACE_PLANS: process.env.AGENTFLOW_WORKSPACE_PLANS,
    AGENTFLOW_WORKSPACE_ENTITLEMENTS: process.env.AGENTFLOW_WORKSPACE_ENTITLEMENTS,
  };
}

export function createWorkspaceEntitlementReader(
  environment: EntitlementEnvironment = entitlementEnvironment(),
): (workspaceId: string) => WorkspaceEntitlement {
  const { AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: workspacePlans } = environment;
  if (catalog === undefined && workspacePlans === undefined) {
    const grants = new Set(environment.AGENTFLOW_WORKSPACE_ENTITLEMENTS?.split(",").map(value => value.trim()));
    return workspaceId => {
      const features = workspaceFeature.options.filter(feature => grants.has(`${workspaceId}:${feature}`));
      return features.length ? { source: "direct", features } : { source: "unassigned", features: [] };
    };
  }
  if (catalog === undefined || workspacePlans === undefined) return () => ({ source: "invalid", features: [] });

  try {
    const planCatalog = plans.parse(JSON.parse(catalog));
    const workspaceAssignments = assignments.parse(JSON.parse(workspacePlans));
    return workspaceId => {
      if (!Object.hasOwn(workspaceAssignments, workspaceId)) return { source: "unassigned", features: [] };
      const plan = workspaceAssignments[workspaceId];
      if (!Object.hasOwn(planCatalog, plan)) return { source: "missing-plan", features: [] };
      return { source: "plan", plan, features: [...new Set(planCatalog[plan])] };
    };
  } catch {
    return () => ({ source: "invalid", features: [] });
  }
}

let cached: { configuration: EntitlementEnvironment; read: ReturnType<typeof createWorkspaceEntitlementReader> } | undefined;

export function readWorkspaceEntitlement(
  workspaceId: string,
  environment: EntitlementEnvironment = entitlementEnvironment(),
): WorkspaceEntitlement {
  const configuration = {
    AGENTFLOW_FEATURE_PLANS: environment.AGENTFLOW_FEATURE_PLANS,
    AGENTFLOW_WORKSPACE_PLANS: environment.AGENTFLOW_WORKSPACE_PLANS,
    AGENTFLOW_WORKSPACE_ENTITLEMENTS: environment.AGENTFLOW_WORKSPACE_ENTITLEMENTS,
  };
  if (!cached ||
      cached.configuration.AGENTFLOW_FEATURE_PLANS !== configuration.AGENTFLOW_FEATURE_PLANS ||
      cached.configuration.AGENTFLOW_WORKSPACE_PLANS !== configuration.AGENTFLOW_WORKSPACE_PLANS ||
      cached.configuration.AGENTFLOW_WORKSPACE_ENTITLEMENTS !== configuration.AGENTFLOW_WORKSPACE_ENTITLEMENTS) {
    cached = { configuration, read: createWorkspaceEntitlementReader(configuration) };
  }
  return cached.read(workspaceId);
}

export function workspaceEntitled(
  feature: WorkspaceFeature,
  workspaceId: string,
  environment: EntitlementEnvironment,
): boolean {
  return readWorkspaceEntitlement(workspaceId, environment).features.includes(feature);
}
