import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useEffect, useId, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useSelf } from "../../app/session.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import type { ContactRequest, PublicAccount } from "../../lib/api/schemas.ts";
import { SEARCH_MAX } from "../../lib/validate.ts";
import { Avatar } from "../../ui/Avatar.tsx";
import { Button, IconButton } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { EmptyNote, ErrorNote, SkeletonRows } from "../../ui/Notice.tsx";

const SEARCH_DELAY_MS = 250;
const SEARCH_MIN = 2;

export function useContacts() {
  return useQuery({ queryKey: queryKeys.contacts, queryFn: api.contacts });
}

export function useContactRequests() {
  return useQuery({ queryKey: queryKeys.contactRequests, queryFn: api.contactRequests, refetchInterval: 60_000 });
}

export function useBookmarks() {
  return useQuery({ queryKey: queryKeys.bookmarks, queryFn: api.bookmarks });
}

/** Opens (or creates on first open) the direct room with a contact, then shows it. */
export function useOpenDirectRoom() {
  const navigate = useNavigate();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (accountId: string) => api.openDirectRoom(accountId),
    onSuccess: (room) => {
      client.setQueryData(queryKeys.room(room.id), room);
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      void navigate(`/rooms/${room.id}`);
    },
  });
}

function usePeopleRefresh() {
  const client = useQueryClient();
  return () => {
    void client.invalidateQueries({ queryKey: queryKeys.contacts });
    void client.invalidateQueries({ queryKey: queryKeys.contactRequests });
    void client.invalidateQueries({ queryKey: queryKeys.bookmarks });
    void client.invalidateQueries({ queryKey: ["search"] });
  };
}

function PersonRow({ person, children, presence }: { readonly person: PublicAccount; readonly children?: ReactNode; readonly presence?: "online" | "away" }) {
  return (
    <li className="flex items-center gap-3">
      <Avatar id={person.id} name={person.displayName} size={36} {...(presence === undefined ? {} : { presence })} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{person.displayName}</div>
        <div className="truncate text-xs text-muted">@{person.handle}</div>
      </div>
      {children}
    </li>
  );
}

function SectionHeading({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <h3 id={id} className="m-0 text-[13px] font-semibold text-fg-soft">
      {children}
    </h3>
  );
}

