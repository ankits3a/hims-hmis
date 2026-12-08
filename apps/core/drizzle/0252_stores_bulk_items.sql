CREATE TABLE "stores_bulk_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text NOT NULL,
	"store_id" text,
	"sources" jsonb NOT NULL,
	"lines" jsonb NOT NULL,
	"saved" jsonb,
	"made_by" text NOT NULL,
	"made_at" timestamp with time zone NOT NULL,
	"confirmed_by" text,
	"confirmed_at" timestamp with time zone,
	"signed_by" text,
	"signed_at" timestamp with time zone,
	"decline_reason" text,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stores_bulk_batches_status_ck" CHECK ("stores_bulk_batches"."status" in ('draft', 'to_sign', 'done', 'declined', 'discarded'))
);
--> statement-breakpoint
ALTER TABLE "stores_bulk_batches" ADD CONSTRAINT "stores_bulk_batches_store_id_resources_id_fk" FOREIGN KEY ("store_id") REFERENCES "public"."resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stores_bulk_batches_status_idx" ON "stores_bulk_batches" USING btree ("status","made_at");