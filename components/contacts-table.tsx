"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { deleteContacts } from "@/app/contacts/actions";
import {
  ContactDetailsDialog,
  type ContactRow,
} from "@/components/contact-details-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/toast-provider";
import { UnreadBadge } from "@/components/unread-badge";
import { BulkTagDialog } from "@/components/bulk-tag-dialog";
import { ExportContactsMenu } from "@/components/export-contacts-menu";
import { MoveToSectionDialog } from "@/components/move-to-section-dialog";
import { useRole } from "@/components/role-provider";
import { GiveAccessDialog } from "@/components/users/give-access-dialog";
import { can } from "@/lib/permissions";
import type { ContactSection } from "@/lib/section-filter";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Time in a chat list: clock time today, "Yesterday", or the date. */
function formatChatTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= startOfToday) {
    return date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
  }
  if (date.getTime() >= startOfToday - 24 * 60 * 60 * 1000) return "Yesterday";
  return date.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "2-digit" });
}

export function ContactsTable({
  contacts,
  search,
  unreadCounts = {},
  loadMatchingIds,
  totalMatching = 0,
  sections,
}: {
  contacts: ContactRow[];
  search: string;
  /** Contact sections (absent before the sections database change is applied). */
  sections?: ContactSection[];
  /** Loads the ids of every contact matching the current filters (all pages), for "Select all". */
  loadMatchingIds?: () => Promise<string[] | null>;
  totalMatching?: number;
  /** Unread WhatsApp message counts keyed by contact id. */
  unreadCounts?: Record<string, number>;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [tagDialogOpen, setTagDialogOpen] = useState(false);
  const [moveDialogOpen, setMoveDialogOpen] = useState(false);
  const [accessDialogOpen, setAccessDialogOpen] = useState(false);
  const [selectingAll, setSelectingAll] = useState(false);
  // Bulk actions are for admins (users only work single contacts); the server checks again.
  const role = useRole();
  const allowed = (capability: Parameters<typeof can>[1]) => role !== null && can(role, capability);
  const canExport = allowed("contacts.export");
  const canBulkEdit = allowed("contacts.bulk_edit");
  const canDelete = allowed("contacts.delete");
  const canGiveAccess = allowed("access.manage");
  const canSelect = canExport || canBulkEdit || canDelete || canGiveAccess;
  const sectionNames = new Map((sections ?? []).map((section) => [section.id, section.name]));
  const showSections = Boolean(sections && sections.length > 0);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const contactIds = contacts.map((contact) => contact.id);
  const selectedVisibleCount = contactIds.filter((id) => selectedIds.has(id)).length;
  const allSelected = contactIds.length > 0 && selectedVisibleCount === contactIds.length;
  const someSelected = selectedVisibleCount > 0 && !allSelected;

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  function toggleContact(id: string) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (allSelected) {
        contactIds.forEach((id) => next.delete(id));
      } else {
        contactIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }

  async function selectAllMatching() {
    if (!loadMatchingIds || selectingAll) return;
    setSelectingAll(true);
    const ids = await loadMatchingIds();
    setSelectingAll(false);
    if (!ids) {
      toast("The matching contacts could not be loaded. Please try again.", "error");
      return;
    }
    setSelectedIds(new Set(ids));
  }

  async function handleDelete() {
    setDeleting(true);
    const result = await deleteContacts([...selectedIds]);
    setDeleting(false);

    if (result.error) {
      toast("Failed to delete contacts", "error");
      setConfirmingDelete(false);
      return;
    }

    setSelectedIds(new Set());
    setConfirmingDelete(false);
    toast(
      `${result.deleted} contact${result.deleted === 1 ? "" : "s"} deleted successfully`
    );
    router.refresh();
  }

  return (
    <>
      <BulkTagDialog
        open={tagDialogOpen}
        onOpenChange={setTagDialogOpen}
        ids={[...selectedIds]}
        onDone={() => {
          setSelectedIds(new Set());
          router.refresh();
        }}
      />
      {canGiveAccess && (
        <GiveAccessDialog
          open={accessDialogOpen}
          onOpenChange={setAccessDialogOpen}
          type="contact"
          items={[...selectedIds]}
          what={`${selectedIds.size.toLocaleString("en-IN")} contact${selectedIds.size === 1 ? "" : "s"}`}
          onDone={() => setSelectedIds(new Set())}
        />
      )}
      {showSections && (
        <MoveToSectionDialog
          open={moveDialogOpen}
          onOpenChange={setMoveDialogOpen}
          ids={[...selectedIds]}
          sections={sections ?? []}
          onDone={() => {
            setSelectedIds(new Set());
            router.refresh();
          }}
        />
      )}
      {canSelect && selectedIds.size > 0 && (
        <div className="mb-3 flex shrink-0 items-center justify-between rounded-lg border bg-background px-4 py-2.5">
          <p className="text-sm font-medium">
            {selectedIds.size} contact{selectedIds.size === 1 ? "" : "s"} selected
            {loadMatchingIds && totalMatching > contacts.length && allSelected && selectedIds.size < totalMatching && (
              <button
                type="button"
                onClick={() => void selectAllMatching()}
                disabled={selectingAll}
                className="ml-3 font-normal text-primary underline underline-offset-2 disabled:opacity-60"
              >
                {selectingAll ? "Selecting…" : `Select all ${totalMatching.toLocaleString("en-IN")} matching contacts`}
              </button>
            )}
            {loadMatchingIds && selectedIds.size > contacts.length && selectedIds.size === totalMatching && (
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="ml-3 font-normal text-muted-foreground underline underline-offset-2"
              >
                Clear selection
              </button>
            )}
          </p>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {canExport && (
              <ExportContactsMenu
                size="sm"
                buttonLabel="Export selected"
                options={[
                  { label: `Selected (${selectedIds.size.toLocaleString("en-IN")}) · Excel`, format: "xlsx", ids: [...selectedIds], fileLabel: "selected" },
                  { label: `Selected (${selectedIds.size.toLocaleString("en-IN")}) · CSV`, format: "csv", ids: [...selectedIds], fileLabel: "selected" },
                ]}
              />
            )}
            {canGiveAccess && (
              <Button type="button" variant="outline" size="sm" onClick={() => setAccessDialogOpen(true)} disabled={deleting}>
                Give access…
              </Button>
            )}
            {canBulkEdit && showSections && (
              <Button type="button" variant="outline" size="sm" onClick={() => setMoveDialogOpen(true)} disabled={deleting}>
                Move to…
              </Button>
            )}
            {canBulkEdit && (
              <Button type="button" variant="outline" size="sm" onClick={() => setTagDialogOpen(true)} disabled={deleting}>
                Change tag
              </Button>
            )}
            {canDelete && (
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  setConfirmingDelete(true);
                }}
                disabled={deleting}
              >
                Delete
              </Button>
            )}
          </div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border bg-background">
        <div className="lg:min-w-[760px]">
          <table className="w-full border-collapse text-sm">
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b bg-background text-left text-muted-foreground">
                {canSelect && (
                  <th className="w-12 px-3 py-2.5 sm:py-3 md:px-5 font-medium">
                    <input
                      ref={selectAllRef}
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select all contacts"
                      className="size-4 cursor-pointer accent-primary"
                    />
                  </th>
                )}
                <th className="w-[17%] px-3 py-2.5 sm:py-3 md:px-5 font-medium">Name</th>
                <th className="hidden w-[16%] px-3 py-2.5 sm:py-3 md:px-5 font-medium md:table-cell">Company</th>
                <th className="hidden w-[13%] px-3 py-2.5 sm:py-3 md:table-cell md:px-5 font-medium">Phone</th>
                <th className="hidden w-[19%] px-3 py-2.5 sm:py-3 md:px-5 font-medium lg:table-cell">Email</th>
                <th className="hidden w-[17%] px-3 py-2.5 sm:py-3 md:table-cell md:px-5 font-medium">Tags</th>
                <th className="hidden w-[16%] px-3 py-2.5 sm:py-3 md:px-5 font-medium lg:table-cell">Groups</th>
                {showSections && <th className="hidden px-3 py-2.5 sm:py-3 md:px-5 font-medium lg:table-cell">Section</th>}
              </tr>
            </thead>

            <tbody>
              {contacts.length ? (
                contacts.map((contact) => (
                  <ContactDetailsDialog key={contact.id} contact={contact}>
                    <tr className="cursor-pointer border-b last:border-b-0 hover:bg-muted/20">
                      {canSelect && (
                        <td className="px-3 py-2.5 sm:py-4 md:px-5">
                          <input
                            type="checkbox"
                            checked={selectedIds.has(contact.id)}
                            onChange={() => toggleContact(contact.id)}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            aria-label={`Select ${contact.name}`}
                            className="size-4 cursor-pointer accent-primary"
                          />
                        </td>
                      )}
                      <td className="px-3 py-2.5 sm:py-4 md:px-5 font-medium">
                        <span className="inline-flex items-center gap-2">
                          {contact.name}
                          <UnreadBadge count={unreadCounts[contact.id]} />
                        </span>
                        {contact.last_message_at && (
                          <span className="mt-0.5 flex max-w-[8rem] items-center md:max-w-[10rem] lg:max-w-[16rem] gap-2 text-xs font-normal text-muted-foreground">
                            <span className="truncate">
                              {contact.last_message_direction === "out" ? "You: " : ""}
                              {contact.last_message_text || "Attachment"}
                            </span>
                            <span className="shrink-0 opacity-70">{formatChatTime(contact.last_message_at)}</span>
                          </span>
                        )}
                        {/* Phones show phone and tags under the name, since those columns are hidden. */}
                        <span className="mt-0.5 block text-xs font-normal text-muted-foreground md:hidden">{contact.phone}</span>
                        {contact.tags?.length ? (
                          <span className="mt-1 flex flex-wrap gap-1 md:hidden">
                            {contact.tags.map((tag) => (
                              <span key={tag} className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {tag}
                              </span>
                            ))}
                          </span>
                        ) : null}
                      </td>
                      <td className="hidden px-3 py-2.5 sm:py-4 md:px-5 text-muted-foreground md:table-cell">
                        {contact.company ? <span className="text-foreground">{contact.company}</span> : "—"}
                      </td>
                      <td className="hidden px-3 py-2.5 sm:py-4 md:table-cell md:px-5">{contact.phone}</td>
                      <td className="hidden px-3 py-2.5 sm:py-4 md:px-5 text-muted-foreground lg:table-cell">
                        {contact.email ? (
                          <span className="text-foreground">{contact.email}</span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="hidden px-3 py-2.5 sm:py-4 md:table-cell md:px-5">
                        {contact.tags?.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {contact.tags.map((tag) => (
                              <span
                                key={tag}
                                className="inline-flex items-center rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
                              >
                                {tag}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      <td className="hidden px-3 py-2.5 sm:py-4 md:px-5 lg:table-cell">
                        {contact.contact_groups?.length ? (
                          <div className="flex flex-wrap gap-1.5">
                            {contact.contact_groups.map((contactGroup) => {
                              const group = Array.isArray(contactGroup.groups)
                                ? contactGroup.groups[0]
                                : contactGroup.groups;
                              return (
                                <span
                                  key={group.id}
                                  className="inline-flex items-center rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
                                >
                                  {group.name}
                                </span>
                              );
                            })}
                          </div>
                        ) : (
                          <span className="text-muted-foreground">—</span>
                        )}
                      </td>
                      {showSections && (
                        <td className="hidden whitespace-nowrap px-3 py-2.5 sm:py-4 md:px-5 text-muted-foreground lg:table-cell">
                          {(contact.section_id && sectionNames.get(contact.section_id)) || "—"}
                        </td>
                      )}
                    </tr>
                  </ContactDetailsDialog>
                ))
              ) : (
                <tr>
                  <td
                    colSpan={(showSections ? 8 : 7) - (canSelect ? 0 : 1)}
                    className="px-5 py-12 text-center text-muted-foreground"
                  >
                    {search ? "No contacts found." : "No contacts yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Delete {selectedIds.size} contact{selectedIds.size === 1 ? "" : "s"}?
            </DialogTitle>
            <DialogDescription>
              The selected contacts will be removed from the CRM. They&apos;re hidden
              from the CRM, but their data (notes, follow-ups and messages) stays in the database.
              There is no restore button in the app yet.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose render={<Button variant="outline" />}>
              Cancel
            </DialogClose>
            <Button
              type="button"
              variant="destructive"
              onClick={handleDelete}
              disabled={deleting}
            >
              {deleting ? "Deleting..." : "Delete Contacts"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
