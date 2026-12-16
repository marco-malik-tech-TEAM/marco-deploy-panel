import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const maxUploadBytes = 25 * 1024 * 1024;
const host = process.env.HOST ?? "0.0.0.0";
const port = Number(process.env.PORT ?? 3000);
if (!["0.0.0.0", "127.0.0.1", "::1", "localhost"].includes(host)) {
  console.error("Unsupported HOST value. Use 0.0.0.0 for hosting or 127.0.0.1 for local preview.");
  process.exit(1);
}
const contentTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

function sendJson(response, status, data) {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(data));
}

async function readUpload(request) {
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxUploadBytes) {
      tooLarge = true;
      chunks.length = 0;
    } else if (!tooLarge) {
      chunks.push(chunk);
    }
  }
  if (tooLarge) {
    const error = new Error("ZIP 25 MB limit se badi hai.");
    error.status = 413;
    throw error;
  }
  return Buffer.concat(chunks);
}

function runInspector(zipPath) {
  return new Promise((resolve, reject) => {
    const child = spawn("python3", [path.join(root, "inspect_zip.py"), zipPath], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 20_000,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || `Inspector exited with status ${code}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch {
        reject(new Error("ZIP inspector ka response parse nahi ho saka."));
      }
    });
  });
}

const server = createServer(async (request, response) => {
  const securityHeaders = {
    "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
  };
  for (const [name, value] of Object.entries(securityHeaders)) {
    response.setHeader(name, value);
  }

  let pathname;
  try {
    pathname = new URL(request.url, "http://localhost").pathname;
  } catch {
    sendJson(response, 400, { error: "Invalid request URL." });
    return;
  }

  if (pathname === "/api/health" && request.method === "GET") {
    sendJson(response, 200, { status: "ok", mode: "local-static-inspection" });
    return;
  }

  if (pathname === "/api/inspect-zip" && request.method === "POST") {
    const contentType = request.headers["content-type"]?.split(";")[0];
    if (contentType !== "application/zip" && contentType !== "application/octet-stream") {
      sendJson(response, 415, { error: "ZIP ko application/zip format mein bhejein." });
      return;
    }

    let temporaryDirectory;
    try {
      const archive = await readUpload(request);
      if (archive.length < 4 || archive[0] !== 0x50 || archive[1] !== 0x4b) {
        sendJson(response, 400, { error: "Uploaded file valid ZIP archive nahi hai." });
        return;
      }
      temporaryDirectory = await mkdtemp(path.join(tmpdir(), "deploydesk-"));
      const archivePath = path.join(temporaryDirectory, "source.zip");
      await writeFile(archivePath, archive, { mode: 0o600, flag: "wx" });
      const report = await runInspector(archivePath);
      sendJson(response, 200, report);
    } catch (error) {
      const status = error.status ?? 422;
      sendJson(response, status, { error: error.message || "ZIP inspect nahi ho saki." });
    } finally {
      if (temporaryDirectory) {
        await rm(temporaryDirectory, { recursive: true, force: true });
      }
    }
    return;
  }

  if (request.method !== "GET" && request.method !== "HEAD") {
    sendJson(response, 405, { error: "Method not allowed." });
    return;
  }

  const requestedPath = pathname === "/" ? "/index.html" : pathname;
  const allowedFiles = new Set(["/index.html", "/styles.css", "/app.js"]);
  if (!allowedFiles.has(requestedPath)) {
    sendJson(response, 404, { error: "Not found." });
    return;
  }
  try {
    const filePath = path.join(root, requestedPath.slice(1));
    const content = await readFile(filePath);
    response.writeHead(200, {
      "content-type": contentTypes[path.extname(filePath)],
      "cache-control": "no-store",
      "content-length": content.length,
    });
    response.end(request.method === "HEAD" ? undefined : content);
  } catch {
    sendJson(response, 500, { error: "Panel file read nahi ho saki." });
  }
});

server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.listen(port, host, () => {
  console.log(`DeployDesk local panel: http://${host}:${port}`);
});

server.on("error", (error) => {
  console.error(`Server start nahi hua: ${error.message}`);
  process.exitCode = 1;
});
