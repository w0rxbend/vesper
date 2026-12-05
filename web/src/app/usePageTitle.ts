import { useEffect } from "react";
import { setPageTitle } from "../lib/notify/attention.ts";

/** Sets the page part of the document title; the unread count is prefixed by useAttentionSync. */
export function usePageTitle(title: string): void {
  useEffect(() => setPageTitle(title), [title]);
}
