CREATE TABLE "assistant_learning_signals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business_id" uuid NOT NULL,
	"source_message_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text NOT NULL,
	"review" text DEFAULT 'pending' NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	CONSTRAINT "assistant_signal_source_kind" UNIQUE("business_id","source_message_id","kind"),
	CONSTRAINT "assistant_signal_kind" CHECK ("assistant_learning_signals"."kind" = 'possible_knowledge_gap'),
	CONSTRAINT "assistant_signal_review" CHECK ("assistant_learning_signals"."review" in ('pending','confirmed','dismissed'))
);
--> statement-breakpoint
ALTER TABLE "assistant_learning_signals" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" DROP CONSTRAINT "wa_preference_language";--> statement-breakpoint
ALTER TABLE "assistant_learning_signals" ADD CONSTRAINT "assistant_learning_signals_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_learning_signals" ADD CONSTRAINT "assistant_signal_source_tenant_fk" FOREIGN KEY ("business_id","source_message_id") REFERENCES "public"."messages"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_learning_signals" ADD CONSTRAINT "assistant_signal_reviewer_tenant_fk" FOREIGN KEY ("business_id","reviewed_by") REFERENCES "public"."business_memberships"("business_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assistant_learning_signals_business_id_review_created_at_index" ON "assistant_learning_signals" USING btree ("business_id","review","created_at");--> statement-breakpoint
ALTER TABLE "whatsapp_customer_preferences" ADD CONSTRAINT "wa_preference_language" CHECK ("whatsapp_customer_preferences"."language" ~ '^[a-z]{2,8}(-[a-z0-9]{1,8}){0,5}$');
--> statement-breakpoint
ALTER TABLE assistant_learning_signals FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY agentflow_scope ON assistant_learning_signals
  USING (business_id = nullif(current_setting('agentflow.business_id', true),'')::uuid);
