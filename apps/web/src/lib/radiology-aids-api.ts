import { api } from "./api";

/**
 * #1108 — what one person has hidden for themselves (`radiology-me.controller.ts`, any signed-in user, no
 * permission). Only the protocol suggestion and the follow-up reminder can be hidden; the department's
 * switch wins (`department: false` ⇒ never visible, whatever I chose).
 */
export const PERSONAL_AIDS = ["protocol_suggestion", "followup_prompt"] as const;
export type PersonalAid = (typeof PERSONAL_AIDS)[number];
export type WirePersonalAid = { aid: PersonalAid; department: boolean; hiddenForMe: boolean; visible: boolean };
/** `room.ts` `RoomView.protocol.suggestion` — where the suggestion stands for this viewer. */
export type AidState = "on" | "off_department" | "hidden_for_me";

export const MY_AIDS_KEY = ["radiology", "me", "aids"] as const;
export const fetchMyAids = () => api<{ aids: WirePersonalAid[] }>("GET", "/radiology/me/aids");
export const setMyAid = (aid: PersonalAid, hidden: boolean) =>
  api<{ aid: PersonalAid; hidden: boolean; changed: boolean }>("PUT", `/radiology/me/aids/${aid}`, { hidden });
