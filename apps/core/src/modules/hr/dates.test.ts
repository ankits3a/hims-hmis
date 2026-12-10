import { addMonths, defaultProbationEnd, istDate, normaliseMobile, statusWord } from "./dates";

describe("hr dates (#1178)", () => {
  it("the status word: an active record reads Joining before its joining date and Active from it; notice and left read as they are", () => {
    expect(statusWord("active", "2030-03-10", "2030-03-09")).toBe("joining");
    expect(statusWord("active", "2030-03-10", "2030-03-10")).toBe("active");
    expect(statusWord("on_notice", "2030-03-10", "2030-03-09")).toBe("on_notice");
    expect(statusWord("left", "2020-01-01", "2030-01-01")).toBe("left");
  });

  it("calendar months clamp to the month's end", () => {
    expect(addMonths("2030-08-31", 6)).toBe("2031-02-28");
    expect(addMonths("2031-08-31", 6)).toBe("2032-02-29");
    expect(addMonths("2030-01-15", 12)).toBe("2031-01-15");
  });

  it("default probation: permanent six months; fixed term three only on a contract of a year or more; others none", () => {
    expect(defaultProbationEnd("permanent", "2030-01-15", null)).toBe("2030-07-15");
    expect(defaultProbationEnd("fixed_term", "2030-01-15", "2031-01-15")).toBe("2030-04-15");
    expect(defaultProbationEnd("fixed_term", "2030-01-15", "2031-01-14")).toBeNull();
    expect(defaultProbationEnd("fixed_term", "2030-01-15", null)).toBeNull();
    for (const t of ["resident", "intern", "guest_consultant", "outsourced", "to_confirm"] as const) expect(defaultProbationEnd(t, "2030-01-15", null)).toBeNull();
  });

  it("the IST date turns at 18:30 UTC", () => {
    expect(istDate(new Date("2030-05-01T18:29:59Z"))).toBe("2030-05-01");
    expect(istDate(new Date("2030-05-01T18:30:00Z"))).toBe("2030-05-02");
  });

  it("a mobile keeps its last ten digits or is refused", () => {
    expect(normaliseMobile("+91 98765-43210")).toBe("9876543210");
    expect(normaliseMobile("09876543210")).toBe("9876543210");
    expect(normaliseMobile("12345")).toBeNull();
    expect(normaliseMobile("5876543210")).toBeNull();
  });
});
