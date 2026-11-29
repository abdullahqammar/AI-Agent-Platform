CREATE TABLE "site_identity_images" (
	"digest" text PRIMARY KEY NOT NULL,
	"png" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "site_identity_versions" ADD COLUMN "social_title" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "site_identity_versions" ADD COLUMN "social_description" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "site_identity_versions" ADD COLUMN "images" jsonb DEFAULT '{}'::jsonb NOT NULL;