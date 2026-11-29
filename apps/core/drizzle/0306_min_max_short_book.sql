CREATE TABLE "pharmacy_level_runs" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"run_by" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"items_checked" integer NOT NULL,
	"suggested" integer NOT NULL,
	"too_few_sales" integer NOT NULL,
	CONSTRAINT "pharmacy_level_runs_source_ck" CHECK ("pharmacy_level_runs"."source" in ('weekly', 'now')),
	CONSTRAINT "pharmacy_level_runs_counts_ck" CHECK ("pharmacy_level_runs"."items_checked" >= 0 and "pharmacy_level_runs"."suggested" >= 0 and "pharmacy_level_runs"."too_few_sales" >= 0)
);
--> statement-breakpoint
CREATE TABLE "pharmacy_level_suggestions" (
	"id" text PRIMARY KEY NOT NULL,
	"run_id" text NOT NULL,
	"store_resource_id" text NOT NULL,
	"item_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"cur_min_base" integer,
	"cur_reorder_base" integer,
	"cur_max_base" integer,
	"min_base" integer,
	"reorder_base" integer,
	"max_base" integer,
	"use_per_day" numeric(12, 3) NOT NULL,
	"used_base" integer NOT NULL,
	"sales" integer NOT NULL,
	"days_in_stock" integer NOT NULL,
	"lead_days" integer NOT NULL,
	"lead_from" text NOT NULL,
	"ved_class" text NOT NULL,
	"abc_class" text NOT NULL,
	"classed" boolean NOT NULL,
	"safety_days" integer NOT NULL,
	"cover_days" integer NOT NULL,
	"pack_base" integer NOT NULL,
	"pack_uom" text,
	"cap_base" integer,
	"cost_per_base_paise" integer,
	"impact_paise" bigint,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"reject_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pharmacy_level_suggestions_kind_ck" CHECK ("pharmacy_level_suggestions"."kind" in ('suggest', 'same', 'too_few_sales', 'expiry_near')),
	CONSTRAINT "pharmacy_level_suggestions_status_ck" CHECK ("pharmacy_level_suggestions"."status" in ('open', 'accepted', 'rejected', 'hidden')),
	CONSTRAINT "pharmacy_level_suggestions_lead_from_ck" CHECK ("pharmacy_level_suggestions"."lead_from" in ('item', 'history', 'default')),
	CONSTRAINT "pharmacy_level_suggestions_levels_ck" CHECK (("pharmacy_level_suggestions"."min_base" is null and "pharmacy_level_suggestions"."reorder_base" is null and "pharmacy_level_suggestions"."max_base" is null) or ("pharmacy_level_suggestions"."min_base" >= 0 and "pharmacy_level_suggestions"."min_base" <= "pharmacy_level_suggestions"."reorder_base" and "pharmacy_level_suggestions"."reorder_base" < "pharmacy_level_suggestions"."max_base")),
	CONSTRAINT "pharmacy_level_suggestions_suggest_ck" CHECK (("pharmacy_level_suggestions"."kind" in ('suggest', 'same')) = ("pharmacy_level_suggestions"."min_base" is not null)),
	CONSTRAINT "pharmacy_level_suggestions_decided_ck" CHECK (("pharmacy_level_suggestions"."decided_at" is null) = ("pharmacy_level_suggestions"."decided_by" is null) and ("pharmacy_level_suggestions"."status" in ('accepted', 'rejected')) = ("pharmacy_level_suggestions"."decided_at" is not null)),
	CONSTRAINT "pharmacy_level_suggestions_reject_ck" CHECK (("pharmacy_level_suggestions"."status" = 'rejected') = ("pharmacy_level_suggestions"."reject_reason" is not null))
);
--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" DROP CONSTRAINT "pharmacy_short_book_source_ck";--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD COLUMN "purchase_order_id" text;--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD COLUMN "on_order_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD COLUMN "received_base" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD COLUMN "reopened_from" text;--> statement-breakpoint
ALTER TABLE "pharmacy_level_suggestions" ADD CONSTRAINT "pharmacy_level_suggestions_run_id_pharmacy_level_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."pharmacy_level_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_level_suggestions" ADD CONSTRAINT "pharmacy_level_suggestions_store_resource_id_resources_id_fk" FOREIGN KEY ("store_resource_id") REFERENCES "public"."resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_level_suggestions" ADD CONSTRAINT "pharmacy_level_suggestions_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pharmacy_level_runs_at_idx" ON "pharmacy_level_runs" USING btree ("at");--> statement-breakpoint
CREATE INDEX "pharmacy_level_suggestions_run_idx" ON "pharmacy_level_suggestions" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "pharmacy_level_suggestions_item_idx" ON "pharmacy_level_suggestions" USING btree ("store_resource_id","item_id","created_at");--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_reopened_from_pharmacy_short_book_id_fk" FOREIGN KEY ("reopened_from") REFERENCES "public"."pharmacy_short_book"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pharmacy_short_book_po_idx" ON "pharmacy_short_book" USING btree ("purchase_order_id");--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_on_order_ck" CHECK (("pharmacy_short_book"."purchase_order_id" is null) = ("pharmacy_short_book"."on_order_at" is null));--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_received_ck" CHECK ("pharmacy_short_book"."received_base" >= 0);--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_reopen_ck" CHECK (("pharmacy_short_book"."source" = 'reopen') = ("pharmacy_short_book"."reopened_from" is not null));--> statement-breakpoint
ALTER TABLE "pharmacy_short_book" ADD CONSTRAINT "pharmacy_short_book_source_ck" CHECK ("pharmacy_short_book"."source" in ('desk', 'agent', 'reorder', 'counter', 'reopen'));