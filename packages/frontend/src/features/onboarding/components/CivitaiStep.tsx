import { Group, StepHeading, SwitchRow } from "./parts";

/** Step 3: whether Moiré may ask CivitAI anything. Saved on Open Moiré. */
export function CivitaiStep({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <section aria-labelledby="h-civitai" className="max-w-[620px] animate-fade-in">
      <StepHeading id="h-civitai" title="CivitAI">
        Browse checkpoints, LoRAs and the images made with them on the Models page, and see which ones you already have.
      </StepHeading>
      <Group>
        <SwitchRow checked={on} onChange={onChange} title="Browse CivitAI in Models"
          detail="Moiré asks CivitAI only for what you look at, and for which models you have. Your images and prompts are never sent." />
      </Group>
    </section>
  );
}
