CREATE TABLE "managed_workspace_service_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"actor_subject" text NOT NULL,
	"suspended" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "whatsapp_suspended" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "whatsapp_service_epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "businesses" ADD COLUMN "whatsapp_service_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "managed_workspace_service_events" ADD CONSTRAINT "managed_workspace_service_events_business_id_managed_workspace_provisions_business_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."managed_workspace_provisions"("business_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "managed_workspace_service_events_business_id_created_at_index" ON "managed_workspace_service_events" USING btree ("business_id","created_at");