import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { dismissOneTimeNotice, getOneTimeNotice } from "../../lib/copilot-api";

/**
 * #1154 D8 — "skip or finish is remembered per user", ON THE SERVER: the one-time notice store the copilot's staff
 * notice already uses (`GET`/`POST /copilot/notice?key=`, `copilot_notice_acks`). A person who skips the walkthrough
 * on the store counter does not meet it again on the ward's phone.
 *
 * Read once per page load (the query never goes stale; a new page load is a new query client) and written once.
 * Like the staff notice, a failed or odd read shows NOTHING: only a server that says `seen: false` starts a tour, so
 * a desk is never covered by a card because the network blinked.
 */
const key = (notice: string): readonly [string, string] => ["one-time-notice", notice];

/** true / false from the server; null while unknown, on an error, or with no notice to ask about. */
export function useNoticeSeen(notice: string | null): boolean | null {
  const q = useQuery({
    queryKey: key(notice ?? ""),
    queryFn: () => getOneTimeNotice(notice ?? ""),
    enabled: notice !== null,
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (notice === null || q.data === undefined || q.data === null) return null;
  return q.data.seen === false ? false : q.data.seen === true ? true : null;
}

/** Marks it seen for this page at once, and on the server for good. A failed write costs this page only. */
export function useMarkNoticeSeen(): (notice: string) => void {
  const qc = useQueryClient();
  return useCallback((notice: string) => {
    qc.setQueryData(key(notice), { seen: true });
    dismissOneTimeNotice(notice).catch(() => { /* the next page load asks the server again */ });
  }, [qc]);
}
