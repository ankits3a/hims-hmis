import { eq } from "drizzle-orm";
import { setupTestDb, truncateAll } from "../../../test/helpers/db";
import { mkUser } from "../../../test/helpers/opd";
import { events, imagingPersonalAids } from "../../kernel/db/schema";
import { withTx } from "../../kernel/db/client";
import { IS_PUBLIC, PERMISSION_KEY } from "../../kernel/auth/decorators";
import { aidState, personalAids, setPersonalAid } from "./aids";
import { RadiologyMeController } from "./radiology-me.controller";
import type { Db } from "../../kernel/db/client";

/**
 * #1108 — the personal aids beside their acceptance checks (`acceptance/imaging-switches-1108.test.ts`):
 * the routes are any signed-in person's (no permission, not public), a system actor has no "me", and a show
 * of an aid never hidden changes nothing and writes nothing.
 */
describe("personal aids (#1108)", () => {
  it("both /radiology/me routes declare no permission and are not public: the AuthGuard's session is the gate", () => {
    for (const handler of [RadiologyMeController.prototype.aids, RadiologyMeController.prototype.setAid]) {
      expect(Reflect.getMetadata(PERMISSION_KEY, handler)).toBeUndefined();
      expect(Reflect.getMetadata(IS_PUBLIC, handler)).toBeUndefined();
    }
    expect(Reflect.getMetadata(PERMISSION_KEY, RadiologyMeController)).toBeUndefined();
    expect(Reflect.getMetadata(IS_PUBLIC, RadiologyMeController)).toBeUndefined();
  });

  describe("with a database", () => {
    let db: Db;
    let teardown: () => Promise<void>;
    beforeAll(async () => { ({ db, teardown } = await setupTestDb()); });
    afterAll(async () => { await teardown(); });
    beforeEach(async () => { await truncateAll(db); });

    it("a system actor cannot hide an aid, and sees every aid the department has on", async () => {
      const system = { type: "system" as const, id: "radiology-automation" };
      await expect(withTx(db, (tx) => setPersonalAid(tx, system, { aid: "followup_prompt", hidden: true })))
        .rejects.toMatchObject({ code: "user_actor_required" });
      expect(await aidState(db, system, "followup_prompt")).toBe("on");
      expect((await personalAids(db, system)).aids.map((a) => a.visible)).toEqual([true, true]);
    });

    it("showing an aid that was never hidden changes nothing and writes nothing; hide then show leaves no row", async () => {
      const { actor } = await mkUser(db, "dr.solo", ["doctor"]);
      expect(await withTx(db, (tx) => setPersonalAid(tx, actor, { aid: "followup_prompt", hidden: false })))
        .toEqual({ aid: "followup_prompt", hidden: false, changed: false });
      expect(await db.select().from(events).where(eq(events.name, "imaging.personal_aid_switched"))).toHaveLength(0);

      await withTx(db, (tx) => setPersonalAid(tx, actor, { aid: "followup_prompt", hidden: true }));
      await withTx(db, (tx) => setPersonalAid(tx, actor, { aid: "followup_prompt", hidden: false }));
      expect(await db.select().from(imagingPersonalAids)).toHaveLength(0);
      expect((await db.select().from(events).where(eq(events.name, "imaging.personal_aid_switched"))).map((e) => e.payload))
        .toEqual([{ aid: "followup_prompt", hidden: true }, { aid: "followup_prompt", hidden: false }]);
    });
  });
});
