// Creates studio-quality audio for every answer the chatbot can give, so "Ask me" speaks them with a natural voice on
// every phone. Run it once on your computer (and again after you edit answers). It only makes clips that are missing or
// whose words changed, so re-running is cheap.
//
//   Google:  GOOGLE_TTS_API_KEY=...  npm run answers:generate
//   Azure:   AZURE_SPEECH_KEY=... AZURE_SPEECH_REGION=centralindia  npm run answers:generate
//   (Windows PowerShell:  $env:GOOGLE_TTS_API_KEY="..."; npm run answers:generate)
//
// Options: --force (redo every clip)   --provider google|azure   --no-process (skip the volume-matching step)
// Output: public/answers/<id>.mp3 and public/answers/manifest.json. Commit them and deploy.
// The page only plays a clip while its text still matches the answer (a fingerprint is stored), so an edited answer is
// never read out with an old recording: it falls back to the device voice until you regenerate.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { Fatal, resolveProvider, sleep } from "./_tts.mjs";

const run = promisify(execFile);
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const root = resolve(opt("--root", join(dirname(fileURLToPath(import.meta.url)), "..")));
const outDir = join(root, "public/answers");
const manifestPath = join(outDir, "manifest.json");

async function hasFfmpeg() {
  try {
    await run("ffmpeg", ["-version"]);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const { provider, speak } = resolveProvider(opt("--provider", ""));
  const { ALL_REPLIES } = await import(pathToFileURL(join(root, "src/lib/ask.ts")).href);
  const { forSpeech, hashText } = await import(pathToFileURL(join(root, "src/lib/speech.ts")).href);

  mkdirSync(outDir, { recursive: true });
  const manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : {};
  const normalise = !flag("--no-process") && (await hasFfmpeg());

  let made = 0;
  let kept = 0;
  for (const reply of ALL_REPLIES) {
    const spoken = forSpeech(reply.text);
    const hash = hashText(spoken);
    const file = `${reply.id}.mp3`;
    if (!flag("--force") && manifest[reply.id]?.hash === hash && existsSync(join(outDir, file))) {
      kept += 1;
      continue;
    }
    const audio = await speak(spoken, "en");
    const target = join(outDir, file);
    writeFileSync(target, audio);
    if (normalise) {
      const temp = join(outDir, `${reply.id}.tmp.mp3`);
      try {
        await run("ffmpeg", ["-y", "-loglevel", "error", "-i", target, "-af", "loudnorm=I=-18:TP=-2:LRA=7", "-ac", "1", "-ar", "24000", "-b:a", "64k", temp]);
        renameSync(temp, target);
      } catch {
        rmSync(temp, { force: true }); // keep the unprocessed clip
      }
    }
    manifest[reply.id] = { file, hash };
    console.log(`  made ${file}  (${spoken.slice(0, 60)}${spoken.length > 60 ? "…" : ""})`);
    made += 1;
    await sleep(150);
  }

  // Drop clips for answers that no longer exist.
  const ids = new Set(ALL_REPLIES.map((r) => r.id));
  for (const id of Object.keys(manifest)) {
    if (!ids.has(id)) {
      rmSync(join(outDir, manifest[id].file), { force: true });
      delete manifest[id];
    }
  }

  const sorted = Object.fromEntries(Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(manifestPath, JSON.stringify(sorted, null, 2) + "\n");
  console.log(`Made ${made} clip(s); ${kept} were already up to date. Provider: ${provider}. Commit public/answers/ and deploy.`);
}

main().catch((error) => {
  console.error(error instanceof Fatal ? error.message : `Failed: ${error.message}`);
  process.exit(1);
});
