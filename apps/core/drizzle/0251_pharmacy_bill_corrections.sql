CREATE TABLE "pharmacy_bill_corrections" (
	"seq" bigserial NOT NULL,
	"id" text PRIMARY KEY NOT NULL,
	"act_id" text NOT NULL,
	"invoice_id" text NOT NULL,
	"dispense_id" text,
	"retail_sale_id" text,
	"field" text NOT NULL,
	"old_value" text,
	"new_value" text,
	"reason" text NOT NULL,
	"scheduled" boolean NOT NULL,
	"corrected_by" text NOT NULL,
	"corrected_at" timestamp with time zone NOT NULL,
	"notification_id" text,
	CONSTRAINT "pharmacy_bill_corrections_one_bill_ck" CHECK (("pharmacy_bill_corrections"."dispense_id" is null) <> ("pharmacy_bill_corrections"."retail_sale_id" is null)),
	CONSTRAINT "pharmacy_bill_corrections_field_ck" CHECK ("pharmacy_bill_corrections"."field" in ('prescriber_name', 'prescriber_reg_no', 'prescriber_address', 'rx_date', 'prescriber_doctor', 'collector_name', 'collector_relation', 'remark', 'phone')),
	CONSTRAINT "pharmacy_bill_corrections_reason_ck" CHECK (btrim("pharmacy_bill_corrections"."reason") <> ''),
	CONSTRAINT "pharmacy_bill_corrections_changed_ck" CHECK ("pharmacy_bill_corrections"."old_value" is distinct from "pharmacy_bill_corrections"."new_value")
);
--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "to_phone" text;--> statement-breakpoint
ALTER TABLE "pharmacy_dispenses" ADD COLUMN "bill_remark" text;--> statement-breakpoint
ALTER TABLE "pharmacy_retail_sales" ADD COLUMN "bill_remark" text;--> statement-breakpoint
ALTER TABLE "pharmacy_bill_corrections" ADD CONSTRAINT "pharmacy_bill_corrections_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_bill_corrections" ADD CONSTRAINT "pharmacy_bill_corrections_dispense_id_pharmacy_dispenses_id_fk" FOREIGN KEY ("dispense_id") REFERENCES "public"."pharmacy_dispenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_bill_corrections" ADD CONSTRAINT "pharmacy_bill_corrections_retail_sale_id_pharmacy_retail_sales_id_fk" FOREIGN KEY ("retail_sale_id") REFERENCES "public"."pharmacy_retail_sales"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_bill_corrections" ADD CONSTRAINT "pharmacy_bill_corrections_corrected_by_users_id_fk" FOREIGN KEY ("corrected_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pharmacy_bill_corrections_invoice_idx" ON "pharmacy_bill_corrections" USING btree ("invoice_id","seq");--> statement-breakpoint
CREATE INDEX "pharmacy_bill_corrections_at_idx" ON "pharmacy_bill_corrections" USING btree ("corrected_at");--> statement-breakpoint
ALTER TABLE "pharmacy_dispenses" ADD CONSTRAINT "pharmacy_dispenses_bill_remark_ck" CHECK ("pharmacy_dispenses"."bill_remark" is null or (btrim("pharmacy_dispenses"."bill_remark") <> '' and char_length("pharmacy_dispenses"."bill_remark") <= 120));--> statement-breakpoint
ALTER TABLE "pharmacy_retail_sales" ADD CONSTRAINT "pharmacy_retail_sales_bill_remark_ck" CHECK ("pharmacy_retail_sales"."bill_remark" is null or (btrim("pharmacy_retail_sales"."bill_remark") <> '' and char_length("pharmacy_retail_sales"."bill_remark") <= 120));--> statement-breakpoint
-- ═══ SPEC #1070 — A BILL CORRECTION IS AN APPENDED ROW, HAND-CARRIED (drizzle-kit emits no triggers) ═══
--
-- A correction of a posted bill's non-money details is the audit of itself: field, old, new, reason, who, when.
-- It is never edited or removed; a wrong correction is corrected by a further one. The `pharmacy_reg_h1` shape
-- (migration 0056), applied unconditionally.
CREATE OR REPLACE FUNCTION pharmacy_bill_corrections_forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'pharmacy_bill_corrections_immutable: a bill correction may not be deleted (id %)', OLD.id;
  END IF;
  RAISE EXCEPTION 'pharmacy_bill_corrections_immutable: a bill correction may not be edited (id %) — a wrong correction is corrected by a further one', OLD.id;
END $$;--> statement-breakpoint
CREATE TRIGGER pharmacy_bill_corrections_immutable
  BEFORE UPDATE OR DELETE ON pharmacy_bill_corrections
  FOR EACH ROW
  EXECUTE FUNCTION pharmacy_bill_corrections_forbid_mutation();
