import { QueryClientProvider } from "@tanstack/react-query";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { createBrowserRouter, Link, Navigate, RouterProvider, useLocation } from "react-router";
import { SignInPage } from "../features/auth/SignInPage.tsx";
import { messageOf } from "../lib/api/http.ts";
import { safeNext } from "../lib/redirect.ts";
import { Button } from "../ui/Button.tsx";
import { Logo } from "../ui/Logo.tsx";
import { createQueryClient } from "./queryClient.ts";
import { useAccountQuery } from "./session.tsx";

// Sign-in loads without LiveKit: the signed-in shell (which owns the call) and its pages are separate chunks.
const SignedInShell = lazy(() => import("./SignedInShell.tsx"));
const HomePage = lazy(() => import("../features/home/HomePage.tsx"));
const RoomPage = lazy(() => import("../features/room/RoomPage.tsx"));
const PeoplePage = lazy(() => import("../features/people/PeoplePage.tsx"));

const router = createBrowserRouter([
  { path: "/signin", element: <SignedOutOnly /> },
  {
    path: "/",
    element: <SignedInOnly />,
    children: [
      { index: true, element: <Lazy><HomePage /></Lazy> },
      { path: "rooms/:roomId", element: <Lazy><RoomPage /></Lazy> },
      { path: "people", element: <Lazy><PeoplePage /></Lazy> },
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

function SignedInOnly() {
  const account = useAccountQuery();
  const location = useLocation();
  if (account.isPending) return <Splash message="Checking your session…" />;
  if (account.isError) return <Splash message={messageOf(account.error)} onRetry={() => void account.refetch()} />;
  if (account.data === null) {
    const next = `${location.pathname}${location.search}`;
    return <Navigate to={next === "/" ? "/signin" : `/signin?next=${encodeURIComponent(next)}`} replace />;
  }
  return (
    <Suspense fallback={<Splash message="Opening Vesper…" />}>
      <SignedInShell account={account.data} />
    </Suspense>
  );
}

function SignedOutOnly() {
  const account = useAccountQuery();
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
