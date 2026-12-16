CREATE TABLE "stores_bill_reads" (
	"id" text PRIMARY KEY NOT NULL,
	"made_by" text NOT NULL,
	"made_at" timestamp with time zone NOT NULL,
	"store_id" text NOT NULL,
	"purchase_order_id" text,
	"sources" jsonb NOT NULL,
	"header" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"grn_id" text,
	"draft_bill_id" text,
	"draft_outcome" text,
	"draft_code" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stores_bill_reads_outcome_ck" CHECK ("stores_bill_reads"."draft_outcome" is null or "stores_bill_reads"."draft_outcome" in ('made', 'no_bill_number', 'duplicate_bill', 'bill_invalid', 'not_a_bill'))
);
--> statement-breakpoint
ALTER TABLE "stores_bill_reads" ADD CONSTRAINT "stores_bill_reads_store_id_resources_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores_bill_reads" ADD CONSTRAINT "stores_bill_reads_purchase_order_id_purchase_orders_id_fk" FOREIGN KEY ("purchase_order_id") REFERENCES "public"."purchase_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores_bill_reads" ADD CONSTRAINT "stores_bill_reads_grn_id_grns_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."grns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stores_bill_reads" ADD CONSTRAINT "stores_bill_reads_draft_bill_id_supplier_bills_id_fk" FOREIGN KEY ("draft_bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "stores_bill_reads_grn_ux" ON "stores_bill_reads" USING btree ("grn_id");--> statement-breakpoint
CREATE INDEX "stores_bill_reads_made_idx" ON "stores_bill_reads" USING btree ("made_by","made_at");