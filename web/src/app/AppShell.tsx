import { lazy, Suspense, useCallback, useState } from "react";
import { Link, NavLink, Outlet, useMatch } from "react-router";
import { CallNotice } from "../features/call/CallNotice.tsx";
import { useCall } from "../features/call/CallProvider.tsx";
import { LazyMiniCallBar } from "../features/call/lazyCall.tsx";
import { PersonAvatar } from "../features/people/PersonAvatar.tsx";
import { RingCenter } from "../features/ring/RingCenter.tsx";
import { RoomList } from "../features/rooms/RoomList.tsx";
import { UnreadBadge } from "../features/rooms/RoomRow.tsx";
import { useRoomShortcuts } from "../features/rooms/shortcuts.ts";
import { cx } from "../ui/cx.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { Logo } from "../ui/Logo.tsx";
import { Toasts } from "../ui/Toasts.tsx";
import { useViewTransition } from "./motion.ts";
import { useUnreadTotal } from "./reading.ts";
import { useSelf } from "./session.tsx";
import { useSocketStatus } from "./socket.tsx";
import { useLiveNotices } from "./liveNotices.ts";

// The quick switcher and message search load on first use, so the shell does not carry them.
const QuickSwitcher = lazy(() => import("../features/switcher/QuickSwitcher.tsx"));
const GlobalSearch = lazy(() => import("../features/search/GlobalSearch.tsx"));

const SIDEBAR_ID = "room-sidebar";
const SIDEBAR_KEY = "vesper.sidebar";

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "collapsed";
  } catch (error) {
    if (error instanceof DOMException) return true;
    throw error;
  }
}

function writeSidebarOpen(open: boolean): void {
  try {
    localStorage.setItem(SIDEBAR_KEY, open ? "open" : "collapsed");
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
}

/**
 * The signed-in frame: icon rail and room list on desktop (bottom tab bar on phones), the page
 * outlet, and the app-wide call, ring, switcher, and toast layers.
 */
export function AppShell() {
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarOpen);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [switcherLoaded, setSwitcherLoaded] = useState(false);
  const [messageSearchOpen, setMessageSearchOpen] = useState(false);
  const [messageSearchLoaded, setMessageSearchLoaded] = useState(false);
  const inSettings = useMatch("/settings/*") !== null;
  // On phones an open room takes the whole screen; its header has the way back.
  const inRoom = useMatch("/rooms/:roomId") !== null;
  const openSwitcher = useCallback(() => {
    setMessageSearchOpen(false);
    setSwitcherLoaded(true);
    setSwitcherOpen(true);
  }, []);
  const openMessageSearch = useCallback(() => {
    setSwitcherOpen(false);
    setMessageSearchLoaded(true);
    setMessageSearchOpen(true);
  }, []);
  useRoomShortcuts(openSwitcher, openMessageSearch);
  useLiveNotices();
  const toggleSidebar = () =>
    setSidebarOpen((open) => {
      writeSidebarOpen(!open);
      return !open;
    });
  const showSidebar = sidebarOpen && !inSettings;

  return (
    <div className="flex h-dvh flex-col md:p-7">
      <a
        href="#main"
        className="fixed top-2 left-2 z-[60] -translate-y-20 rounded-control bg-pearl px-4 py-2 font-semibold text-on-pearl focus:translate-y-0"
      >
        Skip to content
      </a>
      <div className="glass-shell flex min-h-0 flex-1 overflow-hidden max-md:rounded-none max-md:border-0 md:rounded-shell">
        <Rail sidebarOpen={showSidebar} onToggleSidebar={inSettings ? null : toggleSidebar} onSearch={openSwitcher} />
        {showSidebar ? (
          <aside id={SIDEBAR_ID} aria-label="Room list" className="hidden w-[288px] shrink-0 flex-col border-e border-line md:flex lg:w-[312px]">
            <RoomList variant="sidebar" onCollapse={toggleSidebar} />
          </aside>
        ) : null}
        <div
          id="main"
          className={cx("flex min-h-0 min-w-0 flex-1 flex-col", inRoom ? "max-md:pb-[env(safe-area-inset-bottom)]" : "max-md:pb-[calc(64px+env(safe-area-inset-bottom))]")}
        >
          <Outlet />
        </div>
      </div>
      {inRoom ? null : <MobileNav />}
      {switcherLoaded ? (
        <Suspense fallback={null}>
          <QuickSwitcher
            open={switcherOpen}
            onClose={() => setSwitcherOpen(false)}
            onSearchMessages={openMessageSearch}
          />
        </Suspense>
      ) : null}
      {messageSearchLoaded ? (
        <Suspense fallback={null}>
          <GlobalSearch open={messageSearchOpen} onClose={() => setMessageSearchOpen(false)} />
        </Suspense>
      ) : null}
      <CallBarSlot />
      <RingCenter />
      <CallNotice />
      <Toasts />
    </div>
  );
}

