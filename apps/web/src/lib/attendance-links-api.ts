import { api } from "./api";

/**
 * #634 — the wire contract of `modules/attendance/links.controller.ts`, transcribed. No route here
 * answers a mobile number or a hash: a suggestion carries the LAST FOUR digits that match, a
 * login's Aadhaar is the masked form.
 */
export type WireLinkCounts = { active: number; linked: number; unlinked: number; needsAttention: number; loginsActive: number; loginsLinked: number };
export type WireUnlinkedReason = "no_match" | "aadhaar_shared" | "mobile_shared_on_machine" | "mobile_shared_by_logins" | "login_linked_elsewhere";
export type WireUnlinked = { pin: string; name: string; dept: string | null; post: string | null; reason: WireUnlinkedReason };
export type WireMatch = "aadhaar" | "mobile";
/** What a link was made by: a matching key, or an administrator's reason (`hand`, #1161). */
export type WireLinkSource = WireMatch | "hand";
export type WireMachinePerson = {
  pin: string; name: string; dept: string | null; post: string | null; status: string;
  needsAttention: Exclude<WireUnlinkedReason, "no_match"> | null;
  login: { userId: string; username: string; fullName: string; source: WireLinkSource } | null;
};
/** One machine person as the Users drawer's Map panel shows them, seen from one login (#1161). */
export type WireMapPerson = WireMachinePerson & {
  joiningDate: string | null;
  lastPunch: { device: string | null; day: string } | null;
  match: WireMatch | null;
  /** The last four digits of the mobile, only when the mobile is what matches. */
  last4: string | null;
};
export type WireMapPanel = {
  login: { userId: string; username: string; fullName: string; linkedPin: string | null };
  mapped: WireMapPerson | null;
  people: WireMapPerson[];
};
export type WireLoginRow = { userId: string; username: string; fullName: string; staffCode: string; linkedPin: string | null; match: WireMatch | null; hasMobile: boolean; aadhaar: string | null };
export type WireSuggestion = {
  person: { pin: string; name: string; dept: string | null; post: string | null };
  login: { userId: string; username: string; fullName: string };
  last4: string;
  shared: boolean;
};

const qs = (params: Record<string, string | number | undefined>): string => {
  const parts = Object.entries(params).filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
};

/** The owner's and the committee's view (`attendance.all.read`). */
export function listUnlinked(q: string, offset = 0): Promise<{ counts: WireLinkCounts; total: number; offset: number; people: WireUnlinked[] }> {
  return api("GET", `/attendance/links${qs({ q: q.trim(), offset: offset === 0 ? undefined : offset })}`);
}

/** The Users administrator's (`auth.users.manage`). */
export function searchMachinePeople(q: string): Promise<{ counts: WireLinkCounts; people: WireMachinePerson[] }> {
  return api("GET", `/admin/users/attendance-links${qs({ q: q.trim() })}`);
}
export function listSuggestions(): Promise<{ suggestions: WireSuggestion[] }> {
  return api("GET", "/admin/users/attendance-links/suggestions");
}
export function linkCandidates(pin: string, q: string): Promise<{ person: WireMachinePerson; matches: WireLoginRow[]; found: WireLoginRow[] }> {
  return api("GET", `/admin/users/attendance-links/${encodeURIComponent(pin)}/candidates${qs({ q: q.trim() })}`);
}
/** `reason` only for a pair that matches by neither key (#1161): the server then records `hand`. */
export function linkPerson(pin: string, userId: string, reason?: string): Promise<{ pin: string; userId: string; source: WireLinkSource; counts: WireLinkCounts }> {
  return api("POST", "/admin/users/attendance-links", reason === undefined ? { pin, userId } : { pin, userId, reason });
}
/** The Users drawer's Map panel (#1161): who matches this login first, then the search's people. */
export function mapPanelFor(userId: string, q: string): Promise<WireMapPanel> {
  return api("GET", `/admin/users/attendance-links/for/${encodeURIComponent(userId)}${qs({ q: q.trim() })}`);
}
/** Undo a link with a short reason. `relinksOnSync`: the pair still matches, so the next sync may link it again. */
export function unlinkPerson(pin: string, reason: string): Promise<{ pin: string; userId: string; relinksOnSync: boolean; counts: WireLinkCounts }> {
  return api("POST", `/admin/users/attendance-links/${encodeURIComponent(pin)}/unlink`, { reason });
}
