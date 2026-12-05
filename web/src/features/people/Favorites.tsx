import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { useNavigate } from "react-router";
import { usePersonCard } from "../../app/directory.ts";
import { useSettings } from "../../app/settings.ts";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { Bookmark } from "../../lib/api/schemas.ts";
import { PRESENCE_LABEL } from "../../ui/Avatar.tsx";
import { Button, IconButton } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Icon } from "../../ui/Icon.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { useCall } from "../call/CallProvider.tsx";
import { readDevicePreference } from "../call/devices.ts";
import { PersonAvatar } from "./PersonAvatar.tsx";
import { useBookmarks, useOpenDirectRoom } from "./people.tsx";

export type AccountBookmark = Extract<Bookmark, { kind: "account" }>;

/** Favorite accounts: the account bookmarks, in the order the server lists them. */
export function useFavorites(): { readonly favorites: readonly AccountBookmark[]; readonly isPending: boolean } {
  const bookmarks = useBookmarks();
  return {
    favorites: (bookmarks.data ?? []).filter((row): row is AccountBookmark => row.kind === "account"),
    isPending: bookmarks.isPending,
  };
}

/**
 * The favorite star for an account card, contact, or search result. Starring adds an account
 * bookmark; unstarring removes it.
 */
export function StarToggle({ accountId, name }: { readonly accountId: string; readonly name: string }) {
  const client = useQueryClient();
  const { favorites, isPending } = useFavorites();
  const existing = favorites.find((row) => row.accountId === accountId);
  const starred = existing !== undefined;
  const toggle = useMutation({
    mutationFn: () => (existing === undefined ? api.bookmarkAccount(accountId) : api.removeBookmark(existing.id)),
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.bookmarks }),
  });
  return (
    <IconButton
      icon="star"
      size="sm"
      label={starred ? `Remove ${name} from favorites` : `Add ${name} to favorites`}
      aria-pressed={starred}
      disabled={isPending || toggle.isPending}
      onClick={() => toggle.mutate()}
      filled={starred}
      className={cx(starred && "!border-amber/50 !text-amber")}
    />
  );
}

/** Starts a voice call with a favorite in one click: opens (or creates) the direct room and joins. */
function useQuickCall() {
  const call = useCall();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { joinMuted } = useSettings().calls;
  return useMutation({
    mutationFn: async (favorite: AccountBookmark) => {
      const roomId = favorite.directRoomId ?? (await api.openDirectRoom(favorite.accountId)).id;
      return { roomId, name: favorite.displayName ?? favorite.handle ?? "Call" };
    },
    onSuccess: ({ roomId, name }) => {
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      void navigate(`/rooms/${roomId}`);
      const preference = readDevicePreference();
      void call.startNow(
        { roomId, roomName: name, mode: "voice", intent: "start" },
        { micOn: !joinMuted, cameraOn: false, micId: preference.micId, cameraId: preference.cameraId },
      );
    },
  });
}

/** A row of favorite accounts with presence, status text, and one-click message and call buttons. */
export function FavoritesStrip({ className }: { readonly className?: string }) {
  const headingId = useId();
  const navigate = useNavigate();
  const { favorites, isPending } = useFavorites();
  const openRoom = useOpenDirectRoom();
  const quickCall = useQuickCall();
  const error = openRoom.error ?? quickCall.error;
  return (
    <section aria-labelledby={headingId} className={cx("flex flex-col gap-3", className)}>
      <h2 id={headingId} className="m-0 flex items-center gap-2 text-lg font-semibold">
        <Icon name="star" size={18} className="text-amber" />
        Favorites
      </h2>
      {isPending ? (
        <div role="status" aria-label="Loading favorites" className="flex gap-3 overflow-hidden">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="h-[132px] w-[200px] shrink-0 animate-pulse rounded-card bg-wash motion-reduce:animate-none" />
          ))}
        </div>
      ) : favorites.length === 0 ? (
        <p className="m-0 rounded-control border border-dashed border-line-strong px-4 py-3.5 text-sm text-muted">
          Star people in your contacts or in search to keep them here, one click from a message or a call.
        </p>
      ) : (
        <ul className="m-0 -mx-1 flex list-none snap-x gap-3 overflow-x-auto px-1 pb-1.5 scroll-quiet">
          {favorites.map((favorite) => (
            <FavoriteCard
              key={favorite.id}
              favorite={favorite}
              busy={openRoom.isPending || quickCall.isPending}
              onMessage={() => (favorite.directRoomId === null ? openRoom.mutate(favorite.accountId) : void navigate(`/rooms/${favorite.directRoomId}`))}
              onCall={() => quickCall.mutate(favorite)}
            />
          ))}
        </ul>
      )}
      {error === null ? null : <ErrorNote>{messageOf(error)}</ErrorNote>}
    </section>
  );
}

type FavoriteCardProps = {
  readonly favorite: AccountBookmark;
  readonly busy: boolean;
  readonly onMessage: () => void;
  readonly onCall: () => void;
};

function FavoriteCard({ favorite, busy, onMessage, onCall }: FavoriteCardProps) {
  const card = usePersonCard(favorite.accountId);
  const name = favorite.displayName ?? favorite.handle ?? "Account";
  const presence = card.presence ?? favorite.presence;
  const status = card.statusText ?? favorite.statusText ?? (presence === null ? `@${favorite.handle ?? "unknown"}` : PRESENCE_LABEL[presence]);
  const contact = favorite.isContact !== false;
  return (
    <li className="flex w-[200px] shrink-0 snap-start flex-col gap-3 rounded-card border border-line bg-wash p-3.5">
      <div className="flex items-center gap-3">
        <PersonAvatar id={favorite.accountId} name={name} avatarUrl={favorite.avatarUrl} size={44} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{name}</div>
          <div className="truncate text-xs text-muted">
            {presence === null ? null : <span className="sr-only">{`${PRESENCE_LABEL[presence]}. `}</span>}
            {status}
          </div>
        </div>
      </div>
      {contact ? (
        <div className="flex gap-2">
          <IconButton
            icon="rooms"
            size="sm"
            label={`Message ${name}`}
            disabled={busy}
            onClick={onMessage}
            className="flex-1 !w-auto"
          />
          <IconButton icon="phone" size="sm" label={`Call ${name}`} disabled={busy} onClick={onCall} className="flex-1 !w-auto" />
        </div>
      ) : (
        <AddContact accountId={favorite.accountId} />
      )}
    </li>
  );
}

/** Favorites who are not contacts yet can be asked; rooms and calls open once they accept. */
function AddContact({ accountId }: { readonly accountId: string }) {
  const client = useQueryClient();
  const ask = useMutation({
    mutationFn: () => api.requestContact(accountId),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.contactRequests }),
  });
  if (ask.isSuccess) return <p className="m-0 py-2 text-xs text-muted">Contact request sent.</p>;
  return (
    <div className="flex flex-col gap-1">
      <Button size="sm" tone="ghost" busy={ask.isPending} onClick={() => ask.mutate()}>
        Add contact
      </Button>
      {ask.isError ? <span role="alert" className="text-xs text-coral-soft">{messageOf(ask.error)}</span> : null}
    </div>
  );
}
