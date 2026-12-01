/**
 * Original FirstTry Evidence wordmark: a document with a folded corner and a check mark (evidence that has been
 * checked), followed by the product name as real text. The mark is decorative (aria-hidden); the name is the
 * accessible label. It uses no Atlassian or Jira artwork.
 */
export function FirstTryWordmark({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2.5 ${className}`}>
      <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true" focusable="false" className="shrink-0">
        <path d="M6 2.5h11l6 6V24a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 5 24V4a1.5 1.5 0 0 1 1-1.5Z" fill="var(--primary)" />
        <path d="M17 2.5v4.5a1.5 1.5 0 0 0 1.5 1.5H23" fill="#ffffff" fillOpacity="0.35" />
        <path d="m9.5 15.5 3.2 3.2 6-6.4" stroke="#ffffff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="font-display text-lg font-bold leading-none tracking-tight">FirstTry Evidence</span>
    </span>
  );
}
