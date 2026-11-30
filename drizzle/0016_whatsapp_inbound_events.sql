CREATE TABLE "whatsapp_inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"channel_id" uuid NOT NULL,
	"provider_message_id" text NOT NULL,
	"sender" text NOT NULL,
	"body" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	CONSTRAINT "whatsapp_inbound_events_business_id_channel_id_provider_message_id_unique" UNIQUE("business_id","channel_id","provider_message_id")
);
--> statement-breakpoint
ALTER TABLE "whatsapp_inbound_events" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "whatsapp_inbound_events" ADD CONSTRAINT "whatsapp_inbound_events_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_inbound_events" ADD CONSTRAINT "whatsapp_inbound_channel_tenant_fk" FOREIGN KEY ("business_id","channel_id") REFERENCES "public"."channel_connections"("business_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE whatsapp_inbound_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON whatsapp_inbound_events
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
