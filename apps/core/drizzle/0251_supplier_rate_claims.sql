CREATE TABLE "supplier_rate_claim_lines" (
	"id" text PRIMARY KEY NOT NULL,
	"claim_id" text NOT NULL,
	"grn_id" text NOT NULL,
	"item_id" text NOT NULL,
	"rate_id" text NOT NULL,
	"uom" text NOT NULL,
	"multiplier" integer NOT NULL,
	"qty_packs" integer NOT NULL,
	"free_base" integer DEFAULT 0 NOT NULL,
	"base_qty" integer NOT NULL,
	"billed_paise" bigint NOT NULL,
	"contract_rate_paise" bigint NOT NULL,
	"contract_multiplier" integer NOT NULL,
	"contract_discount_bps" integer DEFAULT 0 NOT NULL,
	"scheme_buy" integer,
	"scheme_free" integer,
	"contract_paise" bigint NOT NULL,
	"excess_paise" bigint NOT NULL,
	"gst_rate_bps" integer NOT NULL,
	"gst_paise" bigint NOT NULL,
	CONSTRAINT "supplier_rate_claim_lines_money_ck" CHECK ("supplier_rate_claim_lines"."excess_paise" > 0 and "supplier_rate_claim_lines"."excess_paise" = "supplier_rate_claim_lines"."billed_paise" - "supplier_rate_claim_lines"."contract_paise" and "supplier_rate_claim_lines"."gst_paise" >= 0 and "supplier_rate_claim_lines"."base_qty" > 0 and "supplier_rate_claim_lines"."free_base" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supplier_rate_claims" (
	"id" text PRIMARY KEY NOT NULL,
	"bill_id" text NOT NULL,
	"vendor_id" text NOT NULL,
	"status" text NOT NULL,
	"inter_state" boolean DEFAULT false NOT NULL,
	"excess_paise" bigint NOT NULL,
	"gst_paise" bigint NOT NULL,
	"total_paise" bigint NOT NULL,
	"credited_paise" bigint DEFAULT 0 NOT NULL,
	"sent_by" text,
	"sent_at" timestamp with time zone,
	"dropped_by" text,
	"dropped_at" timestamp with time zone,
	"drop_reason_code" text,
	"drop_reason" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supplier_rate_claims_status_ck" CHECK ("supplier_rate_claims"."status" in ('draft', 'sent', 'part_credited', 'credited', 'dropped')),
	CONSTRAINT "supplier_rate_claims_money_ck" CHECK ("supplier_rate_claims"."excess_paise" > 0 and "supplier_rate_claims"."gst_paise" >= 0 and "supplier_rate_claims"."total_paise" = "supplier_rate_claims"."excess_paise" + "supplier_rate_claims"."gst_paise" and "supplier_rate_claims"."credited_paise" >= 0 and "supplier_rate_claims"."credited_paise" <= "supplier_rate_claims"."total_paise"),
	CONSTRAINT "supplier_rate_claims_sent_ck" CHECK (("supplier_rate_claims"."sent_at" is null) = ("supplier_rate_claims"."sent_by" is null) and ("supplier_rate_claims"."status" not in ('sent', 'part_credited', 'credited') or "supplier_rate_claims"."sent_at" is not null)),
	CONSTRAINT "supplier_rate_claims_dropped_ck" CHECK (("supplier_rate_claims"."status" = 'dropped') = ("supplier_rate_claims"."dropped_at" is not null) and ("supplier_rate_claims"."dropped_at" is null) = ("supplier_rate_claims"."dropped_by" is null) and ("supplier_rate_claims"."dropped_at" is null) = ("supplier_rate_claims"."drop_reason_code" is null))
);
--> statement-breakpoint
ALTER TABLE "supplier_credit_notes" ADD COLUMN "claim_id" text;--> statement-breakpoint
ALTER TABLE "supplier_credit_notes" ADD COLUMN "settled_bill_paise" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "vendor_item_rates" ADD COLUMN "discount_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "vendor_item_rates" ADD COLUMN "scheme_buy" integer;--> statement-breakpoint
ALTER TABLE "vendor_item_rates" ADD COLUMN "scheme_free" integer;--> statement-breakpoint
ALTER TABLE "supplier_rate_claim_lines" ADD CONSTRAINT "supplier_rate_claim_lines_claim_id_supplier_rate_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."supplier_rate_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_rate_claim_lines" ADD CONSTRAINT "supplier_rate_claim_lines_grn_id_grns_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."grns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_rate_claim_lines" ADD CONSTRAINT "supplier_rate_claim_lines_item_id_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_rate_claim_lines" ADD CONSTRAINT "supplier_rate_claim_lines_rate_id_vendor_item_rates_id_fk" FOREIGN KEY ("rate_id") REFERENCES "public"."vendor_item_rates"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_rate_claims" ADD CONSTRAINT "supplier_rate_claims_bill_id_supplier_bills_id_fk" FOREIGN KEY ("bill_id") REFERENCES "public"."supplier_bills"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_rate_claims" ADD CONSTRAINT "supplier_rate_claims_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_rate_claim_lines_claim_idx" ON "supplier_rate_claim_lines" USING btree ("claim_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_rate_claims_bill_ux" ON "supplier_rate_claims" USING btree ("bill_id");--> statement-breakpoint
CREATE INDEX "supplier_rate_claims_vendor_idx" ON "supplier_rate_claims" USING btree ("vendor_id","status");--> statement-breakpoint
CREATE INDEX "supplier_rate_claims_status_sent_idx" ON "supplier_rate_claims" USING btree ("status","sent_at");--> statement-breakpoint
ALTER TABLE "supplier_credit_notes" ADD CONSTRAINT "supplier_credit_notes_claim_id_supplier_rate_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."supplier_rate_claims"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_credit_notes_claim_idx" ON "supplier_credit_notes" USING btree ("claim_id");--> statement-breakpoint
ALTER TABLE "supplier_credit_notes" ADD CONSTRAINT "supplier_credit_notes_claim_ck" CHECK (("supplier_credit_notes"."claim_id" is null or "supplier_credit_notes"."kind" = 'rate_difference') and "supplier_credit_notes"."settled_bill_paise" >= 0 and "supplier_credit_notes"."settled_bill_paise" <= "supplier_credit_notes"."amount_paise" and ("supplier_credit_notes"."settled_bill_paise" = 0 or "supplier_credit_notes"."claim_id" is not null));--> statement-breakpoint
ALTER TABLE "vendor_item_rates" ADD CONSTRAINT "vendor_item_rates_terms_ck" CHECK ("vendor_item_rates"."discount_bps" between 0 and 9999 and ("vendor_item_rates"."scheme_buy" is null) = ("vendor_item_rates"."scheme_free" is null) and ("vendor_item_rates"."scheme_buy" is null or ("vendor_item_rates"."scheme_buy" > 0 and "vendor_item_rates"."scheme_free" > 0)));