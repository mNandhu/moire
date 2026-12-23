/** One setting of the setup form: its name, then what it is or its control. */
export function SetupRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 py-2.5 text-[13px]">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 space-y-1.5 text-neutral-200">{children}</dd>
    </div>
  );
}

/** A node by its title, its id after it. */
export function NodeName({ title, id }: { title: string; id: string }) {
  return (
    <>
      {title} <span className="text-faint">#{id}</span>
    </>
  );
}
