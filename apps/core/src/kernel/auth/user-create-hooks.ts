import type { Actor } from "@hmis/contracts";
import type { Tx } from "../db/client";

/**
 * #1178 HR-0 — "WAITING FOR A LOGIN": the administrator creates a login FOR an HR staff record.
 *
 * The kernel must not import a module, so the staff record reaches `POST /admin/users` through this
 * seam: the hr module registers one hook when it starts (`HrModule.onModuleInit`), and
 * `UsersAdminController.create` calls it when the body carries `hrStaffId` — `prepare` BEFORE the
 * login is made (the record's staff code becomes the login's; a record already linked, unknown or
 * left is refused) and `link` AFTER, in the SAME transaction, so a login is never made half-linked.
 * With no hook registered (an app without the hr module), `hrStaffId` is refused.
 */
export type UserCreateHook = {
  prepare(tx: Tx, hrStaffId: string): Promise<{ staffCode: string }>;
  link(tx: Tx, actor: Actor, hrStaffId: string, userId: string): Promise<void>;
};

export type UserCreateHookRefusal = "not_found" | "already_linked" | "left" | "staff_code_taken";

/** A refusal the hook raises: the controller answers 404 for `not_found`, 409 for the rest. */
export class UserCreateHookError extends Error {
  constructor(readonly code: UserCreateHookRefusal) { super(code); }
}

let hook: UserCreateHook | null = null;

/** Registers THE hook (one; a second registration replaces the first). Returns the undo, for tests. */
export function registerUserCreateHook(h: UserCreateHook): () => void {
  hook = h;
  return () => { if (hook === h) hook = null; };
}

export function userCreateHook(): UserCreateHook | null {
  return hook;
}
