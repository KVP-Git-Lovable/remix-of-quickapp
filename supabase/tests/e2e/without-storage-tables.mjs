// Copies the live structure (a pg_dump --schema-only file) without the parts of
// the "storage" schema that a local Supabase already has: the schema itself,
// its tables, types, functions, keys and row-security switches. The storage
// access rules (policies) stay. Used by supabase/tests/e2e/start.sh.
//
//   node without-storage-tables.mjs <structure.sql> <out.sql>
import { readFileSync, writeFileSync } from "node:fs";

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  console.error("usage: node without-storage-tables.mjs <structure.sql> <out.sql>");
  process.exit(2);
}

const text = readFileSync(input, "utf8");
// pg_dump starts every object with a block like
//   --
//   -- Name: objects; Type: TABLE; Schema: storage; Owner: -
//   --
const parts = text.split(/(?=^--\n-- Name: )/m);
let dropped = 0;
const kept = parts.filter((part) => {
  const head = part.match(/^--\n-- Name: ([^;]+); Type: ([A-Z ]+); Schema: ([^;]+);/);
  if (!head) return true;
  const [, name, type, schema] = head;
  const storageSchema = type === "SCHEMA" && name === "storage";
  const storageObject = schema === "storage" && type !== "POLICY";
  if (storageSchema || storageObject) {
    dropped += 1;
    return false;
  }
  return true;
});
if (dropped === 0) {
  console.error("No storage part found: the structure file is not what this script expects.");
  process.exit(1);
}
writeFileSync(output, kept.join(""));
