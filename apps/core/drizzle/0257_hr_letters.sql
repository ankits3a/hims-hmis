CREATE TABLE "hr_letters" (
	"id" text PRIMARY KEY NOT NULL,
	"number" text NOT NULL,
	"kind" text NOT NULL,
	"hr_staff_id" text NOT NULL,
	"issued_on" date NOT NULL,
	"issued_by" text NOT NULL,
	"fields" jsonb NOT NULL,
	"superseded_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hr_letters_number_ux" UNIQUE("number"),
	CONSTRAINT "hr_letters_kind_ck" CHECK ("hr_letters"."kind" in ('appointment', 'confirmation', 'relieving', 'experience')),
	CONSTRAINT "hr_letters_not_self_ck" CHECK ("hr_letters"."superseded_by" is null or "hr_letters"."superseded_by" <> "hr_letters"."id")
);
--> statement-breakpoint
ALTER TABLE "hr_letters" ADD CONSTRAINT "hr_letters_hr_staff_id_hr_staff_id_fk" FOREIGN KEY ("hr_staff_id") REFERENCES "public"."hr_staff"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hr_letters" ADD CONSTRAINT "hr_letters_superseded_by_hr_letters_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."hr_letters"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hr_letters_staff_idx" ON "hr_letters" USING btree ("hr_staff_id","kind","created_at");