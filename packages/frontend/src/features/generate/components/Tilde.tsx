/** A tilde for Mixed, drawn like the Lucide icons beside it. */
export function Tilde({ size = 24, className }: { size?: number | string; className?: string }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d="M4 14c1.5-3 3.5-4 5.5-3s3 3 5 3 3.5-1 5.5-4" />
    </svg>
  );
}
