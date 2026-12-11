CREATE TABLE "hr_correction_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"field" text NOT NULL,
	"new_value" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	CONSTRAINT "hr_correction_requests_field_ck" CHECK ("hr_correction_requests"."field" in ('mobile', 'email', 'emergency_name', 'emergency_phone', 'date_of_birth', 'full_name')),
	CONSTRAINT "hr_correction_requests_status_ck" CHECK ("hr_correction_requests"."status" in ('open', 'applied', 'declined')),
	CONSTRAINT "hr_correction_requests_value_ck" CHECK (length("hr_correction_requests"."new_value") between 1 and 120),
	CONSTRAINT "hr_correction_requests_note_ck" CHECK ("hr_correction_requests"."note" is null or length("hr_correction_requests"."note") <= 200),
	CONSTRAINT "hr_correction_requests_decided_ck" CHECK (("hr_correction_requests"."status" = 'open' and "hr_correction_requests"."decided_by" is null and "hr_correction_requests"."decided_at" is null and "hr_correction_requests"."decision_note" is null) or ("hr_correction_requests"."status" <> 'open' and "hr_correction_requests"."decided_by" is not null and "hr_correction_requests"."decided_at" is not null)),
	CONSTRAINT "hr_correction_requests_decline_note_ck" CHECK ("hr_correction_requests"."status" <> 'declined' or length(btrim(coalesce("hr_correction_requests"."decision_note", ''))) between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "hr_correction_requests" ADD CONSTRAINT "hr_correction_requests_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_correction_requests_one_open_uq" ON "hr_correction_requests" USING btree ("hr_staff_id","field") WHERE "hr_correction_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "hr_correction_requests_status_idx" ON "hr_correction_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "hr_correction_requests_staff_idx" ON "hr_correction_requests" USING btree ("hr_staff_id","created_at");