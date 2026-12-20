import { useEffect } from "react";
import { getMe } from "../api";
import type { GoTo } from "../App";
import { RequestLinkPage } from "./RequestLinkPage";

/** The start page: the sign-in form, or straight to settings if signed in. */
export function HomePage({ goTo, notice }: { goTo: GoTo; notice?: string | undefined }) {
  const sentHere = notice !== undefined; // e.g. just signed out: no need to ask again
  useEffect(() => {
    if (sentHere) return;
    let left = false;
    getMe().then(
      (me) => {
        if (!left) goTo(me.age_ok ? "/settings" : "/welcome");
      },
      () => undefined, // not signed in, or unreachable: the form is already showing
    );
    return () => {
      left = true;
    };
  }, [goTo, sentHere]);

  return <RequestLinkPage notice={notice} />;
}
