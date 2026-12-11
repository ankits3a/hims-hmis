import { api, ApiError } from "./api";
import type { SelfIdentity } from "../../../../packages/contracts/src/self-identity";

/**
 * PLAN 11e T6 — THE USER-ADMINISTRATION WIRE CONTRACT, transcribed from `users-admin.controller.ts`
 * and `roles-admin.controller.ts` exactly as `ops-api.ts` and `billing-api.ts` transcribe theirs:
 * this file DESCRIBES the shape those routes ship, it does not re-derive or widen it.
 *
 * IT MINTS NO POLICY. The ten-character floor, the username rule and the PIN's shape live in
 * `kernel/auth/password-policy.ts` and are enforced by the server; this client sends what was
 * typed and RENDERS the refusal. A second copy of the floor here would be a rule that drifts from
 * the one that actually decides — and the drift would surface as a screen refusing a password the
 * server would have accepted, or worse, the reverse.
 */

// ───────────────────────────── users (T3) ─────────────────────────────

export type WireUserRole = {
  assignmentId: string;
  roleKey: string;
  scopeType: string;
  scopeId: string | null;
};

/** `GET /admin/users`'s row. No credential material: `hasPin` says one EXISTS, nothing more. */
export type WireAdminUser = {
  id: string;
  username: string;
  fullName: string;
  /** FD-29 — the employee number. Minted server-side at creation, so never absent. */
  staffCode: string;
  active: boolean;
  hasPin: boolean;
  mustChangePassword: boolean;
  roles: WireUserRole[];
};

/**
 * `fullAdministrators` is the count of active users holding the WHOLE `auth.*` set at hospital
 * scope, computed by the server from the takeover rule's own helper (11f D2). The client never
 * derives it: a second derivation here would be the §2.89 defect in a second language.
 */
export function listUsers(): Promise<{ users: WireAdminUser[]; fullAdministrators: number }> {
  return api("GET", "/admin/users");
}

/** `auth.users.manage`. The new account always lands in the forced-change state (D2). */
export function createUser(body: {
  /** #1178: the HR record this login is for — the server takes the staff code from it and links both, in one step. */
  username: string; fullName: string; password: string; pin?: string; hrStaffId?: string;
}): Promise<{ id: string }> {
  return api("POST", "/admin/users", body);
}

export function deactivateUser(id: string): Promise<{ sessionsRevoked: number }> {
  return api("POST", `/admin/users/${id}/deactivate`);
}

export function reactivateUser(id: string): Promise<void> {
  return api("POST", `/admin/users/${id}/reactivate`);
}

/** Revokes every session the target holds and sets must-change. The count is what came back. */
export function resetPassword(id: string, newPassword: string): Promise<{ sessionsRevoked: number }> {
  return api("POST", `/admin/users/${id}/password-reset`, { newPassword });
}

/**
 * Mobile M6a — a phone the staff app has signed in on for this person (`auth_devices`). What the
 * phone SAYS it is (`model`, `osVersion`, `appVersion`) is untrusted text; `signedIn` is whether it
 * holds a live session now.
 */
export type WireUserPhone = {
  id: string; model: string | null; osVersion: string | null; appVersion: string | null;
  firstSeenAt: string; lastSeenAt: string; lastIp: string | null; signedIn: boolean; signedInSince: string | null;
  /** Mobile M6b — the phone has switched notifications on (it gave the server an address). Absent from an older server. */
  notifications?: boolean;
};

/**
 * `limit` is how many phones one person may be signed in on at once. `notificationsConfigured` —
 * the server holds a Firebase key and can send a notification at all (absent from an older server).
 */
export function listUserPhones(id: string): Promise<{ limit: number; notificationsConfigured?: boolean; phones: WireUserPhone[] }> {
  return api("GET", `/admin/users/${id}/phones`);
}

