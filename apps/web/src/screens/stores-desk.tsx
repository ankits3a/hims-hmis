import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { heldAnywhere, useAuth } from "../lib/auth";
import { STORES_MASTERS, storesRoleLinks } from "../lib/stores-links";
import type { StoresRoleLink } from "../lib/stores-links";
import { myShelves } from "../lib/stores-api";
import "./stores.css";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresTitleRow } from "../components/stores/stores-guide";

// #1154 (R8): Setup is its own screen now (`stores-setup.tsx`); the router still imports it from here.
export { StoresSetup } from "./stores-setup";

/**
 * STORES S1 (#1111) — `/stores` for whoever has no Today (R2): each person's own Stores screens, or a department's
 * shelves (the phone shelf is one tap away), or "No permission". #1154 (R1) moved the masters' six tabs to Setup
 * (`/stores/setup`); R8 rebuilt Setup in the Users screen's pattern (`stores-setup.tsx`).
 */
const MASTERS = STORES_MASTERS;

const frame: React.CSSProperties = { padding: "16px clamp(16px, 3vw, 24px)", display: "flex", flexDirection: "column", gap: 12, maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box" };

/** `/stores` — the Stores home: the materials head's and the storekeeper's own screens; a department's shelves. */
export const StoresDesk = withStoresDock(function StoresDesk(): React.ReactElement {
  const { t } = useTranslation();
  const { can } = useAuth();
  if (!can(MASTERS)) return <MyShelves />;
  return (
    <div data-testid="stores-desk" className="stores-ui" style={frame}>
      <StoresTitleRow screen="home"><h1 style={{ margin: 0, fontSize: 20 }}>{t("stores.desk.title")}</h1></StoresTitleRow>
      <TicketLinks />
    </div>
  );
});

function MyShelves(): React.ReactElement {
  const { t } = useTranslation();
  const links = useRoleLinks();
  const mine = useQuery({ queryKey: ["stores", "my-shelves"], queryFn: myShelves });
  if (mine.data !== undefined && mine.data.shelves.length === 0) {
    return (
      <div className="stores-ui" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8, maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box" }}>
        <StoresTitleRow screen="home"><h1 style={{ margin: 0, fontSize: 18 }}>{t("stores.desk.title")}</h1></StoresTitleRow>
        <TicketLinks />
        {links.length === 0 && <p data-testid="stores-desk-denied" style={{ margin: 0 }}>{t("stores.desk.noPermission")}</p>}
      </div>
    );
  }
  return (
    <div data-testid="stores-my-shelves" className="stores-ui" style={{ padding: 16, display: "flex", flexDirection: "column", gap: 8, maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box" }}>
      <StoresTitleRow screen="home"><h1 style={{ margin: 0, fontSize: 18 }}>{t("stores.desk.title")}</h1></StoresTitleRow>
      <TicketLinks />
      <div data-tour="stores-my-shelves" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <h2 style={{ margin: 0, fontSize: 16 }}>{t("stores.shelf.pickShelf")}</h2>
        {(mine.data?.shelves ?? []).map((s) => (
          <Link key={s.id} to="/stores/shelf/$shelfId" params={{ shelfId: s.id }} style={{ minHeight: 44, display: "flex", alignItems: "center" }}>
            {`${s.departmentName ?? ""} · ${s.floorName ?? s.name}`}
          </Link>
        ))}
      </div>
    </div>
  );
}

/** UX pass (walk finding 13) — each person's own Stores screens; the list lives in `lib/stores-links.ts` (the home desk reads it too). */
function useRoleLinks(): StoresRoleLink[] {
  const { can, permissions } = useAuth();
  return storesRoleLinks(can, (p) => heldAnywhere(permissions, p));
}

function TicketLinks(): React.ReactElement {
  const { t } = useTranslation();
  const links = useRoleLinks();
  return (
    <nav data-testid="stores-ticket-links" data-tour="stores-links" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      {links.map((l) => <Link key={l.to} to={l.to} className="stores-btn" data-tour={`stores-link-${l.to.split("/").pop() ?? ""}`}>{t(l.label)}</Link>)}
    </nav>
  );
}
