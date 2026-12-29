import React from "react";
import { cn } from "@/lib/cn";

const FIELD =
  "w-full h-9 rounded-lg bg-canvas border border-line px-3 text-sm text-neutral-100 placeholder:text-faint hover:border-line-strong focus:border-brand-500/70 transition-colors";

export const Input = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement>
>(function Input({ className, ...rest }, ref) {
  return <input ref={ref} className={cn(FIELD, className)} {...rest} />;
});

/** Label + optional hint wrapper for form controls. */
export function Field({
  label,
  help,
  hint,
  htmlFor,
  className,
  children,
}: {
  label?: React.ReactNode;
  /** Beside the label, outside it (a {@link FieldHelp}). */
  help?: React.ReactNode;
  hint?: React.ReactNode;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={className}>
      {label && (
        <div className="mb-1.5 flex items-center gap-1.5">
          <label htmlFor={htmlFor} className={cn("text-xs font-medium text-muted", !help && "flex-1")}>
            {label}
          </label>
          {help}
        </div>
      )}
      {children}
      {hint && <p className="text-xs text-faint mt-1.5">{hint}</p>}
    </div>
  );
}
