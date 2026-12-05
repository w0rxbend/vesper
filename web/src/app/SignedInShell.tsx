import { CallProvider } from "../features/call/CallProvider.tsx";
import type { Account } from "../lib/api/schemas.ts";
import { AccountDataProvider } from "./accountData.tsx";
import { AppShell } from "./AppShell.tsx";
import { useAttentionSync } from "./reading.ts";
import { AccountContext } from "./session.tsx";
import { SocketProvider } from "./socket.tsx";

/** Everything that exists only while signed in: the account, its local data, the room socket, and the call. */
export default function SignedInShell({ account }: { readonly account: Account }) {
  return (
    <AccountContext value={account}>
      <AccountDataProvider account={account}>
        <SocketProvider>
          <CallProvider>
            <AttentionSync />
            <AppShell />
          </CallProvider>
        </SocketProvider>
      </AccountDataProvider>
    </AccountContext>
  );
}

/** Title count and app badge for the unread total. */
function AttentionSync() {
  useAttentionSync();
  return null;
}
