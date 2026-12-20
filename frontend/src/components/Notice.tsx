/** A message carried over from the previous page, e.g. "You're signed out." */
export function Notice({ text }: { text: string | undefined }) {
  if (!text) return null;
  return (
    <p className="notice" role="status">
      {text}
    </p>
  );
}
