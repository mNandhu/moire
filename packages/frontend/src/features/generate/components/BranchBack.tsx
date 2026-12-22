/** Back to the baseline's recipe: the branch with an arrow returning to
 * it, drawn like the Lucide icons beside it. */
export function BranchBack({ size = 24, className }: { size?: number | string; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M5 3v12" />
      <circle cx="5" cy="18" r="3" />
      <path d="M21 4v2a5 5 0 0 1-5 5h-6" />
      <path d="m14 7-4 4 4 4" />
    </svg>
  );
}
