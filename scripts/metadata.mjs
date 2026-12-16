// Keeps release metadata in sync with package.json, the single source of truth.
//
//   node scripts/metadata.mjs                 write version/name into server.json, manifest.json, Dockerfile
//   node scripts/metadata.mjs --check         fail if any of them is out of sync (used in CI)
//   node scripts/metadata.mjs --name io.github.<user>/mikopbx-mcp   change the MCP Registry name
//   node scripts/metadata.mjs --image ghcr.io/<owner>/mikopbx-mcp   change the container image
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (f) => readFileSync(new URL(f, root), "utf8");
const args = process.argv.slice(2);
const opt = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
const check = args.includes("--check");

const pkgText = read("package.json");
const pkg = JSON.parse(pkgText);
if (opt("--name")) {
  if (!/^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/.test(opt("--name"))) throw new Error("--name must look like io.github.user/server");
  pkg.mcpName = opt("--name");
}
if (opt("--image")) pkg.config = { ...pkg.config, image: opt("--image") };

const { version, mcpName } = pkg;
const image = pkg.config?.image;

const server = JSON.parse(read("server.json"));
server.name = mcpName;
server.version = version;
for (const p of server.packages) {
  if (p.registryType === "npm") {
    p.identifier = pkg.name;
    p.version = version;
  }
  if (p.registryType === "oci") p.identifier = `${image}:${version}`;
}
const repo = pkg.repository?.url?.replace(/^git\+/, "").replace(/\.git$/, "");
if (repo) server.repository = { url: repo, source: "github" };

const manifest = JSON.parse(read("manifest.json"));
manifest.version = version;

const dockerfile = read("Dockerfile").replace(/^ARG MCP_NAME=.*$/m, `ARG MCP_NAME=${mcpName}`);

const outputs = {
  "package.json": JSON.stringify(pkg, null, 2) + "\n",
  "server.json": JSON.stringify(server, null, 2) + "\n",
  "manifest.json": JSON.stringify(manifest, null, 2) + "\n",
  Dockerfile: dockerfile,
};

let stale = [];
for (const [file, text] of Object.entries(outputs)) {
  if (read(file) === text) continue;
  if (check) stale.push(file);
  else writeFileSync(new URL(file, root), text);
}
if (check && stale.length) {
  console.error(`Out of sync with package.json: ${stale.join(", ")}. Run: npm run metadata`);
  process.exit(1);
}
console.log(`${check ? "In sync" : "Updated"}: version ${version}, MCP name ${mcpName}, image ${image}`);
