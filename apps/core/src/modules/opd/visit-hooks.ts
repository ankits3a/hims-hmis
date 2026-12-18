import type { Tx } from "../../kernel/db/client";

/**
 * MEDICAL CAMPS #1156 (spec D7) — "every message stops once the patient visits". A module that queued messages
 * meant to bring a patient in registers here, and `openVisitCore` calls each hook INSIDE the transaction that
 * opens the visit, so the visit and the cancellation commit together. The billing fee-status hook is the
 * precedent (`registerFeeStatusHook`). A hook must be cheap and must not throw for an unrelated patient.
 */
export type VisitOpenedFact = { patientId: string; chainIds: string[]; encounterId: string; openedAt: Date };
export type VisitOpenedHook = (tx: Tx, fact: VisitOpenedFact) => Promise<void>;

const HOOKS = new Map<string, VisitOpenedHook>();

/** Registers (or replaces) the hook under its key; returns the unregister. Idempotent per key. */
export function registerVisitOpenedHook(key: string, hook: VisitOpenedHook): () => void {
  HOOKS.set(key, hook);
  return () => { if (HOOKS.get(key) === hook) HOOKS.delete(key); };
}

export async function runVisitOpenedHooks(tx: Tx, fact: VisitOpenedFact): Promise<void> {
  for (const hook of HOOKS.values()) await hook(tx, fact);
}
