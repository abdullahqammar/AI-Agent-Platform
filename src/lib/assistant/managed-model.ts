import { approvedModel, businessTemplate, modelCatalog } from "./config.ts";

export function managedModel() {
  const candidate = approvedModel.safeParse(process.env.AGENTFLOW_MANAGED_AI_MODEL ?? businessTemplate.model);
  if (!candidate.success || modelCatalog[candidate.data].provider !== "openai") {
    throw new Error("The managed assistant model policy is unavailable.");
  }
  return candidate.data;
}

export function enforceManagedModel(settings: unknown, managed: boolean): unknown {
  if (!managed || !settings || typeof settings !== "object" || Array.isArray(settings)) return settings;
  return { ...settings, model: managedModel() };
}
