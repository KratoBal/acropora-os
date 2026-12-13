/**
 * THE CATEGORY MANAGER'S SHAPES (card adf9ee85, task os-kategoria-kezelo; Balázs 2026-12-13 19:04 UTC). It edits the Acropora store
 * category tree (`StoreCategory`), not the UNAS mirror (`Category`): every UNAS sync rewrites the mirror's name, slug and parent.
 *
 * The tree goes over the wire FLAT (each node names its parent); the screen builds the tree. Siblings are ordered by `sortOrder`,
 * then by name, the same order the store-category loader and the Medusa projection use.
 */

/** One node of the tree, as the list shows it. */
export interface StoreCategoryAdminNode {
  id: string;
  parentId: string | null;
  name: string;
  slug: string;
  sortOrder: number;
  isActive: boolean;
  showInMenu: boolean;
  showOnHomepage: boolean;
  imageUrl: string | null;
  /** The products assigned directly to this category (not the subtree). */
  productCount: number;
  childCount: number;
}

/** One category with every editable field. */
export interface StoreCategoryAdminDetail extends StoreCategoryAdminNode {
  seoTitle: string | null;
  metaDescription: string | null;
  /** The text above the product list (the Medusa `description`). */
  intro: string | null;
  /** The text below the product list. */
  descriptionBottom: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What a create or an update may set; on update every field is optional, and `null` clears a text field or moves to the root. */
export interface StoreCategoryAdminInput {
  name?: string;
  /** Empty or missing on create: made from the name. */
  slug?: string;
  parentId?: string | null;
  seoTitle?: string | null;
  metaDescription?: string | null;
  intro?: string | null;
  descriptionBottom?: string | null;
  imageUrl?: string | null;
  sortOrder?: number;
  isActive?: boolean;
  showInMenu?: boolean;
  showOnHomepage?: boolean;
}

/** The new order of one parent's children: every child, exactly once. */
export interface StoreCategoryReorderInput {
  parentId: string | null;
  orderedIds: string[];
}

/** The field limits, shared by the API validation and the form. */
export const STORE_CATEGORY_LIMITS = {
  name: 200,
  slug: 120,
  seoTitle: 120,
  metaDescription: 320,
  text: 20_000,
  imageUrl: 2_000,
} as const;
