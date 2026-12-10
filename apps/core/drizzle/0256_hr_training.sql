CREATE TABLE "hr_training_courses" (
	"key" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"audience" text NOT NULL,
	"validity_months" integer,
	"due_after_joining_days" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text NOT NULL,
	CONSTRAINT "hr_training_courses_audience_ck" CHECK ("hr_training_courses"."audience" in ('everyone', 'clinical', 'nurses')),
	CONSTRAINT "hr_training_courses_validity_ck" CHECK ("hr_training_courses"."validity_months" is null or "hr_training_courses"."validity_months" between 1 and 120),
	CONSTRAINT "hr_training_courses_due_ck" CHECK ("hr_training_courses"."due_after_joining_days" between 0 and 365)
);
--> statement-breakpoint
CREATE TABLE "hr_training_records" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"course_key" text NOT NULL,
	"done_on" date NOT NULL,
	"valid_until" date,
	"session_id" text,
	"recorded_by" text NOT NULL,
	"note" text,
	"voided_at" timestamp with time zone,
	"voided_by" text,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_training_records_valid_ck" CHECK ("hr_training_records"."valid_until" is null or "hr_training_records"."valid_until" >= "hr_training_records"."done_on"),
	CONSTRAINT "hr_training_records_void_ck" CHECK (("hr_training_records"."voided_at" is null and "hr_training_records"."voided_by" is null and "hr_training_records"."void_reason" is null) or ("hr_training_records"."voided_at" is not null and "hr_training_records"."voided_by" is not null and length(btrim(coalesce("hr_training_records"."void_reason", ''))) > 0))
);
--> statement-breakpoint
CREATE TABLE "hr_training_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"course_key" text NOT NULL,
	"held_on" date NOT NULL,
	"trainer_name" text NOT NULL,
	"note" text,
	"recorded_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hr_training_records" ADD CONSTRAINT "hr_training_records_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_training_records" ADD CONSTRAINT "hr_training_records_course_key_hr_training_courses_key_fk" FOREIGN KEY ("course_key") REFERENCES "public"."hr_training_courses"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_training_records" ADD CONSTRAINT "hr_training_records_session_id_hr_training_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."hr_training_sessions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_training_sessions" ADD CONSTRAINT "hr_training_sessions_course_key_hr_training_courses_key_fk" FOREIGN KEY ("course_key") REFERENCES "public"."hr_training_courses"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_training_records_staff_idx" ON "hr_training_records" USING btree ("hr_staff_id","course_key","done_on");--> statement-breakpoint
CREATE INDEX "hr_training_sessions_course_idx" ON "hr_training_sessions" USING btree ("course_key","held_on");