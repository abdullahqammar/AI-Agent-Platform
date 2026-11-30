import { approvedModel, businessTemplate, modelCatalog } from "./config.ts";

export function configuredManagedModel() {
  const candidate = approvedModel.safeParse(process.env.AGENTFLOW_MANAGED_AI_MODEL ?? businessTemplate.model);
  return candidate.success && modelCatalog[candidate.data].provider === "openai" ? candidate.data : null;
}

export function managedModel() {
  const model = configuredManagedModel();
  if (!model) {
    throw new Error("The managed assistant model policy is unavailable.");
  }
  return model;
}

export function enforceManagedModel(settings: unknown, managed: boolean): unknown {
  if (!managed || !settings || typeof settings !== "object" || Array.isArray(settings)) return settings;
  return { ...settings, model: managedModel() };
}
