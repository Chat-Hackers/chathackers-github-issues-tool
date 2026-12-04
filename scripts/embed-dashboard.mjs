// Copies web/index.html into src/dashboard.generated.ts so the page ships
// inside the server code (works the same locally and on Vercel).
import fs from "node:fs";
const html = fs.readFileSync(new URL("../web/index.html", import.meta.url), "utf8");
fs.writeFileSync(new URL("../src/dashboard.generated.ts", import.meta.url),
  "// Generated from web/index.html by scripts/embed-dashboard.mjs. Edit that file, not this one.\n" +
  `export const DASHBOARD_HTML = ${JSON.stringify(html)};\n`);
