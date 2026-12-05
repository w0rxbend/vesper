import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type FormEvent } from "react";
import { useSelf } from "../../app/session.tsx";
import { api, queryKeys, type ProfileChange } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import { ACCENTS, type Account, type AccountStatus } from "../../lib/api/schemas.ts";
import { DISPLAY_NAME_MAX, displayNameRule } from "../../lib/validate.ts";
import { Avatar, PresenceDot } from "../../ui/Avatar.tsx";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { AvatarCropper } from "./AvatarCropper.tsx";
import { SettingsSection } from "./controls.tsx";

const STATUS_TEXT_MAX = 80;
const AVATAR_TYPES = "image/png,image/jpeg,image/webp";
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

const STATUSES: readonly { readonly value: AccountStatus; readonly label: string; readonly description: string }[] = [
  { value: "online", label: "Online", description: "Shown as online while Vesper is open." },
  { value: "idle", label: "Idle", description: "Around, but slow to answer." },
  { value: "dnd", label: "Do not disturb", description: "Shown to others; rings still reach you." },
  { value: "invisible", label: "Invisible", description: "Appear offline while you use Vesper." },
];

const ACCENT_NAMES: Record<(typeof ACCENTS)[number], string> = {
  "#7c5cff": "Violet",
  "#ff4d6d": "Coral",
  "#34d399": "Mint",
  "#ffb04a": "Amber",
  "#38bdf8": "Sky",
  "#f472b6": "Pink",
  "#a3e635": "Lime",
  "#e2e8f0": "Silver",
};

/**
 * Profile changes go to PATCH /api/account. The account copy updates at once (the accent and
 * status show right away) and goes back if the server refuses.
 */
function useProfileUpdate() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (change: ProfileChange) => api.updateProfile(change),
    onMutate: async (change) => {
      await client.cancelQueries({ queryKey: queryKeys.account });
      const before = client.getQueryData<Account | null>(queryKeys.account);
      if (before != null) client.setQueryData<Account>(queryKeys.account, { ...before, ...change });
      return { before };
    },
    onError: (_error, _change, context) => {
      if (context?.before !== undefined) client.setQueryData(queryKeys.account, context.before);
    },
    onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.account }),
  });
}

/** Picture, display name, status, status text, and accent color. */
export function ProfileSection() {
  return (
    <div className="flex flex-col gap-5">
      <PictureCard />
      <NameCard />
      <StatusCard />
      <AccentCard />
    </div>
  );
}

function PictureCard() {
  const self = useSelf();
  const client = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const remove = useMutation({
    mutationFn: () => api.deleteAvatar(),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.account }),
  });

  const pick = (chosen: File | undefined) => {
    setProblem(null);
    if (chosen === undefined) return;
    if (!AVATAR_TYPES.split(",").includes(chosen.type)) {
      setProblem("Use a PNG, JPEG, or WebP picture.");
      return;
    }
    setFile(chosen);
  };

  const upload = async (image: Blob) => {
    if (image.size > AVATAR_MAX_BYTES) throw new Error("The framed picture is larger than 2 MB. Zoom in a little or use a smaller picture.");
    await api.uploadAvatar(image);
    await client.invalidateQueries({ queryKey: queryKeys.account });
    setFile(null);
  };

  return (
    <SettingsSection title="Picture" description="Shown to your contacts and the people in your rooms.">
      <div className="flex flex-wrap items-center gap-5">
        <Avatar id={self.id} name={self.displayName} src={self.avatarUrl} size={88} />
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" tone="primary" icon="upload" onClick={() => inputRef.current?.click()}>
              {self.avatarUrl === null ? "Upload a picture" : "Change picture"}
            </Button>
            {self.avatarUrl === null ? null : (
              <Button size="sm" tone="ghost" busy={remove.isPending} onClick={() => remove.mutate()}>
                Remove
              </Button>
            )}
          </div>
          <p className="m-0 text-xs text-muted">PNG, JPEG, or WebP. You frame it as a square next.</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          accept={AVATAR_TYPES}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => {
            pick(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </div>
      {problem === null ? null : <ErrorNote>{problem}</ErrorNote>}
      {remove.isError ? <ErrorNote>{messageOf(remove.error)}</ErrorNote> : null}
      <AvatarCropper
        file={file}
        onCancel={() => setFile(null)}
        onCropped={async (image) => {
          try {
            await upload(image);
          } catch (error) {
            throw error instanceof Error ? new Error(messageOf(error)) : error;
          }
        }}
      />
    </SettingsSection>
  );
}

function NameCard() {
  const self = useSelf();
  const profile = useProfileUpdate();
  const [name, setName] = useState(self.displayName);
  const [statusText, setStatusText] = useState(self.statusText ?? "");
  const [touched, setTouched] = useState(false);
  const nameError = touched ? displayNameRule(name) : null;
  const changed = name.trim() !== self.displayName || statusText.trim() !== (self.statusText ?? "");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (displayNameRule(name) !== null) return;
    profile.mutate({ displayName: name.trim(), statusText: statusText.trim() });
  };

  return (
    <SettingsSection title="Name and status text">
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted">Handle</dt>
          <dd className="m-0 font-medium">@{self.handle}</dd>
          <dt className="text-muted">Email</dt>
          <dd className="m-0 truncate font-medium">{self.email}</dd>
        </dl>
        <Field
          label="Display name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setTouched(true)}
          error={nameError}
          autoComplete="nickname"
          maxLength={DISPLAY_NAME_MAX}
          hint="Shown to your contacts and in rooms."
        />
        <Field
          label="Status text"
          value={statusText}
          onChange={(event) => setStatusText(event.target.value)}
          maxLength={STATUS_TEXT_MAX}
          placeholder="In the studio until 4"
          hint={`${statusText.length} of ${STATUS_TEXT_MAX} characters. Your contacts see it next to your name.`}
        />
        {profile.isError ? <ErrorNote>{messageOf(profile.error)}</ErrorNote> : null}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" tone="primary" busy={profile.isPending} disabled={!changed}>
            Save
          </Button>
          {statusText.length > 0 ? (
            <Button tone="quiet" onClick={() => setStatusText("")}>
              Clear status text
            </Button>
          ) : null}
          {profile.isSuccess && !changed ? (
            <span role="status" className="text-xs text-mint-soft">
              Saved.
            </span>
          ) : null}
        </div>
      </form>
    </SettingsSection>
  );
}

