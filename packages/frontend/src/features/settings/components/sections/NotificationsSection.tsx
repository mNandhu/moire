import { useState } from "react";
import { Section } from "@/components/ui/Card";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToast } from "@/components/ui/Toasts";
import { useLocalPref } from "@/hooks/useLocalPref";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { NOTIFY_SYSTEM_PREF, NOTIFY_TOASTS_PREF } from "@/features/activity/hooks/useBackgroundTasks";
import { systemNotificationsSupported } from "@/features/activity/lib/notifications";

/** Why system notifications can't be turned on here, if they can't. */
function systemBlocked(permission: NotificationPermission | null): string | null {
  if (typeof window === "undefined" || typeof window.Notification !== "function") return "This browser has no notifications";
  if (!systemNotificationsSupported()) return "Browsers allow them only on https or localhost";
  if (permission === "denied") return "Blocked for this site in the browser's settings";
  return null;
}

/** Telling you when a scan you started, AI tagging or a generate batch
 * finishes. Kept on this device. */
export function NotificationsPart() {
  const { push } = useToast();
  const [toasts, setToasts] = useLocalPref(NOTIFY_TOASTS_PREF, true);
  const [system, setSystem] = useLocalPref(NOTIFY_SYSTEM_PREF, false);
  const [permission, setPermission] = useState<NotificationPermission | null>(() =>
    typeof window !== "undefined" && typeof window.Notification === "function" ? Notification.permission : null,
  );
  const blocked = systemBlocked(permission);
  const systemOn = system && !blocked && permission === "granted";

  const toggleSystem = async (on: boolean) => {
    if (!on) return setSystem(false);
    // Asked from the click: browsers want a gesture for it.
    const answer = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    setPermission(answer);
    setSystem(answer === "granted");
    if (answer !== "granted") push("The browser didn't allow notifications", "error");
  };

  const systemSwitch = (
    <Switch on={systemOn} onChange={(on) => void toggleSystem(on)} disabled={!!blocked} aria-label="System notifications" />
  );
  return (
    <SettingsPart id="notifications">
      <Section title="When work finishes">
        <div className="flex h-full items-center justify-end">
          <Switch on={toasts} onChange={setToasts} aria-label="Notify when work finishes" />
        </div>
      </Section>
      <Section title="System notifications while Moiré is in the background">
        <div className="flex h-full items-center justify-end">
          {blocked ? <Tooltip content={blocked}>{systemSwitch}</Tooltip> : systemSwitch}
        </div>
      </Section>
    </SettingsPart>
  );
}
