CREATE TABLE "whatsapp_ai_attempts" (
	"source_message_id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"agent_id" uuid NOT NULL,
	"model" text NOT NULL,
	"state" text NOT NULL,
	"lease_until" timestamp with time zone NOT NULL,
	"input_tokens" integer,
	"output_tokens" integer,
	CONSTRAINT "whatsapp_ai_attempt_state" CHECK ("whatsapp_ai_attempts"."state" in ('running','finished','uncertain'))
);
--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "automation_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD CONSTRAINT "whatsapp_ai_attempts_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD CONSTRAINT "whatsapp_ai_source_tenant_fk" FOREIGN KEY ("business_id","source_message_id") REFERENCES "public"."messages"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD CONSTRAINT "whatsapp_ai_agent_tenant_fk" FOREIGN KEY ("business_id","agent_id") REFERENCES "public"."agents"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "whatsapp_ai_attempts_business_id_state_lease_until_index" ON "whatsapp_ai_attempts" USING btree ("business_id","state","lease_until");
--> statement-breakpoint
ALTER TABLE whatsapp_ai_attempts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON whatsapp_ai_attempts
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
