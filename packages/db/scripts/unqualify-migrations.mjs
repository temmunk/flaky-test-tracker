// drizzle-kit qualifies FK targets with "public"., which would defeat per-test schema isolation
// (search_path). Strip it so migrations are schema-agnostic.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
const dir = new URL("../drizzle/", import.meta.url);
for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql"))) {
  const p = new URL(f, dir);
  writeFileSync(p, readFileSync(p, "utf8").replaceAll('REFERENCES "public".', "REFERENCES "));
}
