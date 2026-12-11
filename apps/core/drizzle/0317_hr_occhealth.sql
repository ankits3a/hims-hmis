CREATE TABLE "hr_exposures" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"source_known" boolean,
	"pep_started_at" timestamp with time zone,
	"reported_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"fu_6w_done_on" date,
	"fu_3m_done_on" date,
	"fu_6m_done_on" date,
	CONSTRAINT "hr_exposures_kind_ck" CHECK ("hr_exposures"."kind" in ('needle_stick', 'splash', 'other')),
	CONSTRAINT "hr_exposures_pep_ck" CHECK ("hr_exposures"."pep_started_at" is null or "hr_exposures"."pep_started_at" >= "hr_exposures"."occurred_at")
);
--> statement-breakpoint
CREATE TABLE "hr_health_checks" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"done_on" date NOT NULL,
	"outcome" text NOT NULL,
	"by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_health_checks_outcome_ck" CHECK ("hr_health_checks"."outcome" in ('fit', 'fit_with_advice', 'referred'))
);
--> statement-breakpoint
CREATE TABLE "hr_hepb_doses" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"dose" text NOT NULL,
	"given_on" date NOT NULL,
	"by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_hepb_doses_dose_ck" CHECK ("hr_hepb_doses"."dose" in ('1', '2', '3', 'booster'))
);
--> statement-breakpoint
CREATE TABLE "hr_hepb_titres" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"value_miu" numeric(10, 2) NOT NULL,
	"tested_on" date NOT NULL,
	"by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_hepb_titres_value_ck" CHECK ("hr_hepb_titres"."value_miu" >= 0)
);
--> statement-breakpoint
ALTER TABLE "hr_exposures" ADD CONSTRAINT "hr_exposures_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_health_checks" ADD CONSTRAINT "hr_health_checks_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_hepb_doses" ADD CONSTRAINT "hr_hepb_doses_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_hepb_titres" ADD CONSTRAINT "hr_hepb_titres_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_exposures_staff_idx" ON "hr_exposures" USING btree ("hr_staff_id","occurred_at");--> statement-breakpoint
CREATE INDEX "hr_health_checks_staff_idx" ON "hr_health_checks" USING btree ("hr_staff_id","done_on");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_hepb_doses_staff_dose_ux" ON "hr_hepb_doses" USING btree ("hr_staff_id","dose");--> statement-breakpoint
CREATE INDEX "hr_hepb_titres_staff_idx" ON "hr_hepb_titres" USING btree ("hr_staff_id","tested_on");