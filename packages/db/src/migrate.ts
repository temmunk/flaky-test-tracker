import { migrate } from "drizzle-orm/postgres-js/migrator";
import { fileURLToPath } from "node:url";
import { createDb } from "./client.js";

const url = process.env.FLAKY_DATABASE_URL ?? "postgres://flaky:flaky@localhost:5432/flaky";
const { db, close } = createDb(url);
try {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
  console.log("migrations applied");
} finally {
  await close();
}
