CREATE TABLE "whatsapp_customer_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"customer_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"language" text NOT NULL,
	"reviewed_by" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "whatsapp_customer_preference_scope" UNIQUE("business_id","customer_id","channel_id","agent_id"),
	CONSTRAINT "wa_preference_language" CHECK ("whatsapp_customer_preferences"."language" in ('en','ur','ar','es'))
);
--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ADD CONSTRAINT "whatsapp_customer_preferences_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ADD CONSTRAINT "wa_preference_customer_tenant_fk" FOREIGN KEY ("business_id","customer_id") REFERENCES "public"."customers"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ADD CONSTRAINT "wa_preference_agent_channel_fk" FOREIGN KEY ("business_id","agent_id","channel_id") REFERENCES "public"."agent_channels"("business_id","agent_id","channel_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ADD CONSTRAINT "wa_preference_reviewer_tenant_fk" FOREIGN KEY ("business_id","reviewed_by") REFERENCES "public"."business_memberships"("business_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE whatsapp_customer_preferences FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON whatsapp_customer_preferences
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
