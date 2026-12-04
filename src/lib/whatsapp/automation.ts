import { assistantConfig, modelCatalog } from "../assistant/config.ts";
import { configuredManagedModel, enforceManagedModel } from "../assistant/managed-model.ts";
import { featureAvailable } from "../feature-availability.ts";
import { configuredRoutes, type WhatsAppRoute } from "./delivery.ts";

export function whatsappAutomationLimit(): number {
  const value = process.env.AGENTFLOW_WHATSAPP_AI_TURNS_PER_HOUR;
  if (!value || !/^[1-9][0-9]{0,3}$/.test(value)) return 0;
  const limit = Number(value);
  return limit <= 1000 ? limit : 0;
}

export function whatsappAutomationEnabled(route: WhatsAppRoute): boolean {
  return route.automaticReplies === true && whatsappAutomationLimit() > 0 && featureAvailable("whatsapp-automation", route.businessId);
}

export function whatsappConversationAutomationEnabled(businessId: string, agentId: string, phoneNumberId: string) {
  const route = configuredRoutes(process.env.AGENTFLOW_WHATSAPP_ROUTES).find(item =>
    item.businessId === businessId && item.agentId === agentId && item.phoneNumberId === phoneNumberId);
  return route !== undefined && whatsappAutomationEnabled(route);
}

export function whatsappAssistantConfig(settings: unknown, managed: boolean) {
  if (managed && !configuredManagedModel()) return;
  const config = assistantConfig.safeParse(enforceManagedModel(settings, managed));
  if (config.success && modelCatalog[config.data.model].provider === "openai") return config.data;
}
