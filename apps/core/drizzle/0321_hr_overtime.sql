CREATE TABLE "hr_overtime_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"on_date" date NOT NULL,
	"hours" numeric(3, 1) NOT NULL,
	"reason" text NOT NULL,
	"department_id" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" text,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	CONSTRAINT "hr_overtime_requests_status_ck" CHECK ("hr_overtime_requests"."status" in ('requested', 'approved', 'declined', 'cancelled')),
	CONSTRAINT "hr_overtime_requests_hours_ck" CHECK ("hr_overtime_requests"."hours" between 0.5 and 12 and mod("hr_overtime_requests"."hours" * 2, 1) = 0),
	CONSTRAINT "hr_overtime_requests_reason_ck" CHECK (length(btrim("hr_overtime_requests"."reason")) > 0),
	CONSTRAINT "hr_overtime_requests_decided_ck" CHECK (("hr_overtime_requests"."status" in ('approved', 'declined')) = ("hr_overtime_requests"."decided_by" is not null) and ("hr_overtime_requests"."decided_by" is null) = ("hr_overtime_requests"."decided_at" is null)),
	CONSTRAINT "hr_overtime_requests_declined_ck" CHECK ("hr_overtime_requests"."status" <> 'declined' or length(btrim(coalesce("hr_overtime_requests"."decision_note", ''))) > 0)
);
--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" DROP CONSTRAINT "hr_leave_ledger_kind_ck";--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" DROP CONSTRAINT "hr_leave_ledger_source_ck";--> statement-breakpoint
ALTER TABLE "hr_staff_jobs" ADD COLUMN "earns_overtime" boolean;--> statement-breakpoint
ALTER TABLE "hr_overtime_requests" ADD CONSTRAINT "hr_overtime_requests_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_overtime_requests" ADD CONSTRAINT "hr_overtime_requests_department_id_org_departments_id_fk" FOREIGN KEY ("department_id") REFERENCES "public"."org_departments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_overtime_requests_live_ux" ON "hr_overtime_requests" USING btree ("hr_staff_id","on_date") WHERE "hr_overtime_requests"."status" in ('requested', 'approved');--> statement-breakpoint
CREATE INDEX "hr_overtime_requests_date_idx" ON "hr_overtime_requests" USING btree ("on_date");--> statement-breakpoint
CREATE INDEX "hr_overtime_requests_status_idx" ON "hr_overtime_requests" USING btree ("status");--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_kind_ck" CHECK ("hr_leave_ledger"."kind" in ('EL', 'CL', 'ML', 'academic', 'comp_off'));--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_source_ck" CHECK ("hr_leave_ledger"."source" in ('opening', 'accrual', 'year_credit', 'carry_forward', 'lapse', 'taken', 'returned', 'adjustment', 'encash_list', 'earned'));