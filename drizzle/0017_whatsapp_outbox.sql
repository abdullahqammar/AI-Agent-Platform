CREATE TABLE "whatsapp_outbox" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'queued' NOT NULL,
	CONSTRAINT "whatsapp_outbox_state" CHECK ("whatsapp_outbox"."state" in ('queued','uncertain','accepted','blocked'))
);
--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD CONSTRAINT "whatsapp_outbox_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD CONSTRAINT "whatsapp_outbox_message_tenant_fk" FOREIGN KEY ("business_id","message_id") REFERENCES "public"."messages"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_outbox_business_id_state_created_at_index" ON "whatsapp_outbox" USING btree ("business_id","state","created_at");
--> statement-breakpoint
ALTER TABLE whatsapp_outbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON whatsapp_outbox
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
