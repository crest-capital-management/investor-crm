"use client";

import { createContext, useContext } from "react";
import type { Role } from "@/lib/roles";

/**
 * The signed-in person's role, read once on the server by the root layout, so
 * client components can hide buttons the person may not use (no flash, no
 * extra request). Only cosmetic: every action checks the role again on the
 * server. Null when signed out.
 */
const RoleContext = createContext<Role | null>(null);

export function RoleProvider({ role, children }: { role: Role | null; children: React.ReactNode }) {
  return <RoleContext.Provider value={role}>{children}</RoleContext.Provider>;
}

export function useRole(): Role | null {
  return useContext(RoleContext);
}
