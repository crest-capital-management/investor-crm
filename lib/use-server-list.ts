"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { isNewMessagesEvent, MESSAGES_CHANGED_EVENT } from "@/lib/unread-events";

/** Typing waits this long after the last key before asking the server. */
const SEARCH_DEBOUNCE_MS = 300;
/** Several new messages close together cause one refresh, not several. */
const REFRESH_DEBOUNCE_MS = 1000;

type Values = Record<string, string>;

function keyOf(values: Values): string {
  return JSON.stringify(Object.keys(values).sort().map((name) => [name, values[name].trim()]));
}

/**
 * The filters of a list that is searched and paged on the server (VAPT package
 * 9: the browser never holds the whole list). Each change updates the address
 * and the server sends that page; a search box waits until typing pauses.
 *
 * `applied` are the values the server used for the page on screen. When they
 * change because of this list (the reply to its own request) the inputs are
 * left alone, so typing is never undone; when they change from outside (a
 * sidebar link, back/forward) the inputs follow them.
 *
 * A value equal to its entry in `defaults` is left out of the address. Changing
 * anything but "page" goes back to page 1. New WhatsApp messages refresh the page.
 */
export function useServerList(
  applied: Values,
  defaults: Values,
  debounced: string[] = ["search"],
): { values: Values; set: (name: string, value: string) => void; isPending: boolean } {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const appliedKey = keyOf(applied);
  const [values, setValues] = useState(applied);
  const [seenKey, setSeenKey] = useState(appliedKey);
  const [requestedKey, setRequestedKey] = useState(appliedKey);
  const timer = useRef<number | null>(null);
  // Counts the times the inputs followed the server, so a waiting search is dropped (effect below).
  const [followed, setFollowed] = useState(0);
  const [wasPending, setWasPending] = useState(false);

  function follow() {
    setRequestedKey(appliedKey);
    setValues(applied);
    setFollowed((n) => n + 1);
  }

  // A new page from the server: follow it only if this list didn't ask for it.
  if (appliedKey !== seenKey) {
    setSeenKey(appliedKey);
    if (appliedKey !== requestedKey) follow();
  }

  // This list's own request finished but the server used other values (it ignored
  // a choice, e.g. a removed user under "Visible to"): show what it used, unless
  // the inputs changed again since.
  if (isPending !== wasPending) {
    setWasPending(isPending);
    if (!isPending && appliedKey === seenKey && appliedKey !== requestedKey && keyOf(values) === requestedKey) follow();
  }

  // After following the server (a sidebar link, back/forward), a search still waiting would undo it.
  useEffect(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }, [followed]);

  function navigate(next: Values) {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(next)) {
      const trimmed = value.trim();
      if (trimmed && trimmed !== (defaults[name] ?? "")) params.set(name, trimmed);
    }
    const query = params.toString();
    setRequestedKey(keyOf(next));
    startTransition(() => {
      router.replace(query ? `?${query}` : window.location.pathname, { scroll: false });
    });
  }

  function set(name: string, value: string) {
    const next = { ...values, [name]: value, ...(name === "page" ? {} : { page: defaults.page ?? "1" }) };
    setValues(next);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    if (debounced.includes(name)) {
      timer.current = window.setTimeout(() => {
        timer.current = null;
        navigate(next);
      }, SEARCH_DEBOUNCE_MS);
    } else {
      navigate(next);
    }
  }

  useEffect(() => () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
  }, []);

  // New messages change the order and the last-message column: ask the server again.
  useEffect(() => {
    let refreshTimer: number | null = null;
    function onMessagesChanged(event: Event) {
      if (!isNewMessagesEvent(event)) return;
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        router.refresh();
      }, REFRESH_DEBOUNCE_MS);
    }
    window.addEventListener(MESSAGES_CHANGED_EVENT, onMessagesChanged);
    return () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      window.removeEventListener(MESSAGES_CHANGED_EVENT, onMessagesChanged);
    };
  }, [router]);

  return { values, set, isPending };
}