function StatusCard() {
  const self = useSelf();
  const profile = useProfileUpdate();
  const name = useId();
  return (
    <SettingsSection title="Status">
      <fieldset className="m-0 grid gap-2.5 border-0 p-0 sm:grid-cols-2">
        <legend className="sr-only">Status</legend>
        {STATUSES.map((status) => {
          const selected = self.status === status.value;
          return (
            <label
              key={status.value}
              className={cx(
                "flex cursor-pointer items-start gap-3 rounded-control border p-3 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-soft",
                selected ? "border-accent bg-accent/14" : "border-line-strong bg-wash hover:bg-wash-strong",
              )}
            >
              <input type="radio" name={name} checked={selected} onChange={() => profile.mutate({ status: status.value })} className="sr-only" />
              <span aria-hidden="true" className="relative mt-0.5 size-4 shrink-0">
                <PresenceDot presence={status.value === "invisible" ? "offline" : status.value} size={40} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-fg">{status.label}</span>
                <span className="block text-xs leading-snug text-muted">{status.description}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {profile.isError ? <ErrorNote>{messageOf(profile.error)}</ErrorNote> : null}
    </SettingsSection>
  );
}

function AccentCard() {
  const self = useSelf();
  const profile = useProfileUpdate();
  const name = useId();
  const current = (self.accent ?? ACCENTS[0]).toLowerCase();
  return (
    <SettingsSection title="Accent color" description="Colors buttons, highlights, and your messages. Vesper adjusts it per theme so text stays readable.">
      <fieldset className="m-0 flex flex-wrap gap-3 border-0 p-0">
        <legend className="sr-only">Accent color</legend>
        {ACCENTS.map((accent) => {
          const selected = current === accent;
          return (
            <label key={accent} className="group flex cursor-pointer flex-col items-center gap-1.5">
              <input type="radio" name={name} checked={selected} onChange={() => profile.mutate({ accent })} className="peer sr-only" />
              <span
                aria-hidden="true"
                className={cx(
                  "grid size-11 place-items-center rounded-full border-2 transition-transform peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent-soft group-hover:scale-105",
                  selected ? "border-fg" : "border-transparent",
                )}
                style={{ background: accent }}
              >
                {selected ? <span className="size-3 rounded-full border-2 border-white bg-black/40" /> : null}
              </span>
              <span className={cx("text-xs", selected ? "font-semibold text-fg" : "text-muted")}>{ACCENT_NAMES[accent]}</span>
            </label>
          );
        })}
      </fieldset>
      {profile.isError ? <ErrorNote>{messageOf(profile.error)}</ErrorNote> : null}
    </SettingsSection>
  );
}
