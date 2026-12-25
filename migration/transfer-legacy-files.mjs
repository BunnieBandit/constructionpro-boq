import { createHash } from "node:crypto";

const OLD_URL = "https://uzpyuhnfajntvimgirnq.supabase.co";
const NEW_URL = "https://utgwjpvtfumjozbewxkq.supabase.co";
const BUCKET = "construction-documents";
const PROJECT_IDS = [4, 5, 6, 8, 10, 11, 12, 13, 14];
const EXPECTED_SITE_IMAGE_IDS = new Set([6, 8, 10, 11, 12, 13, 14]);

const oldKey = process.env.OLD_SUPABASE_SERVICE_ROLE_KEY;
const newKey = process.env.NEW_SUPABASE_SERVICE_ROLE_KEY;

function validateSecret(name, value) {
  if (!value) throw new Error(`${name} is missing.`);
  if (!/^[\\x21-\\x7E]+$/.test(value)) {
    throw new Error(`${name} contains whitespace or non-ASCII characters. Re-enter this GitHub Actions secret using only the exact Supabase service_role/secret key value; do not include labels, quotes, or extra text. The secret value was not printed.`);
  }
}
validateSecret("OLD_SUPABASE_SERVICE_ROLE_KEY", oldKey);
validateSecret("NEW_SUPABASE_SERVICE_ROLE_KEY", newKey);

const sha256 = (buffer) => createHash("sha256").update(buffer).digest("hex");
const headers = (key) => ({ apikey: key, Authorization: `Bearer ${key}` });

async function readSourceRows() {
  const url = new URL("/rest/v1/customer_projects", OLD_URL);
  url.searchParams.set("select", "id,signature_image,site_image");
  url.searchParams.set("id", `in.(${PROJECT_IDS.join(",")})`);
  const response = await fetch(url, { headers: { ...headers(oldKey), Accept: "application/json" } });
  if (!response.ok) throw new Error(`Source read failed (HTTP ${response.status}).`);
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== PROJECT_IDS.length) {
    throw new Error(`Expected ${PROJECT_IDS.length} source projects; received ${Array.isArray(rows) ? rows.length : "invalid response"}.`);
  }
  const ids = new Set(rows.map((row) => Number(row.id)));
  if (PROJECT_IDS.some((id) => !ids.has(id))) throw new Error("Source project ID set does not match the approved allowlist.");
  return rows;
}

function decodeImage(dataUrl, expectedMime, projectId, column) {
  if (typeof dataUrl !== "string") throw new Error(`Missing source image: project ${projectId} / ${column}.`);
  const match = dataUrl.match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=\r\n]+)$/);
  if (!match || match[1] !== expectedMime) throw new Error(`Unexpected image data format: project ${projectId} / ${column}.`);
  const bytes = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!bytes.length) throw new Error(`Empty image data: project ${projectId} / ${column}.`);
  if (expectedMime === "image/png") {
    if (bytes.length < 8 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      throw new Error(`PNG signature check failed: project ${projectId}.`);
    }
  } else if (bytes.length < 3 || bytes.subarray(0, 3).toString("hex") !== "ffd8ff") {
    throw new Error(`JPEG signature check failed: project ${projectId}.`);
  }
  return bytes;
}

async function readExisting(path) {
  const url = new URL(`/storage/v1/object/authenticated/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, NEW_URL);
  const response = await fetch(url, { headers: headers(newKey) });
  if (response.status === 404) return null;
  if (response.status === 400) {
    const detail = await response.text();
    if (/object not found|not found/i.test(detail)) return null;
    throw new Error(`Target object check failed for ${path} (HTTP 400).`);
  }
  if (!response.ok) throw new Error(`Target object check failed for ${path} (HTTP ${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

async function uploadAndVerify(path, mime, bytes) {
  const expectedHash = sha256(bytes);
  const existing = await readExisting(path);
  if (existing) {
    if (sha256(existing) !== expectedHash) throw new Error(`Target path already exists with different content: ${path}.`);
    return { path, bytes: bytes.length, sha256: expectedHash, result: "already-present-and-verified" };
  }

  const url = new URL(`/storage/v1/object/${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`, NEW_URL);
  const response = await fetch(url, {
    method: "POST",
    headers: { ...headers(newKey), "Content-Type": mime, "Cache-Control": "3600", "x-upsert": "false" },
    body: bytes
  });
  if (!response.ok) throw new Error(`Storage upload failed for ${path} (HTTP ${response.status}).`);

  const uploaded = await readExisting(path);
  if (!uploaded || sha256(uploaded) !== expectedHash) throw new Error(`Post-upload SHA-256 verification failed: ${path}.`);
  return { path, bytes: bytes.length, sha256: expectedHash, result: "uploaded-and-verified" };
}

const rows = await readSourceRows();
const results = [];
for (const row of rows) {
  const id = Number(row.id);
  const signaturePath = `legacy/customer-projects/${id}/signature.png`;
  const signature = decodeImage(row.signature_image, "image/png", id, "signature_image");
  results.push(await uploadAndVerify(signaturePath, "image/png", signature));

  const expectsSiteImage = EXPECTED_SITE_IMAGE_IDS.has(id);
  if (expectsSiteImage !== (row.site_image != null)) {
    throw new Error(`Site-image presence mismatch for approved source project ${id}.`);
  }
  if (expectsSiteImage) {
    const sitePath = `legacy/customer-projects/${id}/site-image.jpg`;
    const siteImage = decodeImage(row.site_image, "image/jpeg", id, "site_image");
    results.push(await uploadAndVerify(sitePath, "image/jpeg", siteImage));
  }
}

if (results.length !== 16) throw new Error(`Expected 16 files; processed ${results.length}.`);
const uploaded = results.filter((item) => item.result === "uploaded-and-verified").length;
const existing = results.length - uploaded;
console.log(`Verified ${results.length} of 16 approved files. Newly uploaded: ${uploaded}; already present with matching hash: ${existing}.`);
for (const item of results) {
  console.log(`${item.result}\t${item.path}\t${item.bytes}\t${item.sha256}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const fs = await import("node:fs/promises");
  const lines = [
    "## Legacy Storage transfer result",
    "",
    `- Verified: **${results.length}/16**`,
    `- Newly uploaded: **${uploaded}**`,
    `- Already present and hash-matched: **${existing}**`,
    "- Target bucket: `construction-documents` (Private)",
    "- No database rows or source records were modified.",
    "",
    "| Result | Storage path | Bytes | SHA-256 |",
    "|---|---|---:|---|",
    ...results.map((item) => `| ${item.result} | \`${item.path}\` | ${item.bytes} | \`${item.sha256}\` |`)
  ];
  await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}
