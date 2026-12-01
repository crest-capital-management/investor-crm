import { attributionColumns } from "@/lib/attribution";

/**
 * The columns the contact screen shows notes and follow-ups with, including
 * who added them (admin hierarchy step 2). Kept out of the "use server" action
 * files, which may only export functions.
 */

/** Meeting notes (interactions aliased `i`). */
export const MEETING_NOTE_COLUMNS = `i.id, i.note, i.created_at, ${attributionColumns("i.created_by")}`;

/** Follow-ups (aliased `f`): who added it, and who completed it. */
export const FOLLOW_UP_COLUMNS = `f.id, f.due_date, f.message, f.is_done, f.created_at, ${attributionColumns("f.created_by")},
  (select coalesce(nullif(u.name, ''), u.email) from public.crm_users u where u.id = f.completed_by) as completed_by_name`;
