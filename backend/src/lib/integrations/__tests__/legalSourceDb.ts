import { expect } from "vitest";
import type { Db } from "../../supabase";
import type { LegalSource } from "../legalSourceConnections";

export type LegalSourceRow = {
  user_id: string;
  org_id: string | null;
  source: LegalSource;
  enabled: boolean;
};

/**
 * Just enough of supabase-js for user_legal_source_connections. Rows given
 * without a source belong to `source`; `failure` fails every read.
 */
export function legalSourceDb(
  source: LegalSource,
  seed: (Omit<LegalSourceRow, "source"> & { source?: LegalSource })[] = [],
  failure?: { code: string },
): Db {
  const rows: LegalSourceRow[] = seed.map((row) => ({ source, ...row }));
  const filtersOf = () => {
    const filters: ((row: LegalSourceRow) => boolean)[] = [];
    const chain = {
      eq(column: keyof LegalSourceRow, value: unknown) {
        filters.push((row) => row[column] === value);
        return chain;
      },
      filter(column: keyof LegalSourceRow, op: "eq" | "is", value: unknown) {
        filters.push((row) => (op === "is" ? row[column] === null : row[column] === value));
        return chain;
      },
      matches: (row: LegalSourceRow) => filters.every((filter) => filter(row)),
    };
    return chain;
  };
  const db = {
    from(table: string) {
      expect(table).toBe("user_legal_source_connections");
      return {
        select() {
          const chain = filtersOf();
          return Object.assign(chain, {
            maybeSingle: async () =>
              failure
                ? { data: null, error: failure }
                : { data: rows.find(chain.matches) ?? null, error: null },
            then(resolve: (value: { data: LegalSourceRow[] | null; error: unknown }) => void) {
              resolve(
                failure
                  ? { data: null, error: failure }
                  : { data: rows.filter(chain.matches), error: null },
              );
            },
          });
        },
        async upsert(row: LegalSourceRow, options: { onConflict: string }) {
          expect(options.onConflict).toBe("user_id,org_id,source");
          const existing = rows.find(
            (item) =>
              item.user_id === row.user_id &&
              item.org_id === row.org_id &&
              item.source === row.source,
          );
          if (existing) existing.enabled = row.enabled;
          else
            rows.push({
              user_id: row.user_id,
              org_id: row.org_id,
              source: row.source,
              enabled: row.enabled,
            });
          return { error: null };
        },
        delete() {
          const chain = filtersOf();
          return Object.assign(chain, {
            then(resolve: (value: { error: null }) => void) {
              for (let i = rows.length - 1; i >= 0; i--) if (chain.matches(rows[i])) rows.splice(i, 1);
              resolve({ error: null });
            },
          });
        },
      };
    },
  };
  return db as unknown as Db;
}
