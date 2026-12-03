"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, Search, X } from "lucide-react";

import { copyAccess, grantAccess, revokeAccess, searchContactsForAccess, type GrantType } from "@/app/users/access-actions";
import { useToast } from "@/components/toast-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { UserGrant, VisibleContact } from "@/lib/user-access";
import { cn } from "@/lib/utils";

type Option = { id: string; name: string };

const TABS: Array<{ type: GrantType; label: string }> = [
  { type: "section", label: "Sections" },
  { type: "group", label: "Groups" },
  { type: "tag", label: "Tags" },
  { type: "contact", label: "Single contacts" },
];

const LIST_LIMIT = 100;

function formatDate(value: string) {
  return new Date(value).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
}

/** The Access page for one user: grants by type, the contacts they add up to, copy from another user. */
export function UserAccessManager({
  user,
  grants,
  visible,
  sections,
  groups,
  tags,
  otherUsers,
}: {
  user: { id: string; label: string };
  grants: UserGrant[];
  visible: VisibleContact[];
  sections: Option[];
  groups: Option[];
  tags: string[];
  otherUsers: Array<{ id: string; label: string }>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [tab, setTab] = useState<GrantType>("section");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T extends { success: true } | { error: string }>(action: () => Promise<T>, message: (r: T) => string) {
    setError(null);
    setWorking(true);
    const result = await action();
    setWorking(false);
    if ("error" in result) {
      setError(result.error);
      return false;
    }
    toast(message(result));
    router.refresh();
    return true;
  }

  const counts = useMemo(() => {
    const c: Record<GrantType, number> = { section: 0, group: 0, tag: 0, contact: 0 };
    for (const g of grants) c[g.type] += 1;
    return c;
  }, [grants]);

  return (
    <div className="mt-6 grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <section className="rounded-xl border bg-card p-5">
        <div className="flex flex-wrap gap-1 border-b pb-3" role="tablist" aria-label="What was given">
          {TABS.map((t) => (
            <button
              key={t.type}
              type="button"
              role="tab"
              aria-selected={tab === t.type}
              onClick={() => {
                setTab(t.type);
                setError(null);
              }}
              className={cn(
                "rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                tab === t.type ? "bg-accent text-accent-foreground" : "text-muted-foreground hover:bg-accent/60",
              )}
            >
              {t.label} <span className="text-xs text-muted-foreground">({counts[t.type]})</span>
            </button>
          ))}
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-md border border-destructive/20 bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}

        <GrantList
          grants={grants.filter((g) => g.type === tab)}
          working={working}
          onRemove={(grant) => run(() => revokeAccess([grant.id]), () => `Removed: ${grant.label}`)}
        />

        <div className="mt-4 border-t pt-4">
          {tab === "contact" ? (
            <ContactAdder
              working={working}
              given={new Set(grants.filter((g) => g.type === "contact").map((g) => g.contactId))}
              onGive={(contact) => run(() => grantAccess([user.id], "contact", [contact.id]), () => `Given: ${contact.name}`)}
            />
          ) : (
            <ChecklistAdder
              key={tab}
              type={tab}
              working={working}
              options={
                tab === "section"
                  ? sections
                  : tab === "group"
                    ? groups
                    : tags.map((tag) => ({ id: tag, name: tag }))
              }
              given={new Set(grants.filter((g) => g.type === tab).map((g) => g.targetId))}
              onGive={(ids) =>
                run(() => grantAccess([user.id], tab, ids), () => `Given ${ids.length} ${tab}${ids.length === 1 ? "" : "s"}`)
              }
            />
          )}
        </div>
      </section>

      <div className="space-y-6">
        <VisiblePreview visible={visible} />

        {otherUsers.length > 0 && (
          <CopyFrom
            otherUsers={otherUsers}
            working={working}
            onCopy={(from) => run(() => copyAccess(from.id, user.id), (r) => `Copied ${"added" in r ? r.added : 0} from ${from.label}`)}
          />
        )}
      </div>
    </div>
  );
}

