// Reads rows straight from a SQLite file, so fields that the API hides are checked too.
// In the config: "readers": ["./sqlite-reader.mjs"] and "record": "sqlite:invoices/12".
// SQLite is part of Node 22.13 and newer. The file is in DATABASE_FILE.
import { DatabaseSync } from "node:sqlite";

const open = () => new DatabaseSync(process.env.DATABASE_FILE ?? "dev.db");
/** Names cannot be given as a parameter, so only plain ones are allowed. */
const quote = (name) => {
  if (!/^\w+$/.test(name)) throw new Error(`Not a plain name: ${name}`);
  return `"${name}"`;
};

export default {
  name: "sqlite",

  async read(target) {
    const [table, id] = target.split("/");
    const db = open();
    try {
      const row = db.prepare(`SELECT * FROM ${quote(table)} WHERE id = ?`).get(id);
      if (!row) throw new Error(`There is no row ${id} in ${table}`);
      return { ...row };
    } finally {
      db.close();
    }
  },

  async restore(target, original) {
    const [table, id] = target.split("/");
    const names = Object.keys(original);
    const db = open();
    try {
      db.prepare(`UPDATE ${quote(table)} SET ${names.map((name) => `${quote(name)} = ?`).join(", ")} WHERE id = ?`).run(...Object.values(original), id);
    } finally {
      db.close();
    }
  },
};
