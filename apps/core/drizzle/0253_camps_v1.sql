CREATE TABLE "opd_visit_passes" (
	"id" text PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"patient_id" text NOT NULL,
	"source" text NOT NULL,
	"source_ref" text NOT NULL,
	"doctor_id" text,
	"appointment_id" text,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_to" timestamp with time zone NOT NULL,
	"issued_by" text NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	CONSTRAINT "opd_visit_passes_window_ck" CHECK ("opd_visit_passes"."valid_to" > "opd_visit_passes"."valid_from"),
	CONSTRAINT "opd_visit_passes_source_ck" CHECK ("opd_visit_passes"."source" in ('camp'))
);
--> statement-breakpoint
CREATE TABLE "camp_calls" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"registration_id" text NOT NULL,
	"reason" text NOT NULL,
	"outcome" text NOT NULL,
	"note" text,
	"next_call_at" timestamp with time zone,
	"called_by" text NOT NULL,
	"called_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camp_consults" (
	"id" text PRIMARY KEY NOT NULL,
	"registration_id" text NOT NULL,
	"doctor_id" text NOT NULL,
	"findings" text,
	"advice" text,
	"medicines" jsonb NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camp_costs" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"label" text NOT NULL,
	"amount_paise" integer NOT NULL,
	"added_by" text NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	CONSTRAINT "camp_costs_amount_ck" CHECK ("camp_costs"."amount_paise" > 0)
);
--> statement-breakpoint
CREATE TABLE "camp_dispenses" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"registration_id" text NOT NULL,
	"item_id" text NOT NULL,
	"item_name" text NOT NULL,
	"batch_id" text NOT NULL,
	"batch_no" text NOT NULL,
	"qty" integer NOT NULL,
	"unit_cost_paise" integer NOT NULL,
	"dispensed_by" text NOT NULL,
	"dispensed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "camp_dispenses_qty_ck" CHECK ("camp_dispenses"."qty" > 0 and "camp_dispenses"."unit_cost_paise" >= 0)
);
--> statement-breakpoint
CREATE TABLE "camp_doctors" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"doctor_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camp_registrations" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"patient_id" text NOT NULL,
	"village" text,
	"consent_whatsapp" boolean DEFAULT false NOT NULL,
	"consent_sms" boolean DEFAULT false NOT NULL,
	"consent_at" timestamp with time zone,
	"consent_by" text,
	"messages_stopped_at" timestamp with time zone,
	"messages_stopped_via" text,
	"registered_by" text NOT NULL,
	"registered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "camp_registrations_consent_ck" CHECK (("camp_registrations"."consent_whatsapp" or "camp_registrations"."consent_sms") = ("camp_registrations"."consent_at" is not null and "camp_registrations"."consent_by" is not null))
);
--> statement-breakpoint
CREATE TABLE "camp_screenings" (
	"id" text PRIMARY KEY NOT NULL,
	"registration_id" text NOT NULL,
	"bp_systolic" integer,
	"bp_diastolic" integer,
	"sugar_mgdl" integer,
	"hb_gdl" double precision,
	"spo2" integer,
	"height_cm" double precision,
	"weight_kg" double precision,
	"bmi" double precision,
	"vision_left" text,
	"vision_right" text,
	"flags" jsonb NOT NULL,
	"high_risk" boolean NOT NULL,
	"recorded_by" text NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camp_team" (
	"id" text PRIMARY KEY NOT NULL,
	"camp_id" text NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "camps" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"camp_date" date NOT NULL,
	"place" text NOT NULL,
	"theme" text NOT NULL,
	"pass_validity_days" integer DEFAULT 15 NOT NULL,
	"test_discount_percent" integer DEFAULT 0 NOT NULL,
	"stock_store_id" text,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "camps_terms_ck" CHECK ("camps"."pass_validity_days" between 1 and 90 and "camps"."test_discount_percent" between 0 and 100)
);
--> statement-breakpoint
ALTER TABLE "opd_encounters" ADD COLUMN "visit_pass_id" text;--> statement-breakpoint
ALTER TABLE "opd_visit_passes" ADD CONSTRAINT "opd_visit_passes_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opd_visit_passes" ADD CONSTRAINT "opd_visit_passes_doctor_id_opd_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."opd_doctors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_calls" ADD CONSTRAINT "camp_calls_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_calls" ADD CONSTRAINT "camp_calls_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_consults" ADD CONSTRAINT "camp_consults_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_consults" ADD CONSTRAINT "camp_consults_doctor_id_opd_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."opd_doctors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_costs" ADD CONSTRAINT "camp_costs_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_dispenses" ADD CONSTRAINT "camp_dispenses_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_dispenses" ADD CONSTRAINT "camp_dispenses_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_doctors" ADD CONSTRAINT "camp_doctors_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_doctors" ADD CONSTRAINT "camp_doctors_doctor_id_opd_doctors_id_fk" FOREIGN KEY ("doctor_id") REFERENCES "public"."opd_doctors"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_registrations" ADD CONSTRAINT "camp_registrations_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_registrations" ADD CONSTRAINT "camp_registrations_patient_id_patients_id_fk" FOREIGN KEY ("patient_id") REFERENCES "public"."patients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_screenings" ADD CONSTRAINT "camp_screenings_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camp_team" ADD CONSTRAINT "camp_team_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "opd_visit_passes_code_ux" ON "opd_visit_passes" USING btree ("code");--> statement-breakpoint
CREATE INDEX "opd_visit_passes_patient_idx" ON "opd_visit_passes" USING btree ("patient_id");--> statement-breakpoint
CREATE INDEX "opd_visit_passes_source_idx" ON "opd_visit_passes" USING btree ("source","source_ref");--> statement-breakpoint
CREATE INDEX "camp_calls_registration_idx" ON "camp_calls" USING btree ("registration_id","called_at");--> statement-breakpoint
CREATE UNIQUE INDEX "camp_consults_registration_ux" ON "camp_consults" USING btree ("registration_id");--> statement-breakpoint
CREATE INDEX "camp_costs_camp_idx" ON "camp_costs" USING btree ("camp_id");--> statement-breakpoint
CREATE INDEX "camp_dispenses_camp_idx" ON "camp_dispenses" USING btree ("camp_id");--> statement-breakpoint
CREATE INDEX "camp_dispenses_registration_idx" ON "camp_dispenses" USING btree ("registration_id");--> statement-breakpoint
CREATE UNIQUE INDEX "camp_doctors_ux" ON "camp_doctors" USING btree ("camp_id","doctor_id");--> statement-breakpoint
CREATE UNIQUE INDEX "camp_registrations_camp_patient_ux" ON "camp_registrations" USING btree ("camp_id","patient_id");--> statement-breakpoint
CREATE INDEX "camp_registrations_patient_idx" ON "camp_registrations" USING btree ("patient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "camp_screenings_registration_ux" ON "camp_screenings" USING btree ("registration_id");--> statement-breakpoint
CREATE INDEX "camp_screenings_high_risk_idx" ON "camp_screenings" USING btree ("high_risk","recorded_at");--> statement-breakpoint
CREATE UNIQUE INDEX "camp_team_member_ux" ON "camp_team" USING btree ("camp_id","user_id","role");--> statement-breakpoint
CREATE INDEX "camps_date_idx" ON "camps" USING btree ("camp_date");--> statement-breakpoint
ALTER TABLE "opd_encounters" ADD CONSTRAINT "opd_encounters_visit_pass_id_opd_visit_passes_id_fk" FOREIGN KEY ("visit_pass_id") REFERENCES "public"."opd_visit_passes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "opd_encounters_visit_pass_live_ux" ON "opd_encounters" USING btree ("visit_pass_id") WHERE "opd_encounters"."visit_pass_id" is not null and "opd_encounters"."status" <> 'abandoned';