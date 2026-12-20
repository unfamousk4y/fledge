import { useEffect, useState } from "react";
import { HomePage } from "./pages/HomePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SignInPage } from "./pages/SignInPage";
import { UnsubscribePage } from "./pages/UnsubscribePage";
import { WelcomePage } from "./pages/WelcomePage";

/** Send the person to another page, optionally with a message to show there. */
export type GoTo = (path: string, notice?: string) => void;

export const SESSION_ENDED = "Your session has ended. Please sign in again.";

export function App() {
  const [place, setPlace] = useState<{ path: string; notice?: string | undefined }>({
    path: window.location.pathname,
  });

  const [goTo] = useState<GoTo>(() => (path: string, notice?: string) => {
    // Replace, not push: the Back button shouldn't return to a used sign-in
    // link, or to settings after signing out.
    window.history.replaceState(null, "", path);
    setPlace({ path, notice });
  });

  useEffect(() => {
    // Opening a second emailed link in this tab only changes the part after #,
    // which doesn't load the page again by itself.
    const reload = () => window.location.reload();
    window.addEventListener("hashchange", reload);
    return () => window.removeEventListener("hashchange", reload);
  }, []);

  switch (place.path) {
    case "/":
      return <HomePage goTo={goTo} notice={place.notice} />;
    case "/sign-in":
      return <SignInPage goTo={goTo} />;
    case "/welcome":
      return <WelcomePage goTo={goTo} />;
    case "/settings":
      return <SettingsPage goTo={goTo} notice={place.notice} />;
    case "/unsubscribe":
      return <UnsubscribePage />;
    default:
      return <NotFoundPage />;
  }
}
