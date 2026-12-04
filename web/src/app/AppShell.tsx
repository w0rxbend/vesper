import { useQuery } from "@tanstack/react-query";
import { Suspense, useRef, useState } from "react";
import { Link, NavLink, Outlet, useMatch } from "react-router";
import { AccountDialog } from "../features/account/AccountDialog.tsx";
import { CallNotice } from "../features/call/CallNotice.tsx";
import { useCall } from "../features/call/CallProvider.tsx";
import { LazyMiniCallBar } from "../features/call/lazyCall.tsx";
import { RingCenter } from "../features/ring/RingCenter.tsx";
import { api, queryKeys } from "../lib/api/client.ts";
import { Avatar } from "../ui/Avatar.tsx";
import { cx } from "../ui/cx.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { Logo } from "../ui/Logo.tsx";
import { useSelf } from "./session.tsx";
import { useSocketStatus } from "./socket.tsx";

const SWITCHER_ID = "room-switcher";

/** The signed-in frame: icon rail (bottom bar on phones), page outlet, and app-wide call and ring layers. */
export function AppShell() {
  const self = useSelf();
  const [accountOpen, setAccountOpen] = useState(false);
  return (
    <div className="flex h-dvh flex-col md:p-7">
      <a
        href="#main"
        className="fixed top-2 left-2 z-[60] -translate-y-20 rounded-control bg-pearl px-4 py-2 font-semibold text-on-pearl focus:translate-y-0"
      >
        Skip to content
      </a>
      <div className="glass-shell flex min-h-0 flex-1 overflow-hidden max-md:rounded-none max-md:border-0 md:rounded-shell">
        <nav aria-label="Main" className="hidden w-[76px] shrink-0 flex-col items-center gap-3 border-e border-white/6 py-[22px] md:flex">
          <Link to="/" aria-label="Vesper home" className="mb-3.5 rounded-[13px]">
            <Logo />
          </Link>
          <RailLink to="/" icon="home" label="Home" end />
          <RoomsButton />
          <RailLink to="/people" icon="people" label="People" />
          <div className="flex-1" />
          <ConnectionDot />
          <button
            type="button"
            aria-label={`Account settings for ${self.displayName}`}
            title="Account"
            onClick={() => setAccountOpen(true)}
            className="cursor-pointer rounded-full"
          >
            <Avatar id={self.id} name={self.displayName} size={40} />
          </button>
        </nav>
        <div id="main" className="flex min-h-0 min-w-0 flex-1 flex-col max-md:pb-[calc(64px+env(safe-area-inset-bottom))]">
          <Outlet />
        </div>
      </div>
      <MobileNav onAccount={() => setAccountOpen(true)} />
      <RoomSwitcher />
      <AccountDialog open={accountOpen} onClose={() => setAccountOpen(false)} />
      <CallBarSlot />
      <RingCenter />
      <CallNotice />
    </div>
  );
}

const railClass =
  "grid size-11 place-items-center rounded-control border border-line bg-wash text-fg-soft transition-colors duration-150 hover:bg-wash-hover hover:text-white";
const railActive = "!border-accent/50 !bg-accent/22 !text-white";

function RailLink({ to, icon, label, end = false }: { readonly to: string; readonly icon: IconName; readonly label: string; readonly end?: boolean }) {
  return (
    <NavLink to={to} end={end} aria-label={label} title={label} className={({ isActive }) => cx(railClass, isActive && railActive)}>
      <Icon name={icon} />
    </NavLink>
  );
}

function RoomsButton() {
  const inRoom = useMatch("/rooms/:roomId") !== null;
  return (
    <button
      type="button"
      popoverTarget={SWITCHER_ID}
      aria-label="Rooms"
      title="Rooms"
      aria-current={inRoom ? "page" : undefined}
      className={cx(railClass, "cursor-pointer", inRoom && railActive)}
    >
      <Icon name="rooms" />
    </button>
  );
}

/** A quick list of every room, from the rail or the phone tab bar. */
function RoomSwitcher() {
  const ref = useRef<HTMLDivElement>(null);
  const rooms = useQuery({ queryKey: queryKeys.rooms, queryFn: api.rooms });
  const close = () => ref.current?.hidePopover();
  return (
    <div
      ref={ref}
      id={SWITCHER_ID}
      popover="auto"
      aria-label="Your rooms"
      className="m-0 w-[min(100vw-1.5rem,20rem)] rounded-card border border-line-strong bg-panel/95 p-2 text-fg shadow-[var(--shadow-shell)] backdrop-blur-xl max-md:inset-x-3 max-md:top-auto max-md:bottom-[calc(76px+env(safe-area-inset-bottom))] max-md:mx-auto md:top-24 md:left-[104px]"
    >
      <h2 className="m-0 px-3 pt-2 pb-1.5 text-sm font-semibold text-fg-soft">Rooms</h2>
      {rooms.data === undefined ? (
        <p className="m-0 px-3 py-2 text-sm text-muted">{rooms.isError ? "Rooms could not load." : "Loading rooms…"}</p>
      ) : rooms.data.length === 0 ? (
        <p className="m-0 px-3 py-2 text-sm text-muted">No rooms yet.</p>
      ) : (
        <ul className="m-0 flex max-h-[60dvh] list-none flex-col overflow-y-auto p-0 scroll-quiet">
          {rooms.data.map((room) => (
            <li key={room.id}>
              <NavLink
                to={`/rooms/${room.id}`}
                onClick={close}
                className={({ isActive }) =>
                  cx(
                    "flex items-center gap-3 rounded-control px-3 py-2 text-sm text-fg no-underline hover:bg-wash-strong hover:text-white",
                    isActive && "bg-accent/18",
                  )
                }
              >
                <Avatar id={room.id} name={room.peer?.displayName ?? room.name} size={30} shape={room.kind === "direct" ? "circle" : "square"} />
                <span className="min-w-0 flex-1 truncate">{room.peer?.displayName ?? room.name}</span>
                {room.callMode === "voice" || room.callMode === "video" ? (
                  <span className="rounded-full bg-coral/16 px-2 py-0.5 text-[11px] font-semibold text-coral-soft">Live</span>
                ) : null}
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </div>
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

function MobileNav({ onAccount }: { readonly onAccount: () => void }) {
  const tab = "flex flex-1 flex-col items-center gap-1 py-2 text-[11px] font-medium text-muted no-underline";
  const active = "!text-white";
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-ink/92 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
    >
      <NavLink to="/" end className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="home" />
        Home
      </NavLink>
      <button type="button" popoverTarget={SWITCHER_ID} className={cx(tab, "cursor-pointer bg-transparent")}>
        <Icon name="rooms" />
        Rooms
      </button>
      <NavLink to="/people" className={({ isActive }) => cx(tab, isActive && active)}>
        <Icon name="people" />
        People
      </NavLink>
      <button type="button" onClick={onAccount} className={cx(tab, "cursor-pointer bg-transparent")}>
        <Icon name="sliders" />
        Account
      </button>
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
