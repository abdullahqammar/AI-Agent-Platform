CREATE TABLE "managed_workspace_provisions" (
	"request_id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"owner_subject" text NOT NULL,
	"admin_subject" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "managed_workspace_provisions_business_id_unique" UNIQUE("business_id")
);
--> statement-breakpoint
CREATE INDEX "managed_workspace_provisions_created_at_index" ON "managed_workspace_provisions" USING btree ("created_at");