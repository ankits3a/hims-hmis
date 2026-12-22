import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";

/**
 * Every refusal the hr module makes, by code. The controller answers 404 for the `not_found` family,
 * 400 for a bad request, 403 for `not_decider` and 409 for the rest. A `possible_duplicate` carries its matches (names and
 * staff codes, never a mobile).
 */
export const HR_ERROR_CODES = [
  "staff_not_found", "unknown_pin", "unknown_department", "unknown_manager",
  "bad_grade", "bad_mobile", "contract_end_required", "bad_dates", "no_change", "last_day_in_future", "change_before_joining",
  "staff_code_taken", "possible_duplicate", "pin_taken", "already_left", "not_on_notice_or_active", "change_date_taken",
  "unknown_checklist_item",
  // #1179 HR-1 — credentials and privileges.
  "needs_login", "login_inactive", "verifier_conflict", "already_verified", "credential_not_found",
  "privilege_not_found", "already_withdrawn",
  // #1180 HR-2 — leave.
  "opening_exists", "opening_invalid", "rule_date_taken",
  // #1181 HR-3 — training.
  "course_not_found", "course_key_taken", "course_inactive", "not_in_audience", "training_record_not_found", "already_voided",
  // #1182 HR-4 — correction requests.
  "not_linked", "request_open", "not_open", "correction_not_found",
  // #1183 HR-5 — letters.
  "letter_not_found", "monthly_gross_required", "monthly_gross_not_for_kind", "letter_not_for_type", "not_confirmed", "not_leaving",
  // #1184 HR-6 — case files.
  "case_not_found", "complainant_required", "complainant_is_subject", "late_needs_reason", "step_out_of_order", "reply_window_open",
  "appeal_window_open",
  // #1185 HR-7 — the occupational health register.
  "exposure_not_found", "dose_recorded", "dose_out_of_order",
  // #1236 HR-9 — overtime.
  "overtime_not_found", "overtime_not_earned", "overtime_exists", "overtime_window_passed", "overtime_too_far_ahead", "overtime_not_waiting",
  "overtime_self_approval", "decline_needs_reason", "not_decider",
] as const;
export type HrErrorCode = (typeof HR_ERROR_CODES)[number];

const NOT_FOUND: readonly HrErrorCode[] = [
  "staff_not_found", "unknown_pin", "unknown_department", "unknown_manager", "unknown_checklist_item", "credential_not_found", "privilege_not_found",
  "course_not_found", "training_record_not_found", "correction_not_found", "letter_not_found", "case_not_found", "exposure_not_found",
  "overtime_not_found",
];
const BAD: readonly HrErrorCode[] = ["bad_grade", "bad_mobile", "contract_end_required", "bad_dates", "no_change", "last_day_in_future", "change_before_joining",
  "monthly_gross_required", "monthly_gross_not_for_kind", "complainant_required", "complainant_is_subject", "late_needs_reason",
  "overtime_too_far_ahead", "decline_needs_reason"];
const FORBIDDEN: readonly HrErrorCode[] = ["not_decider"];

export class HrError extends Error {
  constructor(readonly code: HrErrorCode, readonly detail: Record<string, unknown> = {}) { super(code); }
}

export function hrHttp(e: unknown): never {
  if (!(e instanceof HrError)) throw e;
  const body = { code: e.code, ...e.detail };
  if (NOT_FOUND.includes(e.code)) throw new NotFoundException(body);
  if (FORBIDDEN.includes(e.code)) throw new ForbiddenException(body);
  if (BAD.includes(e.code)) throw new BadRequestException(body);
  throw new ConflictException(body);
}
