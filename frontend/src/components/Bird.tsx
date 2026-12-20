/** Fledge's bird. Decoration only, so screen readers skip it. Its feet sit on
 * the bottom edge of the drawing, so it can perch on whatever is below it. */
export function Bird({ withLetter = false }: { withLetter?: boolean }) {
  return (
    <svg className="bird" viewBox="0 0 132 112" aria-hidden="true" focusable="false">
      <path className="bird-wing" d="M98 56 131 40l-5 17 5 12-31 6z" />
      <path className="bird-leg" d="M62 92v17m-7 0h12M80 92v17m-7 0h12" />
      <path className="bird-body" d="M58 13c-1-8 4-11 8-12-1 4 1 6 4 8 2-4 6-5 10-4-4 3-4 6-4 9z" />
      <circle className="bird-body" cx="68" cy="54" r="43" />
      <clipPath id="bird-body-shape">
        <circle cx="68" cy="54" r="43" />
      </clipPath>
      <path className="bird-belly" clipPath="url(#bird-body-shape)" d="M29 66c13-9 37-4 43 12 2 7 0 13-3 19-19 0-35-12-40-31z" />
      <path className="bird-wing" d="M74 50c12-6 29-2 35 8-4 15-17 23-29 19-9-4-12-18-6-27z" />
      <path className="bird-beak" d="M29 39 8 50l22 8z" />
      <circle className="bird-eye-white" cx="46" cy="38" r="10.5" />
      <circle className="bird-eye" cx="43.5" cy="38.5" r="5.8" />
      <circle className="bird-eye-white" cx="41.5" cy="36.5" r="1.9" />
      {withLetter && (
        <g className="bird-letter" transform="rotate(-8 14 62)">
          <rect x="1" y="52" width="33" height="23" rx="3" />
          <path d="m2 55 15.5 11L33 55" />
        </g>
      )}
    </svg>
  );
}
