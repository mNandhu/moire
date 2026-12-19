import { TagColoursPart } from "./TagColoursSection";
import { ImageViewPart } from "./ImageViewSection";
import { NotificationsPart } from "./NotificationsSection";

/** How things look and move. Every setting here is kept on this device and
 * applies the moment it changes, so the page has no Save. */
export function AppearanceSection() {
  return (
    <div className="space-y-8">
      <TagColoursPart />
      <ImageViewPart />
      <NotificationsPart />
    </div>
  );
}