function GrantList({
  grants,
  working,
  onRemove,
}: {
  grants: UserGrant[];
  working: boolean;
  onRemove: (grant: UserGrant) => void;
}) {
  if (grants.length === 0) return <p className="mt-3 text-sm text-muted-foreground">Nothing of this kind given yet.</p>;
  return (
    <ul className="mt-3 divide-y rounded-lg border">
      {grants.map((grant) => (
        <li key={grant.id} className="flex items-center gap-3 px-3 py-2">
          <div className="min-w-0 flex-1">
            {grant.contactId ? (
              <Link href={`/contacts/${grant.contactId}`} className="truncate text-sm font-medium underline underline-offset-2">
                {grant.label}
              </Link>
            ) : (
              <p className="truncate text-sm font-medium">{grant.label}</p>
            )}
            <p className="text-xs text-muted-foreground">
              Given {formatDate(grant.grantedAt)}
              {grant.grantedBy ? ` by ${grant.grantedBy}` : ""}
            </p>
          </div>
          <Button type="button" variant="ghost" size="sm" disabled={working} onClick={() => onRemove(grant)}>
            Remove
          </Button>
        </li>
      ))}
    </ul>
  );
}

function ChecklistAdder({
  type,
  options,
  given,
  working,
  onGive,
}: {
  type: GrantType;
  options: Option[];
  /** Ids already given (section and group ids; tag names are the tags' ids). Never names: two may share one. */
  given: Set<string | null>;
  working: boolean;
  onGive: (ids: string[]) => Promise<boolean>;
}) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const available = options.filter((o) => !given.has(o.id));
  const word = type === "section" ? "sections" : type === "group" ? "groups" : "tags";

  if (options.length === 0) return <p className="text-sm text-muted-foreground">There are no {word} yet.</p>;
  if (available.length === 0) return <p className="text-sm text-muted-foreground">Every one of the {word} is given.</p>;

  return (
    <div>
      <p className="text-sm font-medium">Give {word}</p>
      <div className="mt-2 grid max-h-64 grid-cols-1 gap-1 overflow-auto sm:grid-cols-2">
        {available.map((option) => (
          <label key={option.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/50">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={chosen.has(option.id)}
              disabled={working}
              onChange={() =>
                setChosen((current) => {
                  const next = new Set(current);
                  if (next.has(option.id)) next.delete(option.id);
                  else next.add(option.id);
                  return next;
                })
              }
            />
            <span className="truncate">{option.name}</span>
          </label>
        ))}
      </div>
      <Button
        type="button"
        size="sm"
        className="mt-3"
        disabled={working || chosen.size === 0}
        onClick={async () => {
          if (await onGive([...chosen])) setChosen(new Set());
        }}
      >
        {working && <Loader2 className="size-4 animate-spin" />}
        {chosen.size === 0 ? `Give ${word}` : `Give ${chosen.size} ${chosen.size === 1 ? word.slice(0, -1) : word}`}
      </Button>
    </div>
  );
}

