// Runs the suite as two halves at once, each with its own app, fakes and
// sandbox: `node run-halves.mjs`. Within a half, specs still run in order
// against one app. The base port is E2E_HALVES_PORT (six from there on).
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = Number(process.env.E2E_HALVES_PORT) || 8050;
// What each half runs is in playwright.config.ts; the AI specs go with the rest.
const halves = { llm: ["--project=chromium"], rest: [] };

mkdirSync(path.join(here, "test-results"), { recursive: true });
const cli = path.join(here, "node_modules/@playwright/test/cli.js");

function run([name, args], i) {
  return new Promise((done) => {
    const log = createWriteStream(path.join(here, `test-results/${name}.log`));
    const child = spawn(process.execPath, [cli, "test", `--output=test-results/${name}`, ...args], {
      cwd: here,
      env: {
        ...process.env, E2E_HALF: name, E2E_BACKEND_PORT: String(base + i * 3),
        E2E_COMFY_PORT: String(base + i * 3 + 1), E2E_LLM_PORT: String(base + i * 3 + 2),
        PLAYWRIGHT_HTML_OUTPUT_DIR: `playwright-report/${name}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let rest = "";
    const show = (chunk) => {
      log.write(chunk);
      const lines = (rest + chunk).split("\n");
      rest = lines.pop();
      for (const line of lines) console.log(`[${name}] ${line}`);
    };
    child.stdout.on("data", show);
    child.stderr.on("data", show);
    child.on("close", (code) => {
      if (rest) console.log(`[${name}] ${rest}`);
      log.end();
      done(code ?? 1);
    });
  });
}

const codes = await Promise.all(Object.entries(halves).map(run));
Object.keys(halves).forEach((name, i) => console.log(`${name}: ${codes[i] ? "failed" : "passed"}`));
process.exit(codes.some(Boolean) ? 1 : 0);
