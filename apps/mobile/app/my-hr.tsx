import { Redirect } from "expo-router";
import { MyHrScreen } from "../src/screens/my-hr";
import { useSession } from "../src/session";

/** #1182 HR-4 — a person's own HR record, from the account menu and the home card. Signed-in only. */
export default function Page() {
  const { state } = useSession();
  if (state.status !== "signedIn") return <Redirect href="/" />;
  return <MyHrScreen />;
}
