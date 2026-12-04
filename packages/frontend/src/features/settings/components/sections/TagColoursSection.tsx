import { Section } from "@/components/ui/Card";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { Checkbox } from "@/components/ui/Checkbox";
import { setTagMarks, useTagMarks } from "@/features/tags/hooks/useTagMarks";

/**
 * How tag lists mark tags: hair and eye colours as outlines, and a tint per
 * kind of tag. Kept on this device and applied at once.
 */
export function TagColoursPart() {
  const marks = useTagMarks();
  return (
    <SettingsPart id="tag-colours">
    <Section title="Tag colours">
      <div className="space-y-3">
        <Checkbox
          id="tag_outlines"
          checked={marks.outlines}
          onChange={(v) => setTagMarks({ outlines: v })}
          label="Outline hair and eye tags in their colour"
          hint="red hair gets a red outline, heterochromia a rainbow one. In the image view, on character pages and in Generate."
        />
        <Checkbox
          id="tag_tints"
          checked={marks.tints}
          onChange={(v) => setTagMarks({ tints: v })}
          label="Tint tags by kind"
          hint="A faint wash for look, outfit, pose and expression, scene and framing, in the image view's tag list."
        />
      </div>
    </Section>
    </SettingsPart>
  );
}
