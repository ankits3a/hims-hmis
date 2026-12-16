/** MEDICAL CAMPS #1156 — the module's refusals. `camps.controller.ts` maps them to HTTP. */
export type CampErrorCode =
  | "user_actor_required"
  | "forbidden"
  | "invalid_camp" | "unknown_camp"
  | "invalid_registration" | "unknown_registration" | "unknown_patient"
  | "invalid_screening"
  | "invalid_consult" | "doctor_not_at_camp"
  | "no_doctor_for_pass"
  | "no_camp_stock" | "not_enough_camp_stock" | "invalid_stock"
  | "invalid_call" | "no_pass" | "invalid_cost";

export class CampError extends Error {
  constructor(readonly code: CampErrorCode, message: string = code, readonly detail: Record<string, unknown> = {}) {
    super(message);
    this.name = "CampError";
  }
}
