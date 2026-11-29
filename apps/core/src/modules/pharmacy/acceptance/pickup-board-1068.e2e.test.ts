import { Test } from "@nestjs/testing";
import { INestApplication, RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, PATH_METADATA } from "@nestjs/common/constants";
import { ModulesContainer } from "@nestjs/core";
import request from "supertest";
import { pickupBoardSchema } from "@hmis/contracts";
import { AppModule } from "../../../app.module";
import { configureApp } from "../../../app.bootstrap";
import { IS_PUBLIC, PERMISSION_KEY } from "../../../kernel/auth/decorators";
import { createRole, grantPermissionToRole, syncPermissions } from "../../../kernel/auth/permissions";
import { requireEnv } from "../../../kernel/config";
import { ModuleRegistry } from "../../../kernel/modules/loader";
import { ALL_MANIFESTS } from "../../../kernel/modules/manifests";
import { ROLE_MODEL } from "../../../../scripts/seed-roles";
import { setupTestDb, truncateAll } from "../../../../test/helpers/db";
import { mkUser } from "../../../../test/helpers/opd";
import type { NestExpressApplication } from "@nestjs/platform-express";
import type { PermissionRequirement } from "../../../kernel/auth/decorators";
import type { Db } from "../../../kernel/db/client";

/**
 * ACCEPTANCE — issue #1068, spec docs/specs/1068-pharmacy-pickup-board.md (owner APPROVED 2026-11-29): D5, over HTTP
 * and over the routing metadata Nest itself routes from. The kiosk `display` role holds what the SEEDED role model
 * grants it (`scripts/seed-roles.ts`), so a grant missing there reddens this file rather than a test grant hiding it.
 */
