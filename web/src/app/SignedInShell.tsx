import { CallProvider } from "../features/call/CallProvider.tsx";
import type { Account } from "../lib/api/schemas.ts";
import { AppShell } from "./AppShell.tsx";
import { AccountContext } from "./session.tsx";
import { SocketProvider } from "./socket.tsx";

/** Everything that exists only while signed in: the account, the room socket, and the call. */
export default function SignedInShell({ account }: { readonly account: Account }) {
  return (
    <AccountContext value={account}>
      <SocketProvider>
        <CallProvider>
          <AppShell />
        </CallProvider>
      </SocketProvider>
    </AccountContext>
  );
}
