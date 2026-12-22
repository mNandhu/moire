import { useQuery } from "@tanstack/react-query";
import { GitBranch, ImageOff } from "lucide-react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { imageUrl } from "@/lib/media";

/** The image's thumbnail, else a plain tile once it's known to be gone or
 * hidden. */
export function useThumb(id: string, known?: string) {
  const q = useQuery({
    queryKey: ["conversation-thumb", id],
    queryFn: ({ signal }) => api<{ thumb_url: string }>(imageUrl(id, "thumb-url"), { signal }),
    enabled: !known, staleTime: 60_000, retry: false,
  });
  return { src: known ?? q.data?.thumb_url, gone: !known && q.isError };
}

export function Gone({ className }: { className?: string }) {
  return (
    <span className={cn("flex h-full w-full flex-col items-center justify-center gap-1 text-faint", className)}>
      <ImageOff size={18} />
      <span className="text-2xs">Unavailable</span>
    </span>
  );
}

/** "#N", with the branch icon on the baseline. */
export function Tag({ text, baseline, className }: { text: string; baseline?: boolean; className?: string }) {
  return (
    <span className={cn("flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-white backdrop-blur-sm", className)}>
      {baseline && <GitBranch size={11} aria-label="Baseline" />}{text}
    </span>
  );
}

