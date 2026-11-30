CREATE TABLE "platform_ai_credential_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"actor_subject" text NOT NULL,
	"provider" text NOT NULL,
	"operation" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "platform_ai_credentials" (
	"provider" text PRIMARY KEY NOT NULL,
	"encrypted_key" text,
	"key_version" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_ai_credential_envelope" CHECK (("platform_ai_credentials"."encrypted_key" is null) = ("platform_ai_credentials"."key_version" is null))
);
--> statement-breakpoint
CREATE INDEX "platform_ai_credential_events_created_at_index" ON "platform_ai_credential_events" USING btree ("created_at");