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
ALTER TABLE "camps" ADD COLUMN "stock_store_id" text;
--> statement-breakpoint
ALTER TABLE "camp_registrations" ADD COLUMN "messages_stopped_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "camp_registrations" ADD COLUMN "messages_stopped_via" text;
--> statement-breakpoint
ALTER TABLE "camp_calls" ADD CONSTRAINT "camp_calls_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "camp_calls" ADD CONSTRAINT "camp_calls_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "camp_costs" ADD CONSTRAINT "camp_costs_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "camp_dispenses" ADD CONSTRAINT "camp_dispenses_camp_id_camps_id_fk" FOREIGN KEY ("camp_id") REFERENCES "public"."camps"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "camp_dispenses" ADD CONSTRAINT "camp_dispenses_registration_id_camp_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."camp_registrations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "camp_calls_registration_idx" ON "camp_calls" USING btree ("registration_id","called_at");
--> statement-breakpoint
CREATE INDEX "camp_costs_camp_idx" ON "camp_costs" USING btree ("camp_id");
--> statement-breakpoint
CREATE INDEX "camp_dispenses_camp_idx" ON "camp_dispenses" USING btree ("camp_id");
--> statement-breakpoint
CREATE INDEX "camp_dispenses_registration_idx" ON "camp_dispenses" USING btree ("registration_id");
