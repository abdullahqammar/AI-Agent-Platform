ALTER TABLE "whatsapp_outbox" ADD COLUMN "preference_id" uuid;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD COLUMN "preference_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "whatsapp_outbox" ADD CONSTRAINT "whatsapp_outbox_preference_snapshot" CHECK (("whatsapp_outbox"."preference_id" is null and "whatsapp_outbox"."preference_expires_at" is null)
    or ("whatsapp_outbox"."source_message_id" is not null and "whatsapp_outbox"."preference_id" is not null and "whatsapp_outbox"."preference_expires_at" is not null));