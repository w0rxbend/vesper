import { usePageTitle } from "../../app/usePageTitle.ts";
import { FavoritesStrip } from "./Favorites.tsx";
import { ContactList, ContactRequests, ContactSearch } from "./people.tsx";

export default function PeoplePage() {
  usePageTitle("People");
  return (
    <main className="min-h-0 flex-1 overflow-y-auto px-5 py-6 scroll-quiet md:px-8 md:py-8">
      <div className="mx-auto flex max-w-5xl flex-col gap-8">
        <header>
          <h1 className="m-0 text-[34px] font-semibold tracking-[-0.02em]">People</h1>
          <p className="mt-1 mb-0 text-sm text-muted">Contacts come first. Once you both accept, you can open a direct room or invite each other to rooms.</p>
        </header>
        <FavoritesStrip />
        <div className="grid gap-8 lg:grid-cols-2">
          <div className="flex flex-col gap-7 rounded-card border border-line bg-wash p-5 md:p-6">
            <ContactSearch />
            <ContactRequests />
          </div>
          <div className="rounded-card border border-line bg-wash p-5 md:p-6">
            <ContactList manage />
          </div>
        </div>
      </div>
    </main>
  );
}
