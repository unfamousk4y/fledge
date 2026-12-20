import { Page } from "../components/Page";

export function NotFoundPage() {
  return (
    <Page title="Nothing perched here.">
      <p className="lead">This page doesn't exist. The address may be mistyped.</p>
      <a href="/">Go to the start page</a>
    </Page>
  );
}
