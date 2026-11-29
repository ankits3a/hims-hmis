import { BillingError } from "./errors";
import type { Tx } from "../../kernel/db/client";

/**
 * SPEC #1073 D7 — A DRAWER IS NOT COUNTED WHILE MONEY TAKEN AT IT IS STILL WAITING.
 *
 * The pharmacy shows a UPI QR for a bill and records a PENDING payment: the patient may be paying it into the
 * hospital's UPI id that minute, and the cashier confirms it on the bill with the UPI reference. Closing the
 * drawer then would end the shift with a payment nobody has answered. Billing cannot read the pharmacy (the
 * pharmacy depends on billing), so the seam points the other way, as `registerFeeStatusHook` does: a module
 * registers a guard here, and `beginClose` asks every guard, inside its own transaction, before the count.
 *
 * A guard answers `null` (nothing held) or the sentence the cashier reads; the first sentence refuses the close
 * as `drawer_close_held`. A guard NEVER sees or returns an amount of cash — the close is a blind count (ruling
 * 0014), and a refusal that named one would hand the cashier the answer. Keyed and idempotent under
 * re-registration, for a second Nest testing module in one process.
 */
export type DrawerCloseGuard = (tx: Tx, drawer: { sessionId: string; cashierUserId: string }, now: Date) => Promise<string | null>;

const guards = new Map<string, DrawerCloseGuard>();

export function registerDrawerCloseGuard(key: string, guard: DrawerCloseGuard): () => void {
  guards.set(key, guard);
  return () => {
    if (guards.get(key) === guard) guards.delete(key);
  };
}

/** Called by `beginClose`: the first guard that holds the drawer refuses the close. */
export async function refuseCloseWhileHeld(tx: Tx, drawer: { sessionId: string; cashierUserId: string }, now: Date): Promise<void> {
  for (const [key, guard] of guards) {
    const why = await guard(tx, drawer, now);
    if (why !== null) throw new BillingError("drawer_close_held", why, { heldBy: key });
  }
}