describe("spec #1068 D5 — who may read the pickup board (acceptance)", () => {
  let app: INestApplication;
  let db: Db;
  let teardown: () => Promise<void>;
  const registry = new ModuleRegistry();
  for (const m of ALL_MANIFESTS) registry.install(m);
  const grantsOf = (roleKey: string): string[] => ROLE_MODEL.filter((r) => r.roleKey === roleKey).flatMap((r) => r.permissions);

  async function roleWith(roleKey: string, permissions: readonly string[]): Promise<void> {
    await createRole(db, roleKey, roleKey);
    for (const p of permissions) await grantPermissionToRole(db, registry, roleKey, p);
  }

  beforeAll(async () => {
    ({ db, teardown } = await setupTestDb());
    const workerUrl = new URL(requireEnv("TEST_DATABASE_URL"));
    workerUrl.pathname = `${workerUrl.pathname}_${process.env.JEST_WORKER_ID ?? "1"}`;
    process.env.DATABASE_URL = workerUrl.toString();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    configureApp(app as NestExpressApplication);
    await app.init();
  }, 120_000);
  afterAll(async () => { await app.close(); await teardown(); });

  beforeEach(async () => {
    await truncateAll(db);
    await syncPermissions(db, registry);
  });

  const get = (path: string, token: string): request.Test =>
    request(app.getHttpServer()).get(path).set("Authorization", `Bearer ${token}`);

  it("spec #1068 D5: without pharmacy.display.read the read is refused; the display role can read no other pharmacy route", async () => {
    // The kiosk account, exactly as seeded, reads the board, and the answer is the strict wire.
    await roleWith("display", grantsOf("display"));
    const tv = await mkUser(db, "tv_pharmacy", ["display"]);
    const ok = await get("/pharmacy/display", tv.token).expect(200);
    expect(pickupBoardSchema.parse(ok.body)).toEqual(ok.body);

    // Refused: the pharmacist (every pharmacy grant the model gives the counter), a kiosk with only the OPD and
    // imaging boards, and a login with no role.
    await roleWith("pharmacy", grantsOf("pharmacy").filter((p) => registry.allPermissions().includes(p)));
    const pharmacist = await mkUser(db, "ph_board", ["pharmacy"]);
    await get("/pharmacy/display", pharmacist.token).expect(403);
    await roleWith("display_other_boards", grantsOf("display").filter((p) => p !== "pharmacy.display.read"));
    const otherTv = await mkUser(db, "tv_other", ["display_other_boards"]);
    await get("/pharmacy/display", otherTv.token).expect(403);
    const nobody = await mkUser(db, "nobody_board", []);
    await get("/pharmacy/display", nobody.token).expect(403);

    // Every other pharmacy route, from the metadata Nest routes by. A route behind a permission must not name one the
    // display role holds; a route with no decorator checks in its handler, so the TV asks it over HTTP and is refused.
    type Route = { verb: string; path: string; requirement: PermissionRequirement | undefined; isPublic: boolean };
    const routes: Route[] = [];
    for (const mod of app.get(ModulesContainer).values()) {
      for (const wrapper of mod.controllers.values()) {
        const controller = wrapper.metatype as (new (...args: never[]) => object) | null;
        if (controller === null || controller === undefined) continue;
        const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? "").replace(/^\/+|\/+$/g, "");
        if (base !== "pharmacy" && !base.startsWith("pharmacy/")) continue;
        const proto = controller.prototype as Record<string, unknown>;
        for (const name of Object.getOwnPropertyNames(proto)) {
          const handler = proto[name];
          if (name === "constructor" || typeof handler !== "function") continue;
          const verb = Reflect.getMetadata(METHOD_METADATA, handler) as number | undefined;
          if (verb === undefined) continue;
          const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? "").replace(/^\/+|\/+$/g, "");
          routes.push({
            verb: RequestMethod[verb]!, path: `/${base}${sub === "" ? "" : `/${sub}`}`,
            requirement: (Reflect.getMetadata(PERMISSION_KEY, handler) ?? Reflect.getMetadata(PERMISSION_KEY, controller)) as PermissionRequirement | undefined,
            isPublic: Reflect.getMetadata(IS_PUBLIC, handler) === true || Reflect.getMetadata(IS_PUBLIC, controller) === true,
          });
        }
      }
    }
    const name = (r: Route): string => `${r.verb} ${r.path}`;
    // Census first: the scan really found the pharmacy's routes, the board among them, and none is public.
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.find((r) => name(r) === "GET /pharmacy/display")?.requirement?.permission).toBe("pharmacy.display.read");
    expect(routes.filter((r) => r.isPublic).map(name)).toEqual([]);
    const held = new Set(grantsOf("display"));
    const decorated = routes.filter((r) => r.requirement !== undefined);
    expect(decorated.filter((r) => [r.requirement!.permission, ...(r.requirement!.alsoAdmits ?? [])].some((p) => held.has(p))).map(name))
      .toEqual(["GET /pharmacy/display"]);
    const inHandler = routes.filter((r) => r.requirement === undefined);
    expect(inHandler.length).toBeGreaterThan(0);
    // GAP-CLOSURE B2 — the office's "needs you today" answers every signed-in person with only the sides they hold
    // (`office-needs.ts`), by design; the TV holds none, so it is told nothing.
    const byDesign: Record<string, (body: unknown) => void> = {
      "GET /pharmacy/office/needs": (body) => expect(body).toMatchObject({ rows: [], sides: [], money: null }),
    };
    const answered: string[] = [];
    for (const r of inHandler) {
      const path = r.path.replace(/:[A-Za-z]+/g, "01HZZZZZZZZZZZZZZZZZZZZZZZ");
      const res = await request(app.getHttpServer())[r.verb.toLowerCase() as "get"](path).set("Authorization", `Bearer ${tv.token}`).send({});
      if (res.status >= 400) continue;
      const empty = byDesign[name(r)];
      if (empty === undefined) answered.push(`${name(r)} ${String(res.status)}`);
      else empty(res.body);
    }
    expect(answered).toEqual([]);
    // And the counter's own list, behind its permission: refused.
    await get("/pharmacy/queue", tv.token).expect(403);
  });
});
