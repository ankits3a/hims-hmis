CREATE TABLE "imaging_personal_aids" (
	"user_id" text NOT NULL,
	"aid" text NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "imaging_personal_aids_user_id_aid_pk" PRIMARY KEY("user_id","aid"),
	CONSTRAINT "imaging_personal_aids_aid_ck" CHECK ("imaging_personal_aids"."aid" in ('protocol_suggestion', 'followup_prompt'))
);
--> statement-breakpoint
ALTER TABLE "imaging_automation_runs" DROP CONSTRAINT "imaging_automation_runs_kind_ck";--> statement-breakpoint
ALTER TABLE "imaging_automation_settings" DROP CONSTRAINT "imaging_automation_settings_kind_ck";--> statement-breakpoint
ALTER TABLE "imaging_automation_runs" ADD CONSTRAINT "imaging_automation_runs_kind_ck" CHECK ("imaging_automation_runs"."kind" in ('no_show_sweep', 'patient_reminders', 'hod_digest', 'register_completeness', 'readiness_forecast', 'protocol_suggestion', 'followup_prompt'));--> statement-breakpoint
ALTER TABLE "imaging_automation_settings" ADD CONSTRAINT "imaging_automation_settings_kind_ck" CHECK ("imaging_automation_settings"."kind" in ('no_show_sweep', 'patient_reminders', 'hod_digest', 'register_completeness', 'readiness_forecast', 'protocol_suggestion', 'followup_prompt'));