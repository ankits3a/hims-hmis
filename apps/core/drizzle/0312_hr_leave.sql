CREATE TABLE "hr_leave_ledger" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"kind" text NOT NULL,
	"on_date" date NOT NULL,
	"days" numeric(5, 1) NOT NULL,
	"source" text NOT NULL,
	"absence_id" text,
	"period" text,
	"by" text NOT NULL,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_leave_ledger_kind_ck" CHECK ("hr_leave_ledger"."kind" in ('EL', 'CL', 'ML', 'academic')),
	CONSTRAINT "hr_leave_ledger_source_ck" CHECK ("hr_leave_ledger"."source" in ('opening', 'accrual', 'year_credit', 'carry_forward', 'lapse', 'taken', 'returned', 'adjustment', 'encash_list')),
	CONSTRAINT "hr_leave_ledger_half_ck" CHECK (mod("hr_leave_ledger"."days" * 2, 1) = 0),
	CONSTRAINT "hr_leave_ledger_reason_ck" CHECK ("hr_leave_ledger"."source" not in ('opening', 'adjustment') or length(btrim(coalesce("hr_leave_ledger"."reason", ''))) > 0),
	CONSTRAINT "hr_leave_ledger_absence_ck" CHECK (("hr_leave_ledger"."source" in ('taken', 'returned')) = ("hr_leave_ledger"."absence_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "hr_leave_rules" (
	"id" text PRIMARY KEY NOT NULL,
	"employment_type" text NOT NULL,
	"kind" text NOT NULL,
	"days_per_year" numeric(5, 1) NOT NULL,
	"accrual" text NOT NULL,
	"carry_forward_cap" numeric(5, 1),
	"usable_after_months" integer DEFAULT 0 NOT NULL,
	"effective_from" date NOT NULL,
	"created_by" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_leave_rules_kind_ck" CHECK ("hr_leave_rules"."kind" in ('EL', 'CL', 'ML', 'academic')),
	CONSTRAINT "hr_leave_rules_accrual_ck" CHECK ("hr_leave_rules"."accrual" in ('monthly', 'yearly')),
	CONSTRAINT "hr_leave_rules_days_ck" CHECK ("hr_leave_rules"."days_per_year" >= 0 and "hr_leave_rules"."days_per_year" <= 365),
	CONSTRAINT "hr_leave_rules_cap_ck" CHECK ("hr_leave_rules"."carry_forward_cap" is null or "hr_leave_rules"."carry_forward_cap" >= 0),
	CONSTRAINT "hr_leave_rules_usable_ck" CHECK ("hr_leave_rules"."usable_after_months" between 0 and 120)
);
--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_leave_ledger" ADD CONSTRAINT "hr_leave_ledger_absence_id_staff_absences_id_fk" FOREIGN KEY ("absence_id") REFERENCES "public"."staff_absences"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_leave_ledger_staff_idx" ON "hr_leave_ledger" USING btree ("hr_staff_id","kind","on_date");--> statement-breakpoint
CREATE UNIQUE INDEX "hr_leave_ledger_period_ux" ON "hr_leave_ledger" USING btree ("hr_staff_id","kind","source","period") WHERE "hr_leave_ledger"."period" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_leave_ledger_absence_ux" ON "hr_leave_ledger" USING btree ("absence_id","source") WHERE "hr_leave_ledger"."absence_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "hr_leave_rules_type_kind_from_ux" ON "hr_leave_rules" USING btree ("employment_type","kind","effective_from");