ALTER TABLE "stock_counts" DROP CONSTRAINT "stock_counts_kind_ck";--> statement-breakpoint
DROP INDEX "stock_counts_one_counting_uq";--> statement-breakpoint
ALTER TABLE "stock_count_lines" ADD COLUMN "held_qty" integer;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "item_id" text;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD COLUMN "cycle_day" date;--> statement-breakpoint
ALTER TABLE "pharmacy_settings" ADD COLUMN "cycle_count_items" integer DEFAULT 10 NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stock_counts_cycle_counter_idx" ON "stock_counts" USING btree ("counter_user_id","cycle_day") WHERE "stock_counts"."kind" = 'cycle';--> statement-breakpoint
CREATE INDEX "stock_counts_cycle_item_idx" ON "stock_counts" USING btree ("resource_id","item_id","cycle_day") WHERE "stock_counts"."kind" = 'cycle';--> statement-breakpoint
CREATE UNIQUE INDEX "stock_counts_one_counting_uq" ON "stock_counts" USING btree ("resource_id") WHERE "stock_counts"."status" = 'counting' and "stock_counts"."kind" <> 'cycle';--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_cycle_ck" CHECK (("stock_counts"."kind" = 'cycle') = ("stock_counts"."item_id" is not null and "stock_counts"."cycle_day" is not null));--> statement-breakpoint
ALTER TABLE "stock_counts" ADD CONSTRAINT "stock_counts_kind_ck" CHECK ("stock_counts"."kind" in ('blind', 'controlled_check', 'cycle'));--> statement-breakpoint
ALTER TABLE "pharmacy_settings" ADD CONSTRAINT "pharmacy_settings_cycle_count_items_ck" CHECK ("pharmacy_settings"."cycle_count_items" between 0 and 30);