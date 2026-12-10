CREATE TABLE "hr_credential_reminders" (
	"credential_id" text NOT NULL,
	"threshold" integer NOT NULL,
	"sent_at" timestamp with time zone NOT NULL,
	CONSTRAINT "hr_credential_reminders_pk" PRIMARY KEY("credential_id","threshold"),
	CONSTRAINT "hr_credential_reminders_threshold_ck" CHECK ("hr_credential_reminders"."threshold" in (30, 60, 90))
);
--> statement-breakpoint
CREATE TABLE "hr_privileges" (
	"id" text PRIMARY KEY NOT NULL,
	"hr_staff_id" text NOT NULL,
	"procedure" text NOT NULL,
	"granted_on" date NOT NULL,
	"granted_by" text NOT NULL,
	"review_due_on" date NOT NULL,
	"withdrawn_on" date,
	"withdrawn_reason" text,
	"withdrawn_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_privileges_procedure_ck" CHECK (length(btrim("hr_privileges"."procedure")) between 1 and 120),
	CONSTRAINT "hr_privileges_review_ck" CHECK ("hr_privileges"."review_due_on" > "hr_privileges"."granted_on"),
	CONSTRAINT "hr_privileges_withdrawn_ck" CHECK (("hr_privileges"."withdrawn_on" is null) = ("hr_privileges"."withdrawn_reason" is null) and ("hr_privileges"."withdrawn_on" is null) = ("hr_privileges"."withdrawn_by" is null))
);
--> statement-breakpoint
ALTER TABLE "hr_credential_reminders" ADD CONSTRAINT "hr_credential_reminders_credential_id_staff_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."staff_credentials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_privileges" ADD CONSTRAINT "hr_privileges_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_privileges" ADD CONSTRAINT "hr_privileges_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_privileges" ADD CONSTRAINT "hr_privileges_withdrawn_by_users_id_fk" FOREIGN KEY ("withdrawn_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_privileges_staff_idx" ON "hr_privileges" USING btree ("hr_staff_id");