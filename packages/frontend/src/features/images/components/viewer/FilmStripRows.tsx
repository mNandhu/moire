import { FILMSTRIP_ROOM, FILMSTRIP_ROW, FilmStrip } from "./FilmStrip";
import type { StripRow } from "@/features/images/hooks/useBatchRows";

// The feed row's top in the strip's room: a little above centre, so the
// batch's row under it shows a strip before the screen's edge.
const ROWS_TOP = 8;
const ROW_GAP = 4;

/**
 * The feed's filmstrip with the open image's batch as a smaller row under it
 * (see useBatchRows). In the batch, the pair rises a row: the batch's row,
 * grown to full size, takes the feed row's place, and the feed row fades out
 * above it.
 */
export function FilmStripRows({
  feedRow,
  batchRow,
  inTheBatch,
  batchKey,
}: {
  feedRow: StripRow;
  batchRow: StripRow | null;
  inTheBatch: boolean;
  /** Which batch the row shows: a new one fades in. */
  batchKey: string;
}) {
  return (
    <div className="relative" style={{ height: FILMSTRIP_ROOM }}>
      <div
        className="absolute inset-x-0 flex flex-col"
        style={{
          top: ROWS_TOP,
          gap: ROW_GAP,
          transform: inTheBatch ? `translateY(-${FILMSTRIP_ROW + ROW_GAP}px)` : "none",
          transition: "transform 380ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
      >
        <div style={{ maskImage: inTheBatch ? "linear-gradient(to bottom, transparent, black 75%)" : undefined }}>
          <FilmStrip {...feedRow} dim={inTheBatch} />
        </div>
        {batchRow && (
          <div key={batchKey} className="animate-fade-in [animation-duration:200ms] [animation-timing-function:ease-out]">
            <FilmStrip
              {...batchRow}
              compact={!inTheBatch}
              dim={!inTheBatch}
              underline
              label="Batch filmstrip"
            />
          </div>
        )}
      </div>
    </div>
  );
}