/** What the fixed test notification did (kernel/push `sendTestPush`). */
export type TestNotificationOutcome = "sent" | "gone" | "no_address" | "not_signed_in" | "not_configured" | "failed";

/** Sends the one fixed test sentence to that ONE phone. Nothing can be typed into it. */
export function sendTestNotification(id: string, phoneId: string): Promise<{ outcome: TestNotificationOutcome }> {
  return api("POST", `/admin/users/${id}/phones/${phoneId}/test-notification`);
}

/** Ends every session opened on that ONE phone. The password, PIN and other sessions stand. */
export function signOutUserPhone(id: string, phoneId: string): Promise<{ sessionsRevoked: number }> {
  return api("POST", `/admin/users/${id}/phones/${phoneId}/sign-out`);
}

/** Revokes NOTHING and forces NO password change — the two flows differ, deliberately (Q3). */
/**
 * STAFF ATTENDANCE (owner 2026-10-09) — a person's mobile and Aadhaar, the two things the attendance
 * machine's list is matched by. The Aadhaar comes back MASKED (`XXXX XXXX 0124`); the server keeps
 * only a keyed hash and the last four digits, so the number itself can never be read back here.
 */
export type AttendanceLinkState = "linked" | "not_linked" | "two_matches";
/**
 * Today's word for a MAPPED login (#1161), sent only to a viewer holding `attendance.all.read`
 * (`todayShown`); for anyone else the key is absent. Times are `HH:MM`, IST.
 */
export type WireTodayWord = "in" | "out" | "not_in" | "leave" | "off";
export type WireUserToday = { word: WireTodayWord; firstIn: string | null; lastOut: string | null };
export type WireUserIdentity = { userId: string; mobile: string | null; aadhaar: string | null; attendance: AttendanceLinkState; today?: WireUserToday };

/** `todayShown` is absent from a server older than #1161: read it as false. */
export function listUserIdentity(): Promise<{ aadhaarConfigured: boolean; todayShown?: boolean; users: WireUserIdentity[] }> {
  return api("GET", "/admin/users/identity");
}

/** A string sets, `null` removes, an absent key leaves that field alone. */
export function setUserIdentity(id: string, body: { mobile?: string | null; aadhaar?: string | null }): Promise<WireUserIdentity> {
  return api("POST", `/admin/users/${id}/identity`, body);
}

export function resetPin(id: string, newPin: string): Promise<void> {
  return api("POST", `/admin/users/${id}/pin-reset`, { newPin });
}

// ───────────────────────────── roles (T4) ─────────────────────────────

/**
 * `GET /admin/roles`'s row. `permissions` is what assigning this role actually hands over, so the
 * screen can show it before the click; `grantsAccessAuthority` is the server's own derivation from
 * `authManifest` and the client never re-computes it — a second copy would drift from the set that
 * decides, which is `§2.54`'s rule and the reason `fullAdministrators` is a server count too.
 */
export type WireRole = {
  key: string;
  title: string;
  permissions: string[];
  holders: number;
  grantsAccessAuthority: boolean;
};

/**
 * `auth.roles.manage`, NOT `auth.users.manage` — so a delegate who may create accounts but not
 * confer authority gets a 403 here while `/admin/users` still loads. The screen treats that as
 * "no picker", not as an error: it is the boundary working.
 *
 * `assignableScopes` comes from the server because it is a MEASUREMENT of which scopes any route
 * can actually be satisfied by (`ASSIGNABLE_SCOPES`, `roles-admin.controller.ts`). Hard-coding
 * `["hospital"]` here would put the picker one deploy away from silently offering a scope that
 * grants nothing — a person assigned "doctor, Paediatrics" who meets 403 everywhere.
 */
export function listRoles(): Promise<{ roles: WireRole[]; assignableScopes: string[] }> {
  return api("GET", "/admin/roles");
}

export function assignRole(
  id: string,
  body: { roleKey: string; scopeType: "hospital" | "floor" | "department"; scopeId?: string },
): Promise<{ assignmentId: string }> {
  return api("POST", `/admin/users/${id}/roles`, body);
}

