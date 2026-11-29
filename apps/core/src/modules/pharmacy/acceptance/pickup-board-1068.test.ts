import { z } from "zod";
import { pickupBoardSchema } from "@hmis/contracts";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { openSessionFor } from "../../../../test/helpers/billing";
import { MON, MON2, MON3, issueRx, line, seedPharmacyBase, stockIn } from "../../../../test/helpers/pharmacy";
import { mkPatient, testCfg } from "../../../../test/helpers/opd";
import { billDispense, previewDispenseBill } from "../bill";
import { claimDispense, findAtCounter } from "../claim";
import { pickupBoard } from "../display";
import { handOverDispense } from "../handover";
import { enterPaperPrescription } from "../paper-rx";
import { pickDispense } from "../pick";
import { cancelDispense, verifyDispense } from "../verify";
import type { Actor } from "@hmis/contracts";
import type { PharmacyFixture } from "../../../../test/helpers/pharmacy";
import type { Db } from "../../../kernel/db/client";
import type { DocumentStore } from "../../../kernel/documents/store";

/**
 * ACCEPTANCE — issue #1068, spec docs/specs/1068-pharmacy-pickup-board.md (owner APPROVED 2026-11-29).
 * The waiting-area TV: tokens being prepared and ready for pickup, no names or medicines. D5 (who may read it) is
 * `pickup-board-1068-http.test.ts`; D6 and D7 (voice, offline) are `apps/web/src/screens/acceptance/pickup-board-1068.test.tsx`.
 * Every step passes its time; the board reads the IST day of the `now` it is given.
 */
const docs: DocumentStore = { put: async () => {}, get: async () => Buffer.alloc(0), remove: async () => {} };

