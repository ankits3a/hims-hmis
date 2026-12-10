import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { istDayWindow } from "../../kernel/approvals/cumulative";
import { items, storeIndentLines, storesCustodyHandoffs, users } from "../../kernel/db/schema";
import { sellableBatchesByItem } from "../materials";
import { CARRIER_KINDS, chainsOf } from "./chain";
import { StoresError } from "./errors";
import { getTicket, keepsStore, requireTicketRow, storesStoreRow } from "./tickets";
import type { WirePickList, WirePorterDone, WirePorterDoneHow } from "@hmis/contracts";
import type { Actor } from "@hmis/contracts";
import type { Db, Tx } from "../../kernel/db/client";

/**
 * #1154 (phase 2, slice R7) — THE STORE FLOOR'S TWO READS. Reads only: the acts stay the S2a/S2b intents (claim, issue,
 * take, hand over, bring back), with their own grants and audit rows.
 *
 * `pickList`: the pick drawer's lines for one request, read at its supplying store — what can go now and from which
 * batches. "Available" is materials' own (`sellableBatchesByItem`: on hand less reserved and frozen, never expired or
 * recalled), in FEFO order, which is the order `issueIndent` takes them when no batch is named. Gated as the claim is:
 * only a keeper of the supplying store (`keepsStore`; the night store's keepers by `stores.nightstore.issue`).
 *
 * `porterDoneToday`: the requests that left the reader's hands since midnight IST, and how, read off the append-only
 * custody chain (`chain.ts`) and the receipt. The reader's own legs only, as `myCustody` reads "In my hands".
 */
export async function pickList(db: Db | Tx, actor: Actor, indentId: string, now: Date = new Date()): Promise<WirePickList> {
  const t = await requireTicketRow(db, indentId);
  const source = await storesStoreRow(db, t.indent.toResourceId);
  if (!(await keepsStore(db, actor, source))) throw new StoresError("not_permitted", `only ${source.name}'s keepers pick its requests`, { storeId: source.id });
  const lines = await db.select({ lineIdx: storeIndentLines.lineIdx, itemId: storeIndentLines.itemId, itemCode: items.code })
    .from(storeIndentLines).innerJoin(items, eq(items.id, storeIndentLines.itemId))
    .where(eq(storeIndentLines.indentId, indentId)).orderBy(asc(storeIndentLines.lineIdx));
  const batches = await sellableBatchesByItem(db, source.id, lines.map((l) => l.itemId), now);
  return {
    indentId,
    store: { id: source.id, code: source.code, name: source.name },
    lines: lines.map((l) => {
      const list = batches.get(l.itemId) ?? [];
      return {
        lineIdx: l.lineIdx, itemId: l.itemId, itemCode: l.itemCode,
        available: list.reduce((a, b) => a + b.available, 0),
        batches: list.slice(0, 3).map((b) => ({ batchNo: b.batchNo, expiryDate: b.expiryDate, available: b.available })),
        batchCount: list.length,
      };
    }),
  };
}

const DONE_LIMIT = 50;

export async function porterDoneToday(db: Db, actor: Actor, now: Date = new Date()): Promise<WirePorterDone[]> {
  if (actor.type !== "user") return [];
  const { start } = istDayWindow(now);
  // A bag taken last evening and received this morning is done today: look back one more day for the leg.
  const legs = await db.selectDistinct({ indentId: storesCustodyHandoffs.indentId }).from(storesCustodyHandoffs)
    .where(and(eq(storesCustodyHandoffs.toUserId, actor.id), gte(storesCustodyHandoffs.occurredAt, new Date(start.getTime() - 86_400_000))));
  const chains = await chainsOf(db, legs.map((l) => l.indentId));
  const found: { indentId: string; how: WirePorterDoneHow; by: string | null; at: Date; since: Date }[] = [];
  for (const [indentId, chain] of chains) {
    const mine = chain.handoffs.filter((h) => h.toUserId === actor.id && CARRIER_KINDS.includes(h.kind)).at(-1);
    if (mine === undefined) continue;
    const next = chain.handoffs[chain.handoffs.indexOf(mine) + 1];
    let done: { how: WirePorterDoneHow; by: string | null; at: Date } | null = null;
    if (next !== undefined) {
      const how: WirePorterDoneHow = next.kind === "return_accepted" ? "brought_back" : next.kind === "take_over" ? "taken_over" : "handed_on";
      done = { how, by: next.toUserId, at: next.occurredAt };
    } else if (chain.delivery.length > 0) {
      done = { how: "delivered", by: chain.delivery[0]!.receivedBy, at: chain.delivery[0]!.receivedAt };
    }
    if (done === null || done.at.getTime() < start.getTime()) continue;
    found.push({ indentId, ...done, since: mine.occurredAt });
  }
  found.sort((a, b) => b.at.getTime() - a.at.getTime());
  const shown = found.slice(0, DONE_LIMIT);
  const ids = [...new Set(shown.map((f) => f.by).filter((x): x is string => x !== null))];
  const names = new Map((ids.length === 0 ? [] : await db.select({ id: users.id, n: users.fullName }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.n]));
  const out: WirePorterDone[] = [];
  for (const f of shown) {
    const t = await getTicket(db, f.indentId, now);
    if (t === undefined) continue;
    out.push({
      ticket: { id: t.id, indentNo: t.indentNo },
      from: { id: t.source.id, name: t.source.name },
      to: { id: t.shelf.id, name: t.shelf.name },
      items: t.lines.length,
      how: f.how,
      by: f.by === null ? null : { id: f.by, name: names.get(f.by) ?? f.by },
      at: f.at.toISOString(),
      minutes: Math.max(0, Math.round((f.at.getTime() - f.since.getTime()) / 60_000)),
    });
  }
  return out;
}
