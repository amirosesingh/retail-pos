/** One indeterminate indicator for sign-in and workspace preparation. */
export function StartupRing({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 36 36" fill="none" stroke="currentColor"
      strokeWidth={3.5} className={className}>
      <circle cx="18" cy="18" r="15" opacity=".14" />
      <circle className="till-progress" cx="18" cy="18" r="15"
        pathLength="100" strokeDasharray="38 62" strokeLinecap="round" />
    </svg>
  );
}
