CREATE TABLE "hr_case_reads" (
	"case_id" text NOT NULL,
	"by" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hr_case_steps" (
	"id" text PRIMARY KEY NOT NULL,
	"case_id" text NOT NULL,
	"step" text NOT NULL,
	"on_date" date NOT NULL,
	"by" text NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_case_steps_text_ck" CHECK (length("hr_case_steps"."text") between 1 and 2000)
);
--> statement-breakpoint
CREATE TABLE "hr_cases" (
	"id" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"number" text NOT NULL,
	"subject_staff_id" text NOT NULL,
	"complainant_staff_id" text,
	"incident_on" date NOT NULL,
	"opened_on" date NOT NULL,
	"status" text NOT NULL,
	"decide_by" date,
	"inquiry_by" date,
	"action_by" date,
	"reply_due" date,
	"appeal_until" date,
	"late_reason" text,
	"closed_on" date,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_cases_number_ux" UNIQUE("number"),
	CONSTRAINT "hr_cases_kind_ck" CHECK ("hr_cases"."kind" in ('grievance', 'posh', 'discipline')),
	CONSTRAINT "hr_cases_complainant_ck" CHECK ("hr_cases"."kind" = 'discipline' or "hr_cases"."complainant_staff_id" is not null),
	CONSTRAINT "hr_cases_late_reason_ck" CHECK ("hr_cases"."late_reason" is null or length("hr_cases"."late_reason") between 1 and 500)
);
--> statement-breakpoint
ALTER TABLE "hr_case_reads" ADD CONSTRAINT "hr_case_reads_case_id_hr_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."hr_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_case_steps" ADD CONSTRAINT "hr_case_steps_case_id_hr_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."hr_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_cases" ADD CONSTRAINT "hr_cases_subject_staff_id_hr_staff_id_fk" FOREIGN KEY ("subject_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_cases" ADD CONSTRAINT "hr_cases_complainant_staff_id_hr_staff_id_fk" FOREIGN KEY ("complainant_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_case_reads_case_idx" ON "hr_case_reads" USING btree ("case_id","at");--> statement-breakpoint
CREATE INDEX "hr_case_steps_case_idx" ON "hr_case_steps" USING btree ("case_id","created_at");--> statement-breakpoint
CREATE INDEX "hr_cases_kind_idx" ON "hr_cases" USING btree ("kind","opened_on");