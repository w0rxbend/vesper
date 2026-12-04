import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useSelf, useSignOut } from "../../app/session.tsx";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import { displayNameRule } from "../../lib/validate.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";
import { useCall } from "../call/CallProvider.tsx";

/** Account card: change the display name, see the handle, sign out. */
export function AccountDialog({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  return (
    <Dialog open={open} title="Your account" description="Your email is never shown to other people." onClose={onClose}>
      {open ? <AccountForm onClose={onClose} /> : null}
    </Dialog>
  );
}

function AccountForm({ onClose }: { readonly onClose: () => void }) {
  const self = useSelf();
  const client = useQueryClient();
  const call = useCall();
  const signOut = useSignOut();
  const [name, setName] = useState(self.displayName);
  const [touched, setTouched] = useState(false);
  const rename = useMutation({
    mutationFn: (displayName: string) => api.renameAccount(displayName),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: queryKeys.account });
      onClose();
    },
  });
  const nameError = touched ? displayNameRule(name) : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (displayNameRule(name) === null) rename.mutate(name.trim());
  };

  return (
    <div className="flex flex-col gap-6">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted">Handle</dt>
        <dd className="m-0 font-medium">@{self.handle}</dd>
        <dt className="text-muted">Email</dt>
        <dd className="m-0 truncate font-medium">{self.email}</dd>
      </dl>
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <Field
          label="Display name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onBlur={() => setTouched(true)}
          error={nameError}
          autoComplete="nickname"
          maxLength={40}
          hint="Shown to your contacts and in rooms."
        />
        {rename.isError ? <ErrorNote>{messageOf(rename.error)}</ErrorNote> : null}
        <Button type="submit" tone="primary" busy={rename.isPending} className="self-start" disabled={name.trim() === self.displayName}>
          Save name
        </Button>
      </form>
      <div className="border-t border-line pt-5">
        <Button
          tone="ghost"
          icon="signOut"
          onClick={() => {
            void call.leave();
            void signOut();
          }}
        >
          Sign out
        </Button>
      </div>
    </div>
  );
}
