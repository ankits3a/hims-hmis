ALTER TABLE "items" ADD COLUMN "approval_state" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_source" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_asked_by" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_decided_by" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_decided_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "approval_note" text;--> statement-breakpoint
CREATE INDEX "items_approval_state_idx" ON "items" USING btree ("approval_state");--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_approval_state_ck" CHECK ("items"."approval_state" in ('approved', 'pending', 'rejected'));--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_approval_source_ck" CHECK ("items"."approval_source" is null or "items"."approval_source" in ('new_drug_sheet', 'price_list', 'invoice_grid'));--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_approval_asked_ck" CHECK ("items"."approval_state" <> 'pending' or ("items"."approval_asked_by" is not null and "items"."approval_asked_at" is not null));--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_approval_decided_ck" CHECK (("items"."approval_decided_by" is null) = ("items"."approval_decided_at" is null));--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_approval_rejected_ck" CHECK ("items"."approval_state" <> 'rejected' or not "items"."active");