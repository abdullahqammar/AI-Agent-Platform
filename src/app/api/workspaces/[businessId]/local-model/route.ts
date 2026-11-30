import { NextRequest } from "next/server";
import { TenantAccessDenied } from "@/db";
import { asAssistantManager, localInferencePreference } from "@/app/workspaces/[businessId]/assistant/store";
import { approvedModel, modelCatalog } from "@/lib/assistant/config";
import { featureAvailable } from "@/lib/feature-availability";
import { checkLocalModel } from "@/lib/assistant/provider";

export async function GET(request: NextRequest, context: RouteContext<"/api/workspaces/[businessId]/local-model">) {
  const { businessId } = await context.params;
  const headers = { "Cache-Control": "private, no-store" };
  let preference: boolean | null;
  try {
    preference = await asAssistantManager(businessId, ({ tx }) => localInferencePreference(tx, businessId));
  } catch (error) {
    if (error instanceof TenantAccessDenied) return new Response(null, { status: 404, headers });
    throw error;
  }
  const model = approvedModel.safeParse(request.nextUrl.searchParams.get("model"));
  if (!model.success || modelCatalog[model.data].provider !== "ollama") {
    return new Response(null, { status: 400, headers });
  }
  if (!featureAvailable("local-inference", businessId, undefined, preference)) {
    return new Response(null, { status: 403, headers });
  }
  return Response.json({ status: await checkLocalModel(model.data) }, { headers });
}
