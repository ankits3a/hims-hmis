import { proposeFrom } from "./import";
import type { ImportLogin, ImportMachine } from "./import";

const login = (id: string, over: Partial<ImportLogin> = {}): ImportLogin =>
  ({ id, fullName: `Login ${id}`, staffCode: `EMP-${id}`, phone: null, createdAt: new Date("2030-02-01T10:00:00Z"), ...over });
const machine = (pin: string, over: Partial<ImportMachine> = {}): ImportMachine =>
  ({ pin, name: `Machine ${pin}`, dept: null, mobile: null, joiningDate: null, userId: null, ...over });
const none = { userIds: new Set<string>(), pins: new Set<string>() };

describe("import pairing (#1178)", () => {
  it("a login and its linked pin are one row; a machine-only person is M-<pin>; a pin linked to a login not offered stands alone", () => {
    const out = proposeFrom(
      [login("a", { phone: "+91 9822200001" }), login("c")],
      [machine("801", { userId: "a", dept: "General Medicine", joiningDate: "2019-04-01" }), machine("802", { dept: " general medicine ", mobile: "9822200002" }), machine("803", { userId: "gone" })],
      [{ id: "d1", name: "General Medicine" }], none, "2030-06-01",
    );
    expect(out.pairs).toBe(1);
    expect(out.proposed).toEqual([
      expect.objectContaining({ userId: "a", pin: "801", staffCode: "EMP-a", mobile: "9822200001", departmentId: "d1", joiningDate: "2019-04-01", employmentType: "to_confirm" }),
      expect.objectContaining({ userId: "c", pin: null, departmentId: null, joiningDate: "2030-02-01" }),
      expect.objectContaining({ userId: null, pin: "802", staffCode: "M-802", mobile: "9822200002", departmentId: "d1", joiningDate: "2030-06-01" }),
      expect.objectContaining({ userId: null, pin: "803", staffCode: "M-803" }),
    ]);
  });

  it("anyone already in HR, by login or by pin, is skipped and counted", () => {
    const out = proposeFrom([login("a"), login("b")], [machine("801", { userId: "b" }), machine("802")], [],
      { userIds: new Set(["a"]), pins: new Set(["801", "802"]) }, "2030-06-01");
    expect(out.proposed).toEqual([]);
    expect(out.alreadyInHr).toBe(3);
  });
});
