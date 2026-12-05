import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

export type Db = PostgresJsDatabase<typeof schema>;

export function createDb(
  url: string,
  options: { searchPath?: string } = {},
): { db: Db; close(): Promise<void> } {
  const sqlClient = postgres(url, {
    onnotice: () => {},
    ...(options.searchPath ? { connection: { search_path: options.searchPath } } : {}),
  });
  return { db: drizzle(sqlClient, { schema }), close: () => sqlClient.end() };
}
