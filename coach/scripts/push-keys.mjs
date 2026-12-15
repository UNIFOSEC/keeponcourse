/**
 * Creates the key that signs session reminders and stores it as the Worker
 * secret VAPID_KEYS. The private key goes straight to Cloudflare: it's never
 * printed or written to a file. Run once, from the coach folder:
 *
 *   npm run push-keys
 *
 * A new key makes every browser's subscription stop working until the person
 * next opens the app, so replacing an existing one needs:  npm run push-keys -- --replace
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const wrangler = (args, options) => spawnSync(process.execPath, ["node_modules/wrangler/bin/wrangler.js", ...args], { cwd, encoding: "utf8", ...options });

const list = wrangler(["secret", "list"], { stdio: ["inherit", "pipe", "inherit"] });
if (list.status !== 0) {
  console.error("\nCouldn't list the Worker's secrets. If you're not signed in, run:  npx wrangler login --callback-host 127.0.0.1");
  process.exit(1);
}
if (!list.stdout.includes('"DIGEST_JOB_KEY"')) console.log("Note: DIGEST_JOB_KEY isn't set yet. Reminders need it too (see the README, Weekly check-in email).");
if (list.stdout.includes('"VAPID_KEYS"') && !process.argv.includes("--replace")) {
  console.log("VAPID_KEYS is already set, so there's nothing to do.");
  process.exit(0);
}

const { privateKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const { x, y, d } = await crypto.subtle.exportKey("jwk", privateKey);
const put = wrangler(["secret", "put", "VAPID_KEYS"], { input: JSON.stringify({ x, y, d }), stdio: ["pipe", "inherit", "inherit"] });
if (put.status !== 0) process.exit(put.status ?? 1);
console.log("\nDone. Session reminders are ready once the database and the new version are in place.");
