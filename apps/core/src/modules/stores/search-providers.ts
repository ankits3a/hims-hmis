import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { storesRequestLabel } from "@hmis/contracts";
import { items, orgDepartments, storeIndents, storesAssetUnitEvents, storesAssetUnits, storesGatePasses, storesTicketDetails } from "../../kernel/db/schema";
import { escapeLike } from "../../kernel/search/text";
import { STORES_GATEPASS_RAISE, STORES_MASTERS } from "./access";
import { STORES_ASSETS_READ } from "./assets";
import { searchStoresItems } from "./items";
import type { SearchHit } from "@hmis/contracts";
import type { SearchProvider, SearchProviderCtx, SearchProviderResult } from "../../kernel/search/types";

/**
 * #1154 (spec item 9, D5) — F8 FINDS STORES THINGS. Four providers on the 11h seam (`kernel/search/types.ts`), declared
 * on `storesManifest.search`: an item by name, code or other name; a request by its four digits (or its full number);
 * a gate pass by number ("0007", "GP-0007", the full number); an asset by its tag (full or the last four).
 *
 * A PERSON SEES ONLY WHAT THEY MAY OPEN. Each provider's `permission` is the hospital-scope grant the screen it opens
 * asks, so the fan-out skips it for anyone else before a query runs:
 *   - item → Setup's Items list (`/stores/setup?tab=items&q=<code>`), `stores.masters.manage`;
 *   - request → its timeline (`/stores/tickets/<id>`), `materials.stock.read`, which `timeline.ts` `mayRead` admits
 *     for every department (a department-scoped reader keeps their own shelf's list and the Now cards);
 *   - gate pass → Gate passes (`/stores/passes?pass=<id>`), `stores.gatepass.raise`;
 *   - asset → its passport (`/stores/asset?unit=<id>`), `stores.assets.read`, which sees every passport in full.
 *
 * Numbers are matched at their END (a `like '%digits'` on an indexed unique column over a small table): what people
 * type is the last four digits, the same fallback the porter's and the guard's screens take. Fewer than four digits
 * match nothing — "19" would name half the year. A query carrying a chip (`@patient:…`) is about something else and
 * returns nothing here. `total` is the capped row count of the same query that produced the hits.
 */

const CAP = 50;
const ist = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });

