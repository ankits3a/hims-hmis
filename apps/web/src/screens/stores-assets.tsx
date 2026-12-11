import { useTranslation } from "react-i18next";
import { withStoresDock } from "../components/stores/stores-screen";
import { StoresTitleRow } from "../components/stores/stores-guide";
import { AssetDeskTabs } from "./stores-assets-desk";
import { Offline } from "./stores-assets-kit";

/**
 * STORES S4a/S4b (#1114) — THE ASSETS SCREENS, one import for the router. #1154 (phase 2, slice R9) rebuilt them in the
 * board's look (Assets.dc.html, Shelf.dc.html):
 *
 * - `StoresAssetList` — `/stores/assets`: search, chips with counts, one row per unit, the passport drawer (`stores-assets-list.tsx`).
 * - `StoresAssetPassport`, `StoresVerificationRound`, `StoresTagUnits`, `StoresCondemnSign` — the phone pages: the passport a
 *   scan opens, the round, Tag new units, Scrap (`stores-assets-phone.tsx`).
 * - `StoresAssets` — the old desk by tab (Register, Due, Verification, Condemnation, Exports), framed; spec #1114's locked
 *   D20 reads it. `/stores/assets` reaches it as "Desk by tab" at the foot of the list.
 * - `ScanOrType`, `assetDay` — shared with the pick and receive screens (`stores-tickets.tsx`).
 */
export { StoresAssetList } from "./stores-assets-list";
export { StoresAssetPassport, StoresCondemnSign, StoresTagUnits, StoresVerificationRound } from "./stores-assets-phone";
export { ScanOrType, assetDay } from "./stores-assets-kit";

const desk: React.CSSProperties = {
  maxWidth: "100%", overflowX: "hidden", boxSizing: "border-box", padding: "16px 24px", display: "flex", flexDirection: "column", gap: 12,
  background: "var(--paper, #fff)", minHeight: "100%",
};

export const StoresAssets = withStoresDock(function StoresAssets(): React.ReactElement {
  const { t } = useTranslation();
  return (
    <div data-testid="stores-assets" className="stores-ui" style={desk}>
      <Offline />
      <StoresTitleRow screen="assets"><h1 style={{ margin: 0, fontSize: 20 }}>{t("stores.assets.deskTitle")}</h1></StoresTitleRow>
      <AssetDeskTabs />
    </div>
  );
});
