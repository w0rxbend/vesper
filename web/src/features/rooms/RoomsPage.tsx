import { Navigate } from "react-router";
import { usePageTitle } from "../../app/usePageTitle.ts";
import { useMediaQuery } from "../../ui/useMediaQuery.ts";
import { RoomList } from "./RoomList.tsx";

/** The room list as a full screen on phones. Wider screens show it as the sidebar, so this goes home. */
export default function RoomsPage() {
  usePageTitle("Rooms");
  const wide = useMediaQuery("(min-width: 768px)");
  if (wide) return <Navigate to="/" replace />;
  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <RoomList variant="page" />
    </main>
  );
}
