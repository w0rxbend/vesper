import { useEffect, useRef } from "react";
import { Link, NavLink, Navigate, useParams } from "react-router";
import { useViewTransition } from "../../app/motion.ts";
import { useSignOut } from "../../app/session.tsx";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { useMediaQuery } from "../../ui/useMediaQuery.ts";
import { useCall } from "../call/CallProvider.tsx";
import { AppearanceSection } from "./AppearanceSection.tsx";
import { SaveIndicator } from "./controls.tsx";
import { NotificationsSection } from "./NotificationsSection.tsx";
import { PrivacySection } from "./PrivacySection.tsx";
import { ProfileSection } from "./ProfileSection.tsx";
import { VoiceSection } from "./VoiceSection.tsx";

const SECTIONS = [
  { id: "profile", label: "My profile", icon: "user", render: () => <ProfileSection /> },
  { id: "appearance", label: "Appearance", icon: "palette", render: () => <AppearanceSection /> },
  { id: "notifications", label: "Notifications", icon: "bell", render: () => <NotificationsSection /> },
  { id: "voice", label: "Voice & video", icon: "mic", render: () => <VoiceSection /> },
  { id: "privacy", label: "Privacy & data", icon: "shield", render: () => <PrivacySection /> },
] as const satisfies readonly { id: string; label: string; icon: IconName; render: () => React.ReactNode }[];

type SectionId = (typeof SECTIONS)[number]["id"];

function isSection(value: string | undefined): value is SectionId {
  return SECTIONS.some((section) => section.id === value);
}

/**
 * Settings, full page: a section list and the open section. On phones the list is its own
 * screen and a section opens over it with a back link. Changes apply at once and save in the
 * background; the indicator under the heading says where they stand.
 */
export default function SettingsPage() {
  const { section } = useParams();
  const wide = useMediaQuery("(min-width: 768px)");
  const active = isSection(section) ? SECTIONS.find((entry) => entry.id === section) : undefined;
  usePageTitle(active === undefined ? "Settings" : `${active.label} · Settings`);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Moving to another section puts focus on its heading, so keyboard and screen reader users land in it.
  const previous = useRef(section);
  useEffect(() => {
    if (previous.current !== section && section !== undefined) headingRef.current?.focus();
    previous.current = section;
  }, [section]);

  if (section !== undefined && active === undefined) return <Navigate to="/settings" replace />;
  if (active === undefined && wide) return <Navigate to="/settings/profile" replace />;

  return (
    <div className="flex min-h-0 flex-1">
      {wide || active === undefined ? <SectionNav /> : null}
      {active === undefined ? null : (
        <main className="min-h-0 flex-1 overflow-y-auto px-5 py-6 scroll-quiet md:px-8 md:py-8">
          <div className="mx-auto flex max-w-2xl flex-col gap-5">
            <header className="flex flex-col gap-1">
              {wide ? null : (
                <Link to="/settings" className="mb-2 inline-flex items-center gap-1 self-start text-sm font-semibold no-underline">
                  <Icon name="chevronLeft" size={16} />
                  Settings
                </Link>
              )}
              <h1 ref={headingRef} tabIndex={-1} className="m-0 text-[28px] font-semibold tracking-[-0.01em] outline-none md:text-[32px]">
                {active.label}
              </h1>
              <SaveIndicator />
            </header>
            {active.render()}
          </div>
        </main>
      )}
    </div>
  );
}

function SectionNav() {
  const transition = useViewTransition();
  const signOut = useSignOut();
  const call = useCall();
  const wide = useMediaQuery("(min-width: 768px)");
  return (
    <nav aria-label="Settings sections" className={cx("flex shrink-0 flex-col gap-1 border-line px-3 py-6 md:w-[248px] md:border-e md:py-8", !wide && "w-full")}>
      {wide ? <h2 className="m-0 px-3 pb-3 text-sm font-semibold text-faint">Settings</h2> : <h1 className="m-0 px-3 pb-4 text-[28px] font-semibold">Settings</h1>}
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {SECTIONS.map((entry) => (
          <li key={entry.id}>
            <NavLink
              to={`/settings/${entry.id}`}
              viewTransition={transition}
              className={({ isActive }) =>
                cx(
                  "flex items-center gap-3 rounded-control px-3 py-2.5 text-sm font-medium text-fg-soft no-underline hover:bg-wash-strong hover:text-fg",
                  isActive && "bg-accent/18 text-fg",
                )
              }
            >
              <Icon name={entry.icon} size={18} />
              <span className="flex-1">{entry.label}</span>
              {wide ? null : <Icon name="chevronRight" size={16} className="text-faint" />}
            </NavLink>
          </li>
        ))}
      </ul>
      <div className="mt-4 border-t border-line px-1 pt-4 md:mt-auto">
        <Button
          tone="ghost"
          icon="signOut"
          className="w-full"
          onClick={() => {
            void call.leave();
            void signOut();
          }}
        >
          Sign out
        </Button>
      </div>
    </nav>
  );
}
