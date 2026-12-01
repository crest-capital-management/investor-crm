import { ROLE_LABELS, isRole } from "@/lib/roles";

/**
 * "Added by Rahul Sharma (User)" under a note, follow-up or portfolio update
 * (admin hierarchy step 2). Items from before the CRM recorded this show
 * "Before tracking"; an item whose login was removed shows "a removed login".
 */
export function AddedBy({
  createdBy,
  name,
  role,
  verb = "Added by",
}: {
  createdBy: string | null | undefined;
  name: string | null | undefined;
  role: string | null | undefined;
  verb?: string;
}) {
  if (createdBy === undefined) return null;
  if (createdBy === null) return <span className="text-xs text-muted-foreground/70">Before tracking</span>;
  return (
    <span className="text-xs text-muted-foreground">
      {verb} <span className="font-medium text-foreground/80">{name || "a removed login"}</span>
      {isRole(role) ? ` (${ROLE_LABELS[role]})` : ""}
    </span>
  );
}