/** Find accounts by handle or display name and send a contact request or bookmark them. */
export function ContactSearch() {
  const self = useSelf();
  const inputId = useId();
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    const handle = window.setTimeout(() => setDebounced(deferred), SEARCH_DELAY_MS);
    return () => window.clearTimeout(handle);
  }, [deferred]);
  const active = debounced.length >= SEARCH_MIN;
  const hits = useQuery({
    queryKey: queryKeys.search(debounced),
    queryFn: ({ signal }) => api.searchAccounts(debounced, signal),
    enabled: active,
    staleTime: 30_000,
  });
  const contacts = useContacts();
  const requests = useContactRequests();
  const contactIds = new Set((contacts.data ?? []).map((contact) => contact.id));
  const allRequests = requests.data ?? [];
  const sentTo = new Set(allRequests.filter((request) => request.fromId === self.id && request.status === "pending").map((r) => r.toId));
  const incoming = new Map(allRequests.filter((request) => request.toId === self.id && request.status === "pending").map((r) => [r.fromId, r]));

  return (
    <section aria-labelledby={`${inputId}-heading`} className="flex flex-col gap-3">
      <h3 id={`${inputId}-heading`} className="sr-only">
        Find people
      </h3>
      <label htmlFor={inputId} className="text-[13px] text-muted">
        Find by handle or display name
      </label>
      <div className="relative">
        <Icon name="search" size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-faint" />
        <input
          id={inputId}
          type="search"
          value={query}
          maxLength={SEARCH_MAX}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="@handle"
          autoComplete="off"
          spellCheck={false}
          className="h-12 w-full rounded-control border border-white/10 bg-wash-strong ps-10 pe-3.5 text-sm text-fg outline-none placeholder:text-faint focus:border-accent focus:shadow-[0_0_0_4px_rgb(124_92_255/0.25)]"
        />
      </div>
      <div aria-live="polite">
        {!active ? null : hits.isPending ? (
          <p className="m-0 text-sm text-muted">Searching…</p>
        ) : hits.isError ? (
          <ErrorNote>{messageOf(hits.error)}</ErrorNote>
        ) : hits.data.length === 0 ? (
          <p className="m-0 text-sm text-muted">No account matches “{debounced}”.</p>
        ) : (
          <ul aria-label="Search results" className="m-0 flex list-none flex-col gap-3 p-0">
            {hits.data.map((person) => (
              <PersonRow key={person.id} person={person}>
                <SearchAction
                  person={person}
                  isSelf={person.id === self.id}
                  isContact={contactIds.has(person.id)}
                  requested={sentTo.has(person.id)}
                  incoming={incoming.get(person.id)}
                />
              </PersonRow>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

type SearchActionProps = {
  readonly person: PublicAccount;
  readonly isSelf: boolean;
  readonly isContact: boolean;
  readonly requested: boolean;
  readonly incoming: ContactRequest | undefined;
};

function SearchAction({ person, isSelf, isContact, requested, incoming }: SearchActionProps) {
  const refresh = usePeopleRefresh();
  const openRoom = useOpenDirectRoom();
  const ask = useMutation({ mutationFn: () => api.requestContact(person.id), onSuccess: refresh });
  const accept = useMutation({ mutationFn: (id: string) => api.acceptContactRequest(id), onSuccess: refresh });
  const pin = useMutation({ mutationFn: () => api.bookmarkAccount(person.id), onSuccess: refresh });
  const error = ask.error ?? accept.error ?? pin.error ?? openRoom.error;
  if (isSelf) return <span className="text-xs text-muted">You</span>;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-1.5">
        {isContact ? (
          <IconButton icon="rooms" label={`Open direct room with ${person.displayName}`} size="sm" onClick={() => openRoom.mutate(person.id)} />
        ) : incoming !== undefined ? (
          <Button size="sm" tone="primary" busy={accept.isPending} onClick={() => accept.mutate(incoming.id)}>
            Accept
          </Button>
        ) : requested || ask.isSuccess ? (
          <span className="px-1 text-xs text-muted">Requested</span>
        ) : (
          <Button size="sm" tone="primary" busy={ask.isPending} onClick={() => ask.mutate()}>
            Add contact
          </Button>
        )}
        <IconButton
          icon="pin"
          label={pin.isSuccess ? `${person.displayName} is bookmarked` : `Bookmark ${person.displayName}`}
          size="sm"
          disabled={pin.isPending || pin.isSuccess}
          onClick={() => pin.mutate()}
        />
      </div>
      {error === null ? null : <span role="alert" className="text-xs text-coral-soft">{messageOf(error)}</span>}
    </div>
  );
}

/** Contact requests waiting on this account. */
export function ContactRequests() {
  const self = useSelf();
  const requests = useContactRequests();
  const incoming = (requests.data ?? []).filter((request) => request.toId === self.id && request.status === "pending");
  if (requests.isPending || incoming.length === 0) return null;
  return (
    <section aria-labelledby="contact-requests" className="flex flex-col gap-2.5">
      <SectionHeading id="contact-requests">Contact requests</SectionHeading>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {incoming.map((request) => (
          <RequestRow key={request.id} request={request} />
        ))}
      </ul>
    </section>
  );
}

function RequestRow({ request }: { readonly request: ContactRequest }) {
  const refresh = usePeopleRefresh();
  const accept = useMutation({ mutationFn: () => api.acceptContactRequest(request.id), onSuccess: refresh });
  const decline = useMutation({ mutationFn: () => api.declineContactRequest(request.id), onSuccess: refresh });
  const person: PublicAccount = {
    id: request.fromId,
    handle: request.handle ?? "unknown",
    displayName: request.displayName ?? "Someone",
  };
  const error = accept.error ?? decline.error;
  return (
    <PersonRow person={person}>
      <div className="flex flex-col items-end gap-1">
        <div className="flex gap-1.5">
          <Button size="sm" tone="quiet" busy={decline.isPending} disabled={accept.isPending} onClick={() => decline.mutate()}>
            Decline
          </Button>
          <Button size="sm" tone="primary" busy={accept.isPending} disabled={decline.isPending} onClick={() => accept.mutate()}>
            Accept
          </Button>
        </div>
        {error === null ? null : <span role="alert" className="text-xs text-coral-soft">{messageOf(error)}</span>}
      </div>
    </PersonRow>
  );
}

/** Contacts with a button to open the direct room; `manage` adds removal. */
export function ContactList({ manage = false }: { readonly manage?: boolean }) {
  const contacts = useContacts();
  const openRoom = useOpenDirectRoom();
  const [removing, setRemoving] = useState<PublicAccount | null>(null);
  return (
    <section aria-labelledby="contacts-heading" className="flex flex-col gap-3">
      <SectionHeading id="contacts-heading">Contacts</SectionHeading>
      {contacts.isPending ? (
        <SkeletonRows count={3} label="Loading contacts" />
      ) : contacts.isError ? (
        <ErrorNote>{messageOf(contacts.error)}</ErrorNote>
      ) : contacts.data.length === 0 ? (
        <EmptyNote>No contacts yet. Search for someone’s handle and send a contact request; rooms open once you both accept.</EmptyNote>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {contacts.data.map((contact) => (
            <PersonRow key={contact.id} person={contact}>
              <IconButton
                icon="rooms"
                size="sm"
                label={`Open direct room with ${contact.displayName}`}
                disabled={openRoom.isPending}
                onClick={() => openRoom.mutate(contact.id)}
              />
              {manage ? <IconButton icon="trash" size="sm" label={`Remove ${contact.displayName} from contacts`} onClick={() => setRemoving(contact)} /> : null}
            </PersonRow>
          ))}
        </ul>
      )}
      {openRoom.isError ? <ErrorNote>{messageOf(openRoom.error)}</ErrorNote> : null}
      <RemoveContactDialog contact={removing} onClose={() => setRemoving(null)} />
    </section>
  );
}

function RemoveContactDialog({ contact, onClose }: { readonly contact: PublicAccount | null; readonly onClose: () => void }) {
  const refresh = usePeopleRefresh();
  const remove = useMutation({
    mutationFn: (accountId: string) => api.removeContact(accountId),
    onSuccess: () => {
      refresh();
      onClose();
    },
  });
  return (
    <Dialog
      open={contact !== null}
      title={`Remove ${contact?.displayName ?? "contact"}?`}
      description="You both stay in the rooms you already share. Neither of you can invite the other to a new room until you are contacts again."
      onClose={onClose}
      locked={remove.isPending}
    >
      {remove.isError ? <ErrorNote>{messageOf(remove.error)}</ErrorNote> : null}
      <div className="flex justify-end gap-3">
        <Button tone="quiet" onClick={onClose} disabled={remove.isPending}>
          Keep contact
        </Button>
        <Button tone="danger" busy={remove.isPending} onClick={() => contact !== null && remove.mutate(contact.id)}>
          Remove contact
        </Button>
      </div>
    </Dialog>
  );
}

/** Accounts this person pinned. A pin on a non-contact offers the contact request. */
export function AccountBookmarks() {
  const bookmarks = useBookmarks();
  const contacts = useContacts();
  const refresh = usePeopleRefresh();
  const unpin = useMutation({ mutationFn: (id: string) => api.removeBookmark(id), onSuccess: refresh });
  const ask = useMutation({ mutationFn: (accountId: string) => api.requestContact(accountId), onSuccess: refresh });
  const pins = (bookmarks.data ?? []).filter((row) => row.kind === "account");
  const contactIds = new Set((contacts.data ?? []).map((contact) => contact.id));
  if (pins.length === 0) return null;
  return (
    <section aria-labelledby="pinned-people" className="flex flex-col gap-3">
      <SectionHeading id="pinned-people">Bookmarked people</SectionHeading>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {pins.map((pin) => (
          <PersonRow key={pin.id} person={{ id: pin.accountId, handle: pin.handle ?? "unknown", displayName: pin.displayName ?? "Account" }}>
            {contactIds.has(pin.accountId) ? null : (
              <Button size="sm" tone="ghost" busy={ask.isPending && ask.variables === pin.accountId} onClick={() => ask.mutate(pin.accountId)}>
                Add contact
              </Button>
            )}
            <IconButton icon="close" size="sm" label={`Remove bookmark on ${pin.displayName ?? "account"}`} onClick={() => unpin.mutate(pin.id)} />
          </PersonRow>
        ))}
      </ul>
      {unpin.isError || ask.isError ? <ErrorNote>{messageOf(unpin.error ?? ask.error)}</ErrorNote> : null}
    </section>
  );
}