const railClass =
  "relative grid size-11 place-items-center rounded-control border border-line bg-wash text-fg-soft transition-colors duration-150 hover:bg-wash-hover hover:text-fg";
const railActive = "!border-accent/50 !bg-accent/22 !text-fg";

type RailProps = {
  readonly sidebarOpen: boolean;
  /** Null where the room list does not show (Settings). */
  readonly onToggleSidebar: (() => void) | null;
  readonly onSearch: () => void;
};

function Rail({ sidebarOpen, onToggleSidebar, onSearch }: RailProps) {
  const self = useSelf();
  const unread = useUnreadTotal();
  const transition = useViewTransition();
  const inRoom = useMatch("/rooms/:roomId") !== null;
  return (
    <nav aria-label="Main" className="hidden w-[76px] shrink-0 flex-col items-center gap-3 border-e border-line py-[22px] md:flex">
      <Link to="/" viewTransition={transition} aria-label="Vesper home" className="mb-3.5 rounded-[13px]">
        <Logo />
      </Link>
      <RailLink to="/" icon="home" label="Home" end />
      {onToggleSidebar === null ? (
        <RailLink to="/rooms" icon="rooms" label="Rooms" />
      ) : (
        <button
          type="button"
          aria-label={sidebarOpen ? "Hide the room list" : "Show the room list"}
          title={sidebarOpen ? "Hide rooms" : "Show rooms"}
          aria-expanded={sidebarOpen}
          aria-controls={sidebarOpen ? SIDEBAR_ID : undefined}
          onClick={onToggleSidebar}
          className={cx(railClass, "cursor-pointer", (sidebarOpen || inRoom) && railActive)}
        >
          <Icon name="rooms" />
          {unread > 0 && !sidebarOpen ? (
            <span className="absolute -top-1.5 -right-1.5">
              <UnreadBadge count={unread} />
            </span>
          ) : null}
        </button>
      )}
      <RailLink to="/people" icon="people" label="People" />
      <button type="button" onClick={onSearch} aria-label="Search rooms and people" aria-keyshortcuts="Control+K Meta+K" title="Search (Ctrl+K)" className={cx(railClass, "cursor-pointer")}>
        <Icon name="search" />
      </button>
      <div className="flex-1" />
      <ConnectionDot />
      <RailLink to="/settings" icon="gear" label="Settings" />
      <NavLink to="/settings/profile" viewTransition={transition} aria-label={`Your profile, ${self.displayName}`} title="Your profile" className="rounded-full">
        <PersonAvatar id={self.id} name={self.displayName} size={40} />
      </NavLink>
    </nav>
  );
}

function RailLink({ to, icon, label, end = false }: { readonly to: string; readonly icon: IconName; readonly label: string; readonly end?: boolean }) {
  const transition = useViewTransition();
  return (
    <NavLink to={to} end={end} viewTransition={transition} aria-label={label} title={label} className={({ isActive }) => cx(railClass, isActive && railActive)}>
      <Icon name={icon} />
    </NavLink>
  );
}

/** A quiet indicator of the live connection; only shows when it is not healthy. */
function ConnectionDot() {
  const status = useSocketStatus();
  if (status === "open") return null;
  return (
    <span role="status" title="Reconnecting to live updates" className="grid size-11 place-items-center">
      <span aria-hidden="true" className="size-2.5 animate-pulse rounded-full bg-amber motion-reduce:animate-none" />
      <span className="sr-only">Reconnecting to live updates</span>
    </span>
  );
}

function MobileNav() {
  const transition = useViewTransition();
  const unread = useUnreadTotal();
  const tab = "relative flex flex-1 flex-col items-center gap-1 py-2 text-[11px] font-medium text-muted no-underline";
  const active = "!text-fg";
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-dock pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
    >
      <NavLink to="/" end viewTransition={transition} className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="home" />
        Home
      </NavLink>
      <NavLink to="/rooms" end viewTransition={transition} className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="rooms" />
        Rooms
        {unread > 0 ? (
          <span className="absolute top-1 left-[calc(50%+6px)]">
            <UnreadBadge count={unread} />
          </span>
        ) : null}
      </NavLink>
      <NavLink to="/people" viewTransition={transition} className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="people" />
        People
      </NavLink>
      <NavLink to="/settings" viewTransition={transition} className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="gear" />
        Settings
      </NavLink>
    </nav>
  );
}

/** The mini call bar loads with the call code, so it renders only while a call exists. */
function CallBarSlot() {
  const call = useCall();
  if (call.room === null || call.active === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyMiniCallBar room={call.room} />
    </Suspense>
  );
}
