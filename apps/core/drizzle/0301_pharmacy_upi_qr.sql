CREATE TABLE "pharmacy_upi_qrs" (
	"id" text PRIMARY KEY NOT NULL,
	"seq" integer GENERATED ALWAYS AS IDENTITY (sequence name "pharmacy_upi_qrs_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"kind" text NOT NULL,
	"dispense_id" text,
	"draft_id" text,
	"store_resource_id" text NOT NULL,
	"patient_id" text,
	"amount_paise" bigint NOT NULL,
	"cash_paise" bigint DEFAULT 0 NOT NULL,
	"payable_paise" bigint NOT NULL,
	"credit_paise" bigint DEFAULT 0 NOT NULL,
	"discount" jsonb,
	"lines" jsonb NOT NULL,
	"vpa" text NOT NULL,
	"payee_name" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"raised_by" text NOT NULL,
	"raised_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"closed_by" text,
	"closed_at" timestamp with time zone,
	"close_reason" text,
	"upi_ref" text,
	"invoice_id" text,
	CONSTRAINT "pharmacy_upi_qrs_kind_ck" CHECK ("pharmacy_upi_qrs"."kind" in ('dispense', 'walk_in')),
	CONSTRAINT "pharmacy_upi_qrs_doc_ck" CHECK (("pharmacy_upi_qrs"."kind" = 'dispense' and "pharmacy_upi_qrs"."dispense_id" is not null) or ("pharmacy_upi_qrs"."kind" = 'walk_in' and "pharmacy_upi_qrs"."draft_id" is not null)),
	CONSTRAINT "pharmacy_upi_qrs_status_ck" CHECK ("pharmacy_upi_qrs"."status" in ('pending', 'confirmed', 'voided', 'lapsed')),
	CONSTRAINT "pharmacy_upi_qrs_money_ck" CHECK ("pharmacy_upi_qrs"."amount_paise" > 0 and "pharmacy_upi_qrs"."cash_paise" >= 0 and "pharmacy_upi_qrs"."credit_paise" >= 0 and "pharmacy_upi_qrs"."payable_paise" > 0),
	CONSTRAINT "pharmacy_upi_qrs_confirmed_ck" CHECK ("pharmacy_upi_qrs"."status" <> 'confirmed' or ("pharmacy_upi_qrs"."upi_ref" is not null and "pharmacy_upi_qrs"."invoice_id" is not null)),
	CONSTRAINT "pharmacy_upi_qrs_closed_ck" CHECK ("pharmacy_upi_qrs"."status" = 'pending' or "pharmacy_upi_qrs"."closed_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "pharmacy_upi_qrs" ADD CONSTRAINT "pharmacy_upi_qrs_dispense_id_pharmacy_dispenses_id_fk" FOREIGN KEY ("dispense_id") REFERENCES "public"."pharmacy_dispenses"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_upi_qrs" ADD CONSTRAINT "pharmacy_upi_qrs_store_resource_id_resources_id_fk" FOREIGN KEY ("store_resource_id") REFERENCES "public"."resources"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_upi_qrs" ADD CONSTRAINT "pharmacy_upi_qrs_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_upi_qrs" ADD CONSTRAINT "pharmacy_upi_qrs_raised_by_users_id_fk" FOREIGN KEY ("raised_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pharmacy_upi_qrs" ADD CONSTRAINT "pharmacy_upi_qrs_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pharmacy_upi_qrs_pending_dispense_ux" ON "pharmacy_upi_qrs" USING btree ("dispense_id") WHERE "pharmacy_upi_qrs"."status" = 'pending' and "pharmacy_upi_qrs"."dispense_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "pharmacy_upi_qrs_pending_draft_ux" ON "pharmacy_upi_qrs" USING btree ("draft_id") WHERE "pharmacy_upi_qrs"."status" = 'pending' and "pharmacy_upi_qrs"."draft_id" is not null;--> statement-breakpoint
CREATE INDEX "pharmacy_upi_qrs_raised_idx" ON "pharmacy_upi_qrs" USING btree ("raised_by","raised_at");--> statement-breakpoint
CREATE INDEX "pharmacy_upi_qrs_pending_idx" ON "pharmacy_upi_qrs" USING btree ("status","expires_at");