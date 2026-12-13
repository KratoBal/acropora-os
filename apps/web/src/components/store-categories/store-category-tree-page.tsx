"use client";
import {
  Alert,
  EmptyState,
  PageHeader,
  PilotBadge,
  PilotButton,
  PilotCard,
  PilotInput,
  Skeleton,
} from "@acropora/ui";
import {
  hasPermission,
  PERMISSIONS,
  type StoreCategoryAdminNode,
} from "@acropora/types";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { storeCategoriesApi } from "@/lib/api/store-categories";
import {
  movedSiblingOrder,
  storeCategoryTree,
  type StoreCategoryTreeRow,
} from "./store-category-tree";

/**
 * A SEARCH KEEPS THE PATH. A match deep in the tree is shown with its ancestors, all open, so the editor sees where it stands; a
 * row that neither matches nor leads to a match is left out.
 */
export function filterStoreCategoryTree(
  rows: StoreCategoryTreeRow[],
  search: string,
): StoreCategoryTreeRow[] {
  const needle = search.trim().toLocaleLowerCase("hu");
  if (!needle) return rows;
  return rows.flatMap((row) => {
    const children = filterStoreCategoryTree(row.children, search);
    const hit =
      row.node.name.toLocaleLowerCase("hu").includes(needle) ||
      row.node.slug.includes(needle);
    return hit || children.length ? [{ ...row, children }] : [];
  });
}

/** The webshop's category tree (card adf9ee85): the Acropora store tree, edited here; the shop gets it by the projection. */
export function StoreCategoryTreePage() {
  const { session } = useAuth();
  const [nodes, setNodes] = useState<StoreCategoryAdminNode[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const canView = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_VIEW),
  );
  const canManage = Boolean(
    session && hasPermission(session.user, PERMISSIONS.PRODUCTS_MANAGE),
  );
  const token = session?.token ?? "";

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!canView) return;
      setLoading(true);
      setError(null);
      try {
        setNodes(await storeCategoriesApi.tree(token, signal));
      } catch (cause) {
        if (!(cause instanceof DOMException && cause.name === "AbortError"))
          setError(
            cause instanceof Error
              ? cause.message
              : "A kategóriafa nem tölthető be.",
          );
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [canView, token],
  );
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const tree = useMemo(() => storeCategoryTree(nodes ?? []), [nodes]);
  const shown = useMemo(
    () => filterStoreCategoryTree(tree, search),
    [tree, search],
  );
  const searching = search.trim().length > 0;

  const move = async (id: string, step: -1 | 1) => {
    if (!nodes) return;
    const order = movedSiblingOrder(nodes, id, step);
    if (!order) return;
    setBusy(true);
    setError(null);
    try {
      await storeCategoriesApi.reorder(token, order);
      await load();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "A sorrend nem menthető.",
      );
    } finally {
      setBusy(false);
    }
  };
  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  if (!canView)
    return (
      <Alert
        variant="danger"
        title="Nincs hozzáférésed a kategóriákhoz"
        description="products.view jogosultság szükséges."
      />
    );

  const renderRows = (rows: StoreCategoryTreeRow[]) => (
    <ul className="divide-y divide-pilot-grey-100">
      {rows.map((row, index) => {
        const { node } = row;
        const expanded = searching || open.has(node.id);
        return (
          <li key={node.id} data-testid="store-category-row">
            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-3"
              style={{ paddingLeft: `${0.75 + row.depth * 1.25}rem` }}
            >
              {row.children.length ? (
                <button
                  type="button"
                  className="w-5 text-dusk-500"
                  aria-expanded={expanded}
                  aria-label={`${expanded ? "Becsukás" : "Kinyitás"}: ${node.name}`}
                  onClick={() => toggle(node.id)}
                >
                  {expanded ? "▾" : "▸"}
                </button>
              ) : (
                <span className="w-5" aria-hidden="true" />
              )}
              <div className="min-w-0 flex-1">
                <Link
                  className="font-semibold text-pilot-aqua-700 hover:underline"
                  href={`/admin/kategoriak/${node.id}`}
                >
                  {node.name}
                </Link>
                <span className="ml-2 text-xs text-dusk-500">{node.slug}</span>
              </div>
              <span className="text-xs text-dusk-500">
                {node.productCount} termék
              </span>
              {!node.isActive ? (
                <PilotBadge variant="grey">Inaktív</PilotBadge>
              ) : null}
              {!node.showInMenu ? (
                <PilotBadge variant="grey">Menüben nem</PilotBadge>
              ) : null}
              {node.showOnHomepage ? (
                <PilotBadge variant="teal">Nyitólap bal oszlop</PilotBadge>
              ) : null}
              {canManage ? (
                <div className="flex items-center gap-1">
                  <PilotButton
                    variant="secondary"
                    size="regular"
                    aria-label={`Feljebb: ${node.name}`}
                    disabled={busy || searching || index === 0}
                    onClick={() => void move(node.id, -1)}
                  >
                    ↑
                  </PilotButton>
                  <PilotButton
                    variant="secondary"
                    size="regular"
                    aria-label={`Lejjebb: ${node.name}`}
                    disabled={busy || searching || index === rows.length - 1}
                    onClick={() => void move(node.id, 1)}
                  >
                    ↓
                  </PilotButton>
                  <Link
                    className="text-sm text-pilot-aqua-700 hover:underline"
                    href={`/admin/kategoriak/uj?szulo=${encodeURIComponent(node.id)}`}
                  >
                    + Alkategória
                  </Link>
                </div>
              ) : null}
            </div>
            {expanded && row.children.length ? renderRows(row.children) : null}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Kategóriák"
        description="A webshop kategóriafája. A sorrend, a menü és a nyitólap bal oszlopa innen áll; a webshopba a vetítés viszi ki."
        actions={
          canManage ? (
            <Link href="/admin/kategoriak/uj">
              <PilotButton>Új főkategória</PilotButton>
            </Link>
          ) : undefined
        }
      />
      {error ? (
        <Alert
          variant="danger"
          title="A művelet nem sikerült"
          description={error}
          action={
            <PilotButton variant="secondary" onClick={() => void load()}>
              Újrapróbálás
            </PilotButton>
          }
        />
      ) : null}
      {loading && !nodes ? (
        <div aria-label="Kategóriák betöltése" className="space-y-3">
          <Skeleton className="h-12" />
          <Skeleton className="h-64" />
        </div>
      ) : null}
      {nodes ? (
        <>
          <PilotCard className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1 sm:max-w-sm">
              <PilotInput
                aria-label="Kategória keresése"
                value={search}
                onChange={setSearch}
                placeholder="Név vagy webcím"
              />
            </div>
            <PilotButton
              variant="secondary"
              disabled={searching}
              onClick={() =>
                setOpen(
                  new Set(
                    nodes
                      .filter((node) => node.childCount > 0)
                      .map((node) => node.id),
                  ),
                )
              }
            >
              Mind kinyit
            </PilotButton>
            <PilotButton
              variant="secondary"
              disabled={searching}
              onClick={() => setOpen(new Set())}
            >
              Mind becsuk
            </PilotButton>
            {searching ? (
              <span className="text-xs text-dusk-500">
                Keresés közben a sorrend nem állítható.
              </span>
            ) : null}
          </PilotCard>
          {shown.length ? (
            <PilotCard className="py-1">{renderRows(shown)}</PilotCard>
          ) : (
            <EmptyState
              title={nodes.length ? "Nincs találat" : "Még nincs kategória"}
              description={
                nodes.length
                  ? "Más névvel vagy webcímmel próbáld."
                  : "Hozd létre az első főkategóriát."
              }
            />
          )}
        </>
      ) : null}
    </div>
  );
}
