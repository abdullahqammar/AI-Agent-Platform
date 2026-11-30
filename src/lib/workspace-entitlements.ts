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

export function workspaceEntitled(
  feature: WorkspaceFeature,
  workspaceId: string,
  environment: EntitlementEnvironment,
): boolean {
  const { AGENTFLOW_FEATURE_PLANS: catalog, AGENTFLOW_WORKSPACE_PLANS: workspacePlans } = environment;
  if (catalog !== undefined || workspacePlans !== undefined) {
    if (catalog === undefined || workspacePlans === undefined) return false;
    try {
      const planCatalog = plans.parse(JSON.parse(catalog));
      const workspaceAssignments = assignments.parse(JSON.parse(workspacePlans));
      if (!Object.hasOwn(workspaceAssignments, workspaceId)) return false;
      const plan = workspaceAssignments[workspaceId];
      return Object.hasOwn(planCatalog, plan) && planCatalog[plan].includes(feature);
    } catch {
      return false;
    }
  }
  const entry = `${workspaceId}:${feature}`;
  return environment.AGENTFLOW_WORKSPACE_ENTITLEMENTS?.split(",").some(value => value.trim() === entry) ?? false;
}
