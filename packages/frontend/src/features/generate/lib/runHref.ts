/** Where a run is shown: its conversation, or Generate's other mode. */
export const runHref = (id: string, thread: string | null | undefined) =>
  thread ? `/generate?mode=conversation&thread=${encodeURIComponent(thread)}&run=${encodeURIComponent(id)}` : `/generate?run=${encodeURIComponent(id)}`;
