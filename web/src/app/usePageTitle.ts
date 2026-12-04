import { useEffect } from "react";

export function usePageTitle(title: string): void {
  useEffect(() => {
    document.title = title.length > 0 ? `${title} · Vesper` : "Vesper";
  }, [title]);
}
