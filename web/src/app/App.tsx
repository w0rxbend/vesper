import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { createBrowserRouter, Link, Navigate, RouterProvider, useLocation } from "react-router";
import { SignInPage } from "../features/auth/SignInPage.tsx";
import { messageOf } from "../lib/api/http.ts";
import { safeNext } from "../lib/redirect.ts";
import { Button } from "../ui/Button.tsx";
import { Logo } from "../ui/Logo.tsx";
import { createQueryClient } from "./queryClient.ts";
import { useAccountQuery, useCachedAccountQuery, useForgetLastSession } from "./session.tsx";

// Sign-in loads without LiveKit: the signed-in shell (which owns the call) and its pages are separate chunks.
const HomePage = lazy(() => import("../features/home/HomePage.tsx"));
const RoomPage = lazy(() => import("../features/room/RoomPage.tsx"));
const PeoplePage = lazy(() => import("../features/people/PeoplePage.tsx"));
const RoomsPage = lazy(() => import("../features/rooms/RoomsPage.tsx"));
const SettingsPage = lazy(() => import("../features/settings/SettingsPage.tsx"));

const router = createBrowserRouter([
  { path: "/signin", element: <SignedOutOnly /> },
  {
    path: "/",
    element: <SignedInOnly />,
    children: [
      { index: true, element: <Lazy><HomePage /></Lazy> },
      { path: "rooms/:roomId", element: <Lazy><RoomPage /></Lazy> },
      { path: "people", element: <Lazy><PeoplePage /></Lazy> },
      { path: "rooms", element: <Lazy><RoomsPage /></Lazy> },
      { path: "settings/:section?", element: <Lazy><SettingsPage /></Lazy> },
      { path: "*", element: <NotFound /> },
    ],
  },
]);

export function App() {
  const [client] = useState(createQueryClient);
  return (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

/**
 * A warm start opens the shell with the account cached in IndexedDB while the server check runs;
 * a 401 from that check then redirects to sign-in (and deletes the cached data, see session.tsx).
 */
function SignedInOnly() {
  const account = useAccountQuery();
  const cached = useCachedAccountQuery();
  const shell = useSignedInShell();
  const location = useLocation();
  if (account.data === null) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`} replace />;
  }
  const current = account.data ?? cached.data ?? null;
  if (current === null) {
    if (account.isError && !cached.isPending) return <Splash message={messageOf(account.error)} onRetry={() => void account.refetch()} />;
    return <Splash message="Checking your session…" />;
  }
  if (shell.isError) return <Splash message={messageOf(shell.error)} onRetry={() => void shell.refetch()} />;
  if (shell.data === undefined) return <Splash message="Opening Vesper…" />;
  const { Shell } = shell.data;
  return <Shell key={current.id} account={current} />;
}

/**
 * The signed-in shell chunk, loaded as soon as a signed-in route mounts so it downloads alongside
 * the session check. This is a query rather than lazy() + Suspense on purpose: once a Suspense
 * fallback has shown, React holds the real content back for about 300 ms, which alone would spend
 * the warm-start budget.
 */
function useSignedInShell() {
  return useQuery({
    queryKey: SHELL_CHUNK_KEY,
    queryFn: async () => ({ Shell: (await import("./SignedInShell.tsx")).default }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
}

const SHELL_CHUNK_KEY = ["chunk", "signed-in-shell"] as const;

function SignedOutOnly() {
  const account = useAccountQuery();
  useForgetLastSession(account.data === null);
  if (account.isPending) return <Splash message="Checking your session…" />;
  if (account.data !== null && account.data !== undefined) return <Navigate to={safeNext(window.location.search)} replace />;
  return <SignInPage />;
}

function Lazy({ children }: { readonly children: ReactNode }) {
  return <Suspense fallback={<div role="status" className="p-8 text-sm text-muted">Loading…</div>}>{children}</Suspense>;
}

function Splash({ message, onRetry }: { readonly message: string; readonly onRetry?: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <div role="status" className="flex flex-col items-center gap-4 text-center">
        <Logo size={56} className="motion-safe:animate-pulse" />
        <p className="m-0 text-sm text-fg-soft">{message}</p>
        {onRetry === undefined ? null : (
          <Button tone="pearl" onClick={onRetry} icon="refresh">
            Try again
          </Button>
        )}
      </div>
    </main>
  );
}

function NotFound() {
  return (
    <main className="grid flex-1 place-items-center p-8 text-center">
      <div className="flex flex-col items-center gap-3">
        <h1 className="m-0 text-2xl font-semibold">Nothing here</h1>
        <p className="m-0 text-sm text-muted">That page does not exist.</p>
        <Link to="/" className="font-semibold">
          Go to your rooms
        </Link>
      </div>
    </main>
  );
}