export function revokeRole(id: string, assignmentId: string): Promise<void> {
  return api("DELETE", `/admin/users/${id}/roles/${assignmentId}`);
}

// ───────────────────────── self-service (T2) ─────────────────────────

export function changePassword(body: { currentPassword: string; newPassword: string }): Promise<void> {
  return api("POST", "/auth/change-password", body);
}

// ─────────────────────────── error helpers ───────────────────────────
//
// A SEPARATE FUNCTION OVER THE SAME `ApiError` SHAPE rather than an import from `ops-api.ts` —
// `billing-api.ts:179` states the reason and `ops-api.ts` repeats it: so "align the two error
// conventions" can never become a one-line temptation. These routes answer in three shapes:
// `{code, problems}` for a policy refusal, `{code, message}` for a named refusal
// (`admin_lockout`, `username_taken`, `user_not_found`, `password_change_required`,
// `current_password_incorrect`), and Nest's own `{statusCode, message}` for a 403 on a missing
// permission or a zod 400.

export type WirePolicyProblem = { code: string; message: string };

/** The machine `code`, or null — screens branch on this, never on the status. */
export function adminErrorCode(e: unknown): string | null {
  if (e instanceof ApiError) {
    const body = e.body as { code?: unknown } | null;
    if (typeof body?.code === "string" && body.code !== "") return body.code;
  }
  return null;
}

/** The policy problems a `password_policy` refusal carries, or [] when it is a different refusal. */
export function adminPolicyProblems(e: unknown): WirePolicyProblem[] {
  if (!(e instanceof ApiError)) return [];
  const body = e.body as { problems?: unknown } | null;
  if (!Array.isArray(body?.problems)) return [];
  return body.problems.filter(
    (p): p is WirePolicyProblem =>
      typeof p === "object" && p !== null && typeof (p as { message?: unknown }).message === "string",
  );
}

/** The displayable text of a failed admin call. Policy problems join into one sentence. */
export function adminErrorMessage(e: unknown): string {
  const problems = adminPolicyProblems(e);
  if (problems.length > 0) return problems.map((p) => p.message).join("; ");
  if (e instanceof ApiError) {
    const body = e.body as { message?: unknown; code?: unknown } | null;
    if (typeof body?.message === "string" && body.message !== "") return body.message;
    if (Array.isArray(body?.message)) {
      return body.message
        .map((issue) =>
          typeof issue === "object" && issue !== null && "message" in issue
            ? String((issue as { message: unknown }).message)
            : String(issue),
        )
        .join("; ");
    }
    if (typeof body?.code === "string" && body.code !== "") return body.code;
  }
  return String(e);
}

/**
 * TRUE when this failure is the forced-credential-change gate (11e D1). `login.tsx` reads it to
 * route into `/change-password` instead of the shell; it is a 403 whose message is exactly
 * `password_change_required`, and the message IS the contract — `AuthGuard` throws a bare
 * `ForbiddenException` with that string.
 */
export function isPasswordChangeRequired(e: unknown): boolean {
  if (!(e instanceof ApiError) || e.status !== 403) return false;
  const body = e.body as { message?: unknown } | null;
  return body?.message === "password_change_required";
}

// ──────────────────── "Add your Aadhaar" (owner 2026-10-09) ────────────────────

/**
 * The signed-in person's OWN mobile-free identity: masked Aadhaar, the link word, and whether the
 * shell should draw the "Add your Aadhaar" sticker. No id in the path — it is always the caller's.
 */
export function getMyIdentity(): Promise<SelfIdentity> {
  return api("GET", "/me/identity");
}

/** The number travels in this one body and is dropped by the server after hashing. */
export function saveMyAadhaar(aadhaar: string): Promise<SelfIdentity> {
  return api("POST", "/me/identity", { aadhaar });
}
