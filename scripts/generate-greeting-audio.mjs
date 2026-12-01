// Creates natural-sounding audio clips of every greeting with a cloud text-to-speech service, so the page can play
// them on ANY phone, including ones with no Marathi, Gujarati or Sanskrit voice. Run it once on your computer.
//
//   Google (free tier is plenty):  GOOGLE_TTS_API_KEY=...  npm run greetings:generate
//   Microsoft Azure (free tier):   AZURE_SPEECH_KEY=... AZURE_SPEECH_REGION=centralindia  npm run greetings:generate
//   (Windows PowerShell:  $env:GOOGLE_TTS_API_KEY="..."; npm run greetings:generate)
//
// Options: --languages mr,gu,sa   only these languages     --kinds hello,welcome   only these phrases
//          --force                 replace existing clips    --no-process            don't convert/add to the page
//          --list-voices mr        show the voices Google offers for a language
// Clips you recorded yourself (recordings/greetings/<lang>-<phrase>.*) are never overwritten unless you use --force.
// Sanskrit has no text-to-speech voice anywhere, so a Hindi voice reads it; record it yourself for the best result.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Fatal, listGoogleVoices, resolveProvider, sleep } from "./_tts.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const root = resolve(opt("--root", join(dirname(fileURLToPath(import.meta.url)), "..")));
const only = (name) => (opt(name, "") ? new Set(opt(name, "").split(",").map((s) => s.trim())) : null);
const onlyLanguages = only("--languages");
const onlyKinds = only("--kinds");
const outDir = resolve(opt("--out", join(root, "recordings/greetings")));

const slugify = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

async function main() {
  if (flag("--list-voices")) {
    for (const v of await listGoogleVoices(opt("--list-voices", "hi"))) console.log(`${v.name}  ${v.ssmlGender}`);
    return;
  }

  const { provider, speak } = resolveProvider(opt("--provider", ""));
  const { LANGUAGES } = await import(pathToFileURL(join(root, "src/data/greetings.ts")).href);
  mkdirSync(outDir, { recursive: true });
  const existing = readdirSync(outDir);

  let made = 0;
  let skipped = 0;
  for (const language of LANGUAGES) {
    if (onlyLanguages && !onlyLanguages.has(language.lang)) continue;
    for (const phrase of language.phrases) {
      const slug = slugify(phrase.meaning);
      if (onlyKinds && !onlyKinds.has(slug)) continue;
      const base = `${language.lang}-${slug}`;
      if (!flag("--force") && existing.some((f) => f.toLowerCase().startsWith(`${base}.`))) {
        skipped += 1; // you already have a clip (maybe your own recording)
        continue;
      }
      const audio = await speak(phrase.text, language.lang);
      writeFileSync(join(outDir, `${base}.mp3`), audio);
      console.log(`  made ${base}.mp3  (${language.language}: ${phrase.text})`);
      made += 1;
      await sleep(150);
    }
  }
  console.log(`Made ${made} clip(s); kept ${skipped} that already existed. Provider: ${provider}.`);

  if (!flag("--no-process") && made + skipped > 0) {
    const script = join(root, "scripts/prepare-greetings.py");
    if (existsSync(script)) {
      try {
        execFileSync("python3", [script, "--root", root, "--input", outDir], { stdio: "inherit" });
      } catch {
        console.log("Couldn't run the conversion step automatically. Run `npm run greetings`, then commit public/greetings/.");
      }
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Fatal ? error.message : `Failed: ${error.message}`);
  process.exit(1);
});
