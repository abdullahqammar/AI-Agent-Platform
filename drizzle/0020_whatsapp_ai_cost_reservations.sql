ALTER TABLE "whatsapp_ai_attempts" ADD COLUMN "price_version" text;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD COLUMN "input_rate_micros_per_million" bigint;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD COLUMN "output_rate_micros_per_million" bigint;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD COLUMN "reserved_cost_micros" bigint;--> statement-breakpoint
ALTER TABLE "whatsapp_ai_attempts" ADD COLUMN "estimated_cost_micros" bigint;