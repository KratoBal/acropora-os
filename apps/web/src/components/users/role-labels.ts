import { ASSIGNABLE_ROLES, ROLE_LABELS } from "@acropora/types";

export { ROLE_LABELS };

export const ROLE_OPTIONS = ASSIGNABLE_ROLES.map((role) => ({
  value: role,
  label: ROLE_LABELS[role],
}));
