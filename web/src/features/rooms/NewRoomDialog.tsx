import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { api, queryKeys } from "../../lib/api/client.ts";
import { messageOf } from "../../lib/api/http.ts";
import { ROOM_NAME_MAX, roomNameRule } from "../../lib/validate.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { ErrorNote } from "../../ui/Notice.tsx";

/** Names and creates a group room, then opens it. */
export function NewRoomDialog({ open, onClose }: { readonly open: boolean; readonly onClose: () => void }) {
  return (
    <Dialog open={open} title="New room" description="A room stays when it is empty. Invite up to seven contacts after it is made." onClose={onClose}>
      {open ? <NewRoomForm onClose={onClose} /> : null}
    </Dialog>
  );
}

function NewRoomForm({ onClose }: { readonly onClose: () => void }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const create = useMutation({
    mutationFn: (roomName: string) => api.createRoom(roomName),
    onSuccess: (room) => {
      void client.invalidateQueries({ queryKey: queryKeys.rooms });
      onClose();
      void navigate(`/rooms/${room.id}`);
    },
  });
  const error = touched ? roomNameRule(name) : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (roomNameRule(name) === null) create.mutate(name.trim());
  };
  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Field
        label="Room name"
        value={name}
        onChange={(event) => setName(event.target.value)}
        onBlur={() => setTouched(true)}
        error={error}
        maxLength={ROOM_NAME_MAX}
        placeholder="Design sprint"
        autoFocus
        required
      />
      {create.isError ? <ErrorNote>{messageOf(create.error)}</ErrorNote> : null}
      <div className="flex justify-end gap-3">
        <Button tone="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" tone="primary" busy={create.isPending}>
          Create room
        </Button>
      </div>
    </form>
  );
}
