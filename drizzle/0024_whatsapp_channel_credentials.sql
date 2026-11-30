CREATE TABLE "whatsapp_channel_credentials" (
	"channel_id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"encrypted_key" text,
	"key_version" text,
	CONSTRAINT "whatsapp_credential_envelope" CHECK (("whatsapp_channel_credentials"."encrypted_key" is null) = ("whatsapp_channel_credentials"."key_version" is null))
);
--> statement-breakpoint
ALTER TABLE "whatsapp_channel_credentials" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "whatsapp_channel_credentials" ADD CONSTRAINT "whatsapp_channel_credentials_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_channel_credentials" ADD CONSTRAINT "whatsapp_credential_channel_tenant_fk" FOREIGN KEY ("business_id","channel_id") REFERENCES "public"."channel_connections"("business_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE whatsapp_channel_credentials FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON whatsapp_channel_credentials
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
