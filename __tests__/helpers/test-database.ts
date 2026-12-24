/** A schema of its own on TEST_DATABASE_URL, with every migration applied. */
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client, Pool } from "pg";
import { PrismaClient } from "../../app/generated/prisma/client";

export const databaseUrl = process.env.TEST_DATABASE_URL;

export async function createTestDatabase(prefix: string) {
  const schema = `${prefix}_${randomBytes(4).toString("hex")}`;
  const sql = new Client({ connectionString: databaseUrl });
  await sql.connect();
  await sql.query(`CREATE SCHEMA "${schema}"`);
  await sql.query(`SET search_path TO "${schema}"`);
  const root = path.join(__dirname, "..", "..", "prisma", "migrations");
  for (const { name } of readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name)))
    await sql.query(readFileSync(path.join(root, name, "migration.sql"), "utf8"));
  // Raw queries do not get the schema from Prisma.
  const pool = new Pool({ connectionString: databaseUrl });
  pool.on("connect", (client) => void client.query(`SET search_path TO "${schema}"`));
  const db = new PrismaClient({
    adapter: new PrismaPg(pool, { schema, disposeExternalPool: true }),
  });
  return {
    db,
    sql,
    drop: async () => {
      await db.$disconnect();
      await sql.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await sql.end();
    },
  };
}
