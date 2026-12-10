CREATE TABLE "hr_checklist_items" (
	"id" text PRIMARY KEY NOT NULL,
	"staff_id" text NOT NULL,
	"list" text NOT NULL,
	"item_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"done_by" text,
	"done_at" timestamp with time zone,
	"note" text,
	CONSTRAINT "hr_checklist_items_list_ck" CHECK ("hr_checklist_items"."list" in ('joining', 'exit')),
	CONSTRAINT "hr_checklist_items_status_ck" CHECK ("hr_checklist_items"."status" in ('open', 'done', 'not_needed'))
);
--> statement-breakpoint
CREATE TABLE "hr_staff" (
	"id" text PRIMARY KEY NOT NULL,
	"staff_code" text NOT NULL,
	"full_name" text NOT NULL,
	"gender" text,
	"date_of_birth" date,
	"mobile" text,
	"email" text,
	"emergency_name" text,
	"emergency_phone" text,
	"user_id" text,
	"attendance_pin" text,
	"needs_login" boolean DEFAULT false NOT NULL,
	"joining_date" date NOT NULL,
	"probation_ends_on" date,
	"confirmed_on" date,
	"contract_ends_on" date,
	"lifecycle" text DEFAULT 'active' NOT NULL,
	"notice_given_on" date,
	"last_working_day" date,
	"exit_reason" text,
	"left_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_staff_gender_ck" CHECK ("hr_staff"."gender" is null or "hr_staff"."gender" in ('male', 'female', 'other')),
	CONSTRAINT "hr_staff_lifecycle_ck" CHECK ("hr_staff"."lifecycle" in ('active', 'on_notice', 'left')),
	CONSTRAINT "hr_staff_exit_reason_ck" CHECK ("hr_staff"."exit_reason" is null or "hr_staff"."exit_reason" in ('resigned', 'retired', 'contract_ended', 'terminated', 'dismissed', 'death', 'absconded')),
	CONSTRAINT "hr_staff_exit_dated_ck" CHECK ("hr_staff"."lifecycle" = 'active' or "hr_staff"."last_working_day" is not null),
	CONSTRAINT "hr_staff_left_at_ck" CHECK (("hr_staff"."lifecycle" = 'left') = ("hr_staff"."left_at" is not null))
);
--> statement-breakpoint
CREATE TABLE "hr_staff_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"staff_id" text NOT NULL,
	"effective_from" date NOT NULL,
	"employment_type" text NOT NULL,
	"department_id" text,
	"grade" text,
	"designation" text,
	"manager_staff_id" text,
	"reason" text NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_staff_jobs_type_ck" CHECK ("hr_staff_jobs"."employment_type" in ('permanent', 'fixed_term', 'resident', 'intern', 'guest_consultant', 'outsourced', 'to_confirm'))
);
--> statement-breakpoint
ALTER TABLE "hr_checklist_items" ADD CONSTRAINT "hr_checklist_items_staff_id_hr_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_staff" ADD CONSTRAINT "hr_staff_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_staff_jobs" ADD CONSTRAINT "hr_staff_jobs_staff_id_hr_staff_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_staff_jobs" ADD CONSTRAINT "hr_staff_jobs_department_id_org_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."org_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_staff_jobs" ADD CONSTRAINT "hr_staff_jobs_manager_staff_id_hr_staff_id_fk" FOREIGN KEY ("manager_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_checklist_items_ux" ON "hr_checklist_items" USING btree ("staff_id","list","item_key");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_staff_staff_code_ux" ON "hr_staff" USING btree ("staff_code");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_staff_user_ux" ON "hr_staff" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_staff_attendance_pin_ux" ON "hr_staff" USING btree ("attendance_pin");--> statement-breakpoint
CREATE INDEX "hr_staff_mobile_idx" ON "hr_staff" USING btree ("mobile");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_staff_jobs_staff_from_ux" ON "hr_staff_jobs" USING btree ("staff_id","effective_from");