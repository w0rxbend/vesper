import { useState } from "react";
import { useNotificationPermission } from "../../app/device.ts";
import { useSettings, useUpdateSettings } from "../../app/settings.ts";
import { showNotification } from "../../lib/notify/notify.ts";
import type { Settings } from "../../lib/settings/schema.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { ChoiceGroup, SettingsSection, SwitchRow } from "./controls.tsx";

type Notifications = Settings["notifications"];

const PERMISSION_TEXT = {
  granted: "This browser may show Vesper notifications.",
  denied: "This browser blocks Vesper notifications. Allow them in the site settings of your browser, then reload.",
  default: "This browser has not been asked yet. Vesper asks only when you press the button.",
  unsupported: "This browser cannot show notifications.",
} as const;

/** Desktop notifications, the app badge, and sounds. Permission is asked only from the button here. */
export function NotificationsSection() {
  const notifications = useSettings().notifications;
  const update = useUpdateSettings();
  const set = (change: Partial<Notifications>) => update({ notifications: change });
  const { permission, request } = useNotificationPermission();
  const [tested, setTested] = useState(false);
  const granted = permission === "granted";

  const test = () => {
    showNotification({ title: "Vesper", body: "Notifications work. You will see rings and messages here while Vesper is in the background.", tag: "vesper-test" });
    setTested(true);
  };

  return (
    <div className="flex flex-col gap-5">
      <SettingsSection title="Desktop notifications" description="Shown only while no Vesper tab is visible, so they never repeat what is on screen.">
        <div className="flex flex-wrap items-center gap-3 rounded-control border border-line bg-wash px-4 py-3">
          <Icon name={granted ? "check" : "bell"} size={18} className={granted ? "text-mint-soft" : "text-muted"} />
          <p className="m-0 min-w-[12rem] flex-1 text-sm text-fg-soft">{PERMISSION_TEXT[permission]}</p>
          {permission === "default" ? (
            <Button size="sm" tone="primary" icon="bell" onClick={() => void request()}>
              Allow notifications
            </Button>
          ) : null}
          {granted ? (
            <Button size="sm" tone="ghost" onClick={test}>
              Send a test notification
            </Button>
          ) : null}
        </div>
        {tested ? (
          <p role="status" className="m-0 text-xs text-muted">
            Test sent. If nothing appeared, check that your system allows notifications from this browser.
          </p>
        ) : null}
        <SwitchRow label="Desktop notifications" description="Turn every desktop notification off or on." checked={notifications.desktop} onChange={(desktop) => set({ desktop })} />
        <SwitchRow label="Incoming calls" description="Notify when someone rings you." checked={notifications.rings} onChange={(rings) => set({ rings })} disabled={!notifications.desktop} />
        <ChoiceGroup
          legend="Messages"
          value={notifications.messages}
          choices={[
            { value: "all", label: "All messages" },
            { value: "mentions-direct", label: "Direct and mentions", description: "Direct rooms and messages that name your @handle." },
            { value: "none", label: "None" },
          ]}
          onChange={(messages) => set({ messages })}
        />
      </SettingsSection>
      <SettingsSection title="Sounds and badge">
        <SwitchRow label="Ring sound" description="A short tone when a call rings." checked={notifications.sounds} onChange={(sounds) => set({ sounds })} />
        <SwitchRow
          label="Unread count on the app icon"
          description="Shown on the installed app's icon where your system supports it. The tab title always shows the count."
          checked={notifications.badge}
          onChange={(badge) => set({ badge })}
        />
      </SettingsSection>
    </div>
  );
}
