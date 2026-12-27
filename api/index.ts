import { attachDatabasePool } from "@vercel/functions";
import { app } from "../backend/src/app.js";
import { config } from "../backend/src/config.js";
import { getPool } from "../backend/src/db.js";

if (config.databaseUrl) {
  attachDatabasePool(getPool());
}

export default app;