describe("the pharmacy pickup board (spec #1068)", () => {
  let db: Db;
  let teardown: () => Promise<void>;
  let fx: PharmacyFixture;
  let A: Actor;

  beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
  afterAll(async () => teardown());
  beforeEach(async () => {
    await truncateAll(db);
    fx = await seedPharmacyBase(db);
    A = fx.pharmacist.actor;
    await openSessionFor(db, { id: fx.pharmacist.id }, 0);
    await stockIn(db, fx, { itemId: fx.item.crocin, batchNo: "CR-1", qtyBase: 200, expiryDate: "2027-12-31", mrpPaise: 12000 });
  });
  afterEach(() => { fx.unregister(); });

  const crocin = () => line({ drug: "Crocin 500", medicineId: fx.med.crocin });

  /** The doctor's e-prescription for today's visit, found at the counter by its QR (queued, not yet claimed). */
  async function queued(patientId?: string): Promise<{ id: string; tokenNo: number }> {
    const { issued, tokenNo } = await issueRx(db, fx, [crocin()], { at: MON, ...(patientId === undefined ? {} : { patientId }) });
    if (tokenNo === null) throw new Error("the visit has no token");
    const found = await findAtCounter(db, testCfg, A, issued.qrPayload, MON2);
    if (found.kind !== "dispense") throw new Error("no dispense");
    return { id: found.dispense.id, tokenNo };
  }
  const claim = (id: string) => claimDispense(db, A, { dispenseId: id, door: "rx_qr" }, MON2);
  const verify = (id: string) => verifyDispense(db, A, fx.decls, id, { lines: [{ lineIdx: 0, qtyBase: 10 }] }, MON2);
  const pick = (id: string) => pickDispense(db, A, fx.decls, id, {}, MON2);
  async function pay(id: string): Promise<void> {
    const p = await previewDispenseBill(db, A, id, MON3, { tender: "cash" });
    await billDispense(db, A, id, { tenders: [{ mode: "cash", amountPaise: p.byTender.cash.netPayablePaise }] }, MON3);
  }
  const tokens = (c: { tokens: { token: string }[] }) => c.tokens.map((t) => t.token);

  it("spec #1068 D1: a claimed ticket appears under Being prepared with its OPD token on the next poll; after the pick it is under Ready", async () => {
    const t = await queued();
    // A queued ticket is not on the board: the queue carries untouched tickets for days.
    expect(await pickupBoard(db, MON2)).toMatchObject({ preparing: { tokens: [], more: 0 }, ready: { tokens: [], more: 0 } });

    await claim(t.id);
    const claimed = await pickupBoard(db, MON2);
    expect(claimed.preparing.tokens).toEqual([{ token: String(t.tokenNo), source: "opd_token", balance: false }]);
    expect(claimed.ready.tokens).toEqual([]);

    await verify(t.id);
    expect(tokens((await pickupBoard(db, MON2)).preparing)).toEqual([String(t.tokenNo)]);

    await pick(t.id);
    const picked = await pickupBoard(db, MON2);
    expect(picked.preparing.tokens).toEqual([]);
    expect(picked.ready.tokens).toEqual([{ token: String(t.tokenNo), source: "opd_token", balance: false }]);

    await pay(t.id);
    expect(tokens((await pickupBoard(db, MON3)).ready)).toEqual([String(t.tokenNo)]);
  });

  it("spec #1068 D2: hand-over or cancel removes the token", async () => {
    const handed = await queued();
    const other = await mkPatient(db, fx.clerk.actor, { name: "Kamla Bai", phone: "9123456780", ageYears: 61 });
    const cancelled = await queued(other.id);
    expect(handed.tokenNo).not.toBe(cancelled.tokenNo);
    await claim(handed.id);
    await claim(cancelled.id);
    expect(tokens((await pickupBoard(db, MON2)).preparing).sort()).toEqual([String(handed.tokenNo), String(cancelled.tokenNo)].sort());

    await verify(handed.id);
    await pick(handed.id);
    await pay(handed.id);
    await handOverDispense(db, A, fx.decls, handed.id, {}, MON3);
    await cancelDispense(db, A, fx.decls, cancelled.id, "the patient left", MON3);

    const board = await pickupBoard(db, MON3);
    expect(board.preparing).toEqual({ tokens: [], more: 0 });
    expect(board.ready).toEqual({ tokens: [], more: 0 });
  });

  it("spec #1068 D3: the board's response schema has no patient, medicine or money field", async () => {
    // The schema, every key at every depth, is exactly this census: a field added to the wire reddens it.
    const keysOf = (s: z.ZodType): string[] => {
      if (s instanceof z.ZodObject) return Object.entries(s.shape as Record<string, z.ZodType>).flatMap(([k, v]) => [k, ...keysOf(v)]);
      if (s instanceof z.ZodArray) return keysOf(s.element as z.ZodType);
      return [];
    };
    const keys = [...new Set(keysOf(pickupBoardSchema))].sort();
    expect(keys).toEqual(["balance", "day", "more", "preparing", "ready", "source", "token", "tokens"]);
    expect(keys.filter((k) => /patient|name|uhid|phone|alias|medicine|drug|item|line|amount|paise|price|money|total|invoice|bill/i.test(k))).toEqual([]);

    // A real answer for a named patient with a phone, a UHID and a medicine parses STRICTLY (no extra key) and says none of them.
    const t = await queued();
    await claim(t.id);
    const board = await pickupBoard(db, MON2);
    expect(pickupBoardSchema.parse(board)).toEqual(board); // a strict object: an extra key throws
    expect(board.preparing.tokens).toHaveLength(1);
    const wire = JSON.stringify(board);
    for (const secret of ["Asha", fx.patient.uhid, fx.patient.id, "9876543210", "Crocin", t.id]) expect(wire).not.toContain(secret);
  });

  it("spec #1068 D4: a paper-prescription ticket with no token today shows the last 4 digits of its P-number", async () => {
    const walkIn = await mkPatient(db, fx.clerk.actor, { name: "Ram Prasad", phone: "9000000001", ageYears: 58 });
    const paper = await enterPaperPrescription(db, testCfg, docs, A, {
      patientId: walkIn.id, doctorId: fx.doctor.doctorId, rxDate: "2026-08-17",
      photo: { mimeType: "image/jpeg", bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]) }, lines: [{ itemId: fx.item.crocin, qtyBase: 10 }],
    }, MON2);
    expect(paper.dispenseNo).toMatch(/^P\d+$/);
    const lastFour = paper.dispenseNo!.slice(-4);

    const board = await pickupBoard(db, MON2);
    expect(board.preparing.tokens).toEqual([{ token: lastFour, source: "dispense_no", balance: false }]);
    expect(JSON.stringify(board)).not.toContain(paper.dispenseNo!);
  });
});