/** The digits a typed number ends in, once its words are taken off ("Request 0019", "GP-0007", "AST2611000001"). */
export function typedNumber(text: string, words: readonly string[]): string | null {
  let rest = text.trim().toLowerCase();
  for (const w of words) if (rest.startsWith(w)) { rest = rest.slice(w.length); break; }
  rest = rest.replace(/^[\s#:.-]+/, "");
  return /^\d{4,12}$/.test(rest) ? rest : null;
}

const REQUEST_WORDS = ["request no", "request", "req", "अनुरोध", "min"] as const;
const PASS_WORDS = ["gate pass", "pass", "mgp", "gp"] as const;
const TAG_WORDS = ["asset", "tag", "ast"] as const;

const unscoped = (ctx: SearchProviderCtx): boolean => ctx.query.chips.length === 0;

export const storesItemSearchProvider: SearchProvider = {
  key: "stores.item",
  entity: "stores_item",
  permission: STORES_MASTERS,
  async run(ctx): Promise<SearchProviderResult> {
    if (!unscoped(ctx)) return { hits: [], total: 0 };
    const rows = await searchStoresItems(ctx.db, ctx.query.text);
    const hits: SearchHit[] = rows.slice(0, ctx.limit).map((i) => ({
      entity: "stores_item", id: i.id, title: i.name,
      subtitle: [i.code, i.baseUom, i.categoryName].filter((x): x is string => x !== null && x !== "").join(" · "),
      href: `/stores/setup?tab=items&q=${encodeURIComponent(i.code)}`,
    }));
    return { hits, total: rows.length };
  },
};

export const storesRequestSearchProvider: SearchProvider = {
  key: "stores.request",
  entity: "stores_request",
  permission: "materials.stock.read",
  async run(ctx): Promise<SearchProviderResult> {
    const digits = unscoped(ctx) ? typedNumber(ctx.query.text, REQUEST_WORDS) : null;
    if (digits === null) return { hits: [], total: 0 };
    // Stores requests only: a pharmacy indent has no `stores_ticket_details` row.
    const rows = await ctx.db.select({ id: storeIndents.id, no: storeIndents.indentNo, at: storeIndents.requestedAt, dept: orgDepartments.name })
      .from(storeIndents)
      .innerJoin(storesTicketDetails, eq(storesTicketDetails.indentId, storeIndents.id))
      .leftJoin(orgDepartments, eq(orgDepartments.id, storesTicketDetails.departmentId))
      .where(sql`${storeIndents.indentNo} like ${`%${escapeLike(digits)}`}`)
      .orderBy(desc(storeIndents.requestedAt)).limit(CAP);
    const hits: SearchHit[] = rows.slice(0, ctx.limit).map((r) => ({
      entity: "stores_request", id: r.id, title: storesRequestLabel(r.no),
      subtitle: [r.dept, ist.format(r.at)].filter((x): x is string => x !== null).join(" · "),
      href: `/stores/tickets/${r.id}`,
    }));
    return { hits, total: rows.length };
  },
};

export const storesGatePassSearchProvider: SearchProvider = {
  key: "stores.gate_pass",
  entity: "gate_pass",
  permission: STORES_GATEPASS_RAISE,
  async run(ctx): Promise<SearchProviderResult> {
    const digits = unscoped(ctx) ? typedNumber(ctx.query.text, PASS_WORDS) : null;
    if (digits === null) return { hits: [], total: 0 };
    const rows = await ctx.db.select({ id: storesGatePasses.id, no: storesGatePasses.passNo, party: storesGatePasses.party, kind: storesGatePasses.kind, at: storesGatePasses.raisedAt })
      .from(storesGatePasses)
      .where(sql`${storesGatePasses.passNo} like ${`%${escapeLike(digits)}`}`)
      .orderBy(desc(storesGatePasses.raisedAt)).limit(CAP);
    const hits: SearchHit[] = rows.slice(0, ctx.limit).map((r) => ({
      entity: "gate_pass", id: r.id, title: `Gate pass ${r.no.slice(-4)}`,
      subtitle: [r.party, r.kind === "returnable" ? "comes back" : "goes out", ist.format(r.at)].join(" · "),
      href: `/stores/passes?pass=${r.id}`,
    }));
    return { hits, total: rows.length };
  },
};

export const storesAssetSearchProvider: SearchProvider = {
  key: "stores.asset",
  entity: "asset",
  permission: STORES_ASSETS_READ,
  async run(ctx): Promise<SearchProviderResult> {
    const digits = unscoped(ctx) ? typedNumber(ctx.query.text, TAG_WORDS) : null;
    if (digits === null) return { hits: [], total: 0 };
    // Every tag a unit has carried (its first and any retag): an old label still finds its unit, whose passport says so.
    const tagged = await ctx.db.select({ unitId: storesAssetUnitEvents.unitId, tagNo: sql<string>`${storesAssetUnitEvents.data}->>'tagNo'` })
      .from(storesAssetUnitEvents)
      .where(and(inArray(storesAssetUnitEvents.kind, ["tagged", "retagged"]), sql`${storesAssetUnitEvents.data}->>'tagNo' like ${`%${escapeLike(digits)}`}`))
      .orderBy(desc(storesAssetUnitEvents.occurredAt)).limit(CAP);
    const tagOf = new Map<string, string>();
    for (const r of tagged) if (!tagOf.has(r.unitId)) tagOf.set(r.unitId, r.tagNo);
    const ids = [...tagOf.keys()];
    if (ids.length === 0) return { hits: [], total: 0 };
    const names = new Map((await ctx.db.select({ id: storesAssetUnits.id, name: items.name }).from(storesAssetUnits)
      .innerJoin(items, eq(items.id, storesAssetUnits.itemId)).where(inArray(storesAssetUnits.id, ids))).map((r) => [r.id, r.name]));
    const hits: SearchHit[] = ids.slice(0, ctx.limit).map((id) => ({
      entity: "asset", id, title: names.get(id) ?? tagOf.get(id)!, subtitle: tagOf.get(id)!, href: `/stores/asset?unit=${id}`,
    }));
    return { hits, total: ids.length };
  },
};

export const STORES_SEARCH_PROVIDERS: readonly SearchProvider[] = [
  storesItemSearchProvider, storesRequestSearchProvider, storesGatePassSearchProvider, storesAssetSearchProvider,
];