function ContactAdder({
  given,
  working,
  onGive,
}: {
  given: Set<string | null>;
  working: boolean;
  onGive: (contact: { id: string; name: string }) => Promise<boolean>;
}) {
  const [term, setTerm] = useState("");
  const [results, setResults] = useState<Array<{ id: string; name: string; phone: string | null }>>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const trimmedTerm = term.trim();
  const searchable = trimmedTerm.length >= 2;

  useEffect(() => {
    const trimmed = term.trim();
    if (trimmed.length < 2) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setSearching(true);
      const result = await searchContactsForAccess(trimmed);
      if (cancelled) return;
      setSearching(false);
      if ("error" in result) {
        setSearchError(result.error);
        setResults([]);
      } else {
        setSearchError(null);
        setResults(result.contacts);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term]);

  return (
    <div>
      <p className="text-sm font-medium">Give a single contact</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        To give many at once, select them on the Contacts page and choose <span className="font-medium">Give access…</span>
      </p>
      <div className="relative mt-2">
        <Search className="absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Search by name, phone, email or company"
          aria-label="Search contacts"
          className="pl-8"
        />
      </div>
      {searchable && searching && <p className="mt-2 text-xs text-muted-foreground">Searching…</p>}
      {searchable && searchError && <p className="mt-2 text-xs text-destructive">{searchError}</p>}
      {searchable && results.length > 0 && (
        <ul className="mt-2 divide-y rounded-lg border">
          {results.map((contact) => (
            <li key={contact.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{contact.name}</p>
                {contact.phone && <p className="truncate text-xs text-muted-foreground">{contact.phone}</p>}
              </div>
              {given.has(contact.id) ? (
                <span className="text-xs text-muted-foreground">Given</span>
              ) : (
                <Button type="button" size="sm" variant="outline" disabled={working} onClick={() => void onGive(contact)}>
                  Give
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {searchable && !searching && results.length === 0 && !searchError && (
        <p className="mt-2 text-xs text-muted-foreground">No contacts found.</p>
      )}
    </div>
  );
}

function VisiblePreview({ visible }: { visible: VisibleContact[] }) {
  const [filter, setFilter] = useState("");
  const matches = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return visible;
    return visible.filter(
      (c) =>
        c.name.toLowerCase().includes(term) ||
        (c.phone ?? "").includes(term) ||
        c.reasons.some((r) => r.label.toLowerCase().includes(term)),
    );
  }, [visible, filter]);

  return (
    <section className="rounded-xl border bg-card p-5">
      <h2 className="font-semibold">
        Can see {visible.length.toLocaleString("en-IN")} contact{visible.length === 1 ? "" : "s"}
      </h2>
      <p className="mt-0.5 text-xs text-muted-foreground">Each with the reason they can see it.</p>
      {visible.length > 0 && (
        <>
          <div className="relative mt-3">
            <Input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter by name, phone or reason"
              aria-label="Filter visible contacts"
              className="pr-8"
            />
            {filter && (
              <button
                type="button"
                onClick={() => setFilter("")}
                aria-label="Clear filter"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            )}
          </div>
          <ul className="mt-2 max-h-[28rem] divide-y overflow-auto rounded-lg border">
            {matches.slice(0, LIST_LIMIT).map((contact) => (
              <li key={contact.id} className="px-3 py-2">
                <Link href={`/contacts/${contact.id}`} className="text-sm font-medium underline-offset-2 hover:underline">
                  {contact.name}
                </Link>
                <p className="text-xs text-muted-foreground">{contact.reasons.map((r) => r.label).join(" · ") || "—"}</p>
              </li>
            ))}
          </ul>
          {matches.length > LIST_LIMIT && (
            <p className="mt-2 text-xs text-muted-foreground">
              Showing {LIST_LIMIT} of {matches.length.toLocaleString("en-IN")}. Filter to find a contact.
            </p>
          )}
          {matches.length === 0 && <p className="mt-2 text-xs text-muted-foreground">No contacts match.</p>}
        </>
      )}
    </section>
  );
}

function CopyFrom({
  otherUsers,
  working,
  onCopy,
}: {
  otherUsers: Array<{ id: string; label: string }>;
  working: boolean;
  onCopy: (from: { id: string; label: string }) => Promise<boolean>;
}) {
  const [from, setFrom] = useState("");
  const chosen = otherUsers.find((u) => u.id === from);
  return (
    <section className="rounded-xl border bg-card p-5">
      <h2 className="font-semibold">Copy access from another user</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Gives this user everything the other user was given (for a new teammate). What this user already has stays.
      </p>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
        <Select items={Object.fromEntries(otherUsers.map((u) => [u.id, u.label]))} value={from} onValueChange={(v) => setFrom(v ?? "")}>
          <SelectTrigger className="w-full" aria-label="Copy from">
            <SelectValue placeholder="Choose a user" />
          </SelectTrigger>
          <SelectContent>
            {otherUsers.map((u) => (
              <SelectItem key={u.id} value={u.id}>
                {u.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button
          type="button"
          variant="outline"
          disabled={working || !chosen}
          onClick={async () => {
            if (chosen && (await onCopy(chosen))) setFrom("");
          }}
        >
          Copy
        </Button>
      </div>
    </section>
  );
}
