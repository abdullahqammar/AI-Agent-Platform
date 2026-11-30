CREATE TABLE "managed_whatsapp_registration_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"actor_subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "managed_whatsapp_registration_events" ADD CONSTRAINT "managed_whatsapp_registration_events_business_id_managed_workspace_provisions_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."managed_workspace_provisions"("business_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "managed_whatsapp_registration_events_business_id_created_at_index" ON "managed_whatsapp_registration_events" USING btree ("business_id","created_at");