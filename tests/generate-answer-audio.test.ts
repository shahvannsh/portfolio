// @vitest-environment node
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { ALL_REPLIES } from "../src/lib/ask";
import { forSpeech, hashText } from "../src/lib/speech";

const run = promisify(execFile);
const root = join(__dirname, "..");
const script = join(root, "scripts/generate-answer-audio.mjs");

const requests: string[] = [];
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url ?? "/", "http://x");
  if (url.pathname === "/v1/text:synthesize") {
    const body = JSON.parse(raw);
    requests.push(body.input.text);
    return res.end(JSON.stringify({ audioContent: Buffer.from("fake-mp3").toString("base64") }));
  }
  res.statusCode = 404;
  res.end();
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

function project() {
  const dir = mkdtempSync(join(tmpdir(), "answers-"));
  for (const file of ["src/data/content.ts", "src/data/knowledge.ts", "src/lib/ask.ts", "src/lib/speech.ts", "src/lib/voices.ts"]) {
    mkdirSync(join(dir, file, ".."), { recursive: true });
    copyFileSync(join(root, file), join(dir, file));
  }
  return dir;
}

async function generate(dir: string, args: string[] = [], key = "test") {
  requests.length = 0;
  try {
    const out = await run("node", ["--experimental-strip-types", script, "--root", dir, "--no-process", ...args], {
      env: { ...process.env, GOOGLE_TTS_API_KEY: key, AZURE_SPEECH_KEY: "", GOOGLE_TTS_BASE: base },
      timeout: 120000,
    });
    return { code: 0, text: out.stdout + out.stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? 1, text: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

afterAll(() => {
  server.close();
});

describe("generate-answer-audio", () => {
  it("covers every answer the chatbot can give", () => {
    const ids = ALL_REPLIES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ["about", "skills", "contact", "greeting", "thanks", "bye", "identity", "help", "unknown"]) expect(ids).toContain(id);
    expect(ALL_REPLIES.every((r) => forSpeech(r.text).length > 0)).toBe(true);
  });

  it("makes one clip per answer, and a manifest that matches the words", async () => {
    const dir = project();
    const result = await generate(dir);
    expect(result.code).toBe(0);
    expect(requests).toHaveLength(ALL_REPLIES.length);

    const manifest = JSON.parse(readFileSync(join(dir, "public/answers/manifest.json"), "utf8"));
    for (const reply of ALL_REPLIES) {
      expect(manifest[reply.id].file).toBe(`${reply.id}.mp3`);
      expect(manifest[reply.id].hash).toBe(hashText(forSpeech(reply.text)));
      expect(existsSync(join(dir, "public/answers", `${reply.id}.mp3`))).toBe(true);
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it("only redoes answers whose words changed", async () => {
    const dir = project();
    await generate(dir);

    const again = await generate(dir);
    expect(again.code).toBe(0);
    expect(requests).toHaveLength(0); // nothing changed, nothing to pay for

    const knowledge = join(dir, "src/data/knowledge.ts");
    writeFileSync(knowledge, readFileSync(knowledge, "utf8").replace("I also mentor school students in Python and Canva.", "I also mentor school students in Python and Canva.").replace("Happy to talk!", "Glad to chat!"));
    await generate(dir);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatch(/Glad to chat/);
    rmSync(dir, { recursive: true, force: true });
  });

  it("removes clips for answers that no longer exist", async () => {
    const dir = project();
    await generate(dir);
    const manifestPath = join(dir, "public/answers/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest["old-answer"] = { file: "old-answer.mp3", hash: "00000000" };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(dir, "public/answers/old-answer.mp3"), "x");

    await generate(dir);
    expect(JSON.parse(readFileSync(manifestPath, "utf8"))["old-answer"]).toBeUndefined();
    expect(readdirSync(join(dir, "public/answers"))).not.toContain("old-answer.mp3");
    rmSync(dir, { recursive: true, force: true });
  });

  it("stops with a clear message when no key is set", async () => {
    const dir = project();
    const result = await generate(dir, [], "");
    expect(result.code).toBe(1);
    expect(result.text).toContain("GOOGLE_TTS_API_KEY");
    rmSync(dir, { recursive: true, force: true });
  });
});
