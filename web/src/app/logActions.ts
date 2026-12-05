import type { QueryClient } from "@tanstack/react-query";
import type { DeletionMark } from "../lib/api/schemas.ts";
import { accountDataOf, reportBackground } from "./accountData.tsx";
import { dropFromLog, patchInLog } from "./roomLog.ts";

// Changes made by the person's own actions: shown at once and written to the cache, so a later
// re-read of the cache keeps them.

export function removeMessage(client: QueryClient, roomId: string, messageId: string): void {
  dropFromLog(client, roomId, messageId);
  accountDataOf(client)?.cache.write(roomId, { deletedIds: [messageId] }).catch(reportBackground);
}

export function setDeletionMark(client: QueryClient, roomId: string, messageId: string, mark: DeletionMark | null): void {
  const change = <T extends { deletionRequest: DeletionMark | null }>(row: T): T => ({ ...row, deletionRequest: mark });
  patchInLog(client, roomId, messageId, change);
  accountDataOf(client)?.cache.patch(messageId, change).catch(reportBackground);
}
