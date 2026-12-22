import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Checkbox } from "@/components/ui/Checkbox";
import { FACES_KEY, postFaces } from "@/features/ai/lib/ai";
import { TAGS_KEY } from "@/features/tags/lib/queries";
import { useAiSettingsForm } from "@/features/ai/hooks/useAiSettingsForm";
import { useFaceStatus } from "@/features/ai/hooks/useFaceStatus";
import { OptionalModelPart } from "./OptionalModelPart";

/**
 * Character avatars: the optional face detector that crops them to the
 * face. Nothing downloads until the user asks; once it's there, avatars are
 * looked at in the background and the character pages pick that up. Its
 * switch is part of the AI settings draft, saved with the Tagging page.
 */
export function FaceDetectionPart() {
  const qc = useQueryClient();
  const { settings, setSettings } = useAiSettingsForm();
  const { data: faces } = useFaceStatus();

  return (
    <OptionalModelPart
      id="face-detection"
      title="Face detection"
      description="Crops each character's avatar to their face. Uses a small model made for anime art (about 12 MB) that runs on this computer."
      name="face model"
      without="Avatars show the top of the image until then."
      status={faces}
      run={async (command) => {
        qc.setQueryData(FACES_KEY, await postFaces(command));
        await qc.invalidateQueries({ queryKey: TAGS_KEY });
      }}
      busy={
        faces && faces.pending > 0 && (
          <span className="inline-flex items-center gap-1.5 text-muted ml-2">
            <Loader2 size={12} className="animate-spin" /> Looking at {faces.pending}{" "}
            {faces.pending === 1 ? "avatar" : "avatars"}…
          </span>
        )
      }
    >
      {settings && (
        <Checkbox
          id="face_detect"
          checked={settings.face_detect}
          onChange={(v) => setSettings({ ...settings, face_detect: v })}
          label="Crop avatars to faces"
          hint="Off: avatars show the top of the image, unless you set a centre on the character page."
        />
      )}
    </OptionalModelPart>
  );
}
