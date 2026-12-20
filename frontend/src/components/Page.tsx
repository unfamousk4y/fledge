import { type ReactNode, useEffect, useRef } from "react";

/** The frame around every screen. When the title changes, the screen changed,
 * so keyboard and screen-reader focus moves to the new heading. */
export function Page({ title, children }: { title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title.replace(/[.?]$/, "")} | Fledge`;
    heading.current?.focus({ preventScroll: true });
  }, [title]);

  return (
    <main className="page">
      <p className="wordmark">Fledge</p>
      <h1 ref={heading} tabIndex={-1}>
        {title}
      </h1>
      {children}
    </main>
  );
}
