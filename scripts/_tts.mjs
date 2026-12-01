// Shared text-to-speech helpers for the audio generators (Google Cloud Text-to-Speech or Microsoft Azure Speech).
// Used by generate-greeting-audio.mjs and generate-answer-audio.mjs. Keys come from environment variables only.

export class Fatal extends Error {}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const googleBase = () => process.env.GOOGLE_TTS_BASE || "https://texttospeech.googleapis.com";
const azureBase = () => process.env.AZURE_TTS_BASE || `https://${process.env.AZURE_SPEECH_REGION || "centralindia"}.tts.speech.microsoft.com`;

// Best voices first. If Google rejects a name we try the next one, and finally any male voice for the language.
export const GOOGLE = {
  en: { code: "en-IN", names: ["en-IN-Neural2-B", "en-IN-Wavenet-B", "en-IN-Standard-B"] },
  hi: { code: "hi-IN", names: ["hi-IN-Neural2-B", "hi-IN-Wavenet-B", "hi-IN-Standard-B"] },
  mr: { code: "mr-IN", names: ["mr-IN-Wavenet-B", "mr-IN-Standard-B"] },
  gu: { code: "gu-IN", names: ["gu-IN-Wavenet-B", "gu-IN-Standard-B"] },
  de: { code: "de-DE", names: ["de-DE-Neural2-B", "de-DE-Wavenet-B", "de-DE-Standard-B"] },
  ja: { code: "ja-JP", names: ["ja-JP-Neural2-C", "ja-JP-Wavenet-C", "ja-JP-Standard-C"] },
  sa: { code: "hi-IN", names: ["hi-IN-Neural2-B", "hi-IN-Wavenet-B", "hi-IN-Standard-B"] }, // no Sanskrit voices exist
};
export const AZURE = {
  en: { code: "en-IN", voice: "en-IN-PrabhatNeural" },
  hi: { code: "hi-IN", voice: "hi-IN-MadhurNeural" },
  mr: { code: "mr-IN", voice: "mr-IN-ManoharNeural" },
  gu: { code: "gu-IN", voice: "gu-IN-NiranjanNeural" },
  de: { code: "de-DE", voice: "de-DE-ConradNeural" },
  ja: { code: "ja-JP", voice: "ja-JP-KeitaNeural" },
  sa: { code: "hi-IN", voice: "hi-IN-MadhurNeural" },
};

const escapeXml = (text) => text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);

async function request(url, init, label) {
  for (let attempt = 0; ; attempt += 1) {
    const response = await fetch(url, init);
    if (response.ok) return response;
    if ((response.status === 429 || response.status >= 500) && attempt < 2) {
      await sleep(1500 * (attempt + 1));
      continue;
    }
    const detail = (await response.text().catch(() => "")).slice(0, 200);
    if (response.status === 401 || response.status === 403) {
      throw new Fatal(`${label} refused the key (${response.status}). Check the key and that the Text-to-Speech / Speech service is enabled. ${detail}`);
    }
    const error = new Error(`${label} error ${response.status}: ${detail}`);
    error.status = response.status;
    throw error;
  }
}

async function googleSpeak(text, lang, key) {
  const { code, names } = GOOGLE[lang];
  let lastError;
  for (const name of [...names, null]) {
    try {
      const response = await request(
        `${googleBase()}/v1/text:synthesize?key=${encodeURIComponent(key)}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            input: { text },
            voice: name ? { languageCode: code, name } : { languageCode: code, ssmlGender: "MALE" },
            audioConfig: { audioEncoding: "MP3", speakingRate: lang === "en" || lang === "de" ? 1 : 0.92 },
          }),
        },
        "Google Text-to-Speech",
      );
      const { audioContent } = await response.json();
      if (!audioContent) throw new Error("Google returned no audio");
      return Buffer.from(audioContent, "base64");
    } catch (error) {
      if (error instanceof Fatal || (error.status && error.status !== 400)) throw error;
      lastError = error; // an unknown voice name (400): try the next one
    }
  }
  throw lastError;
}

async function azureSpeak(text, lang, key) {
  const { code, voice } = AZURE[lang];
  const ssml = `<speak version="1.0" xml:lang="${code}"><voice xml:lang="${code}" name="${voice}"><prosody rate="${lang === "en" || lang === "de" ? "0%" : "-8%"}">${escapeXml(text)}</prosody></voice></speak>`;
  const response = await request(
    `${azureBase()}/cognitiveservices/v1`,
    {
      method: "POST",
      headers: {
        "Ocp-Apim-Subscription-Key": key,
        "Content-Type": "application/ssml+xml",
        "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
        "User-Agent": "portfolio-audio",
      },
      body: ssml,
    },
    "Azure Speech",
  );
  return Buffer.from(await response.arrayBuffer());
}

/** Picks Google or Azure from the options and environment variables. Returns { provider, speak(text, lang) }. */
export function resolveProvider(requested) {
  const google = process.env.GOOGLE_TTS_API_KEY;
  const azure = process.env.AZURE_SPEECH_KEY;
  const provider = requested || (google ? "google" : azure ? "azure" : "");
  if (!provider) {
    throw new Fatal("No key found. Set GOOGLE_TTS_API_KEY (Google) or AZURE_SPEECH_KEY + AZURE_SPEECH_REGION (Azure). See VOICE-SETUP.md.");
  }
  const key = provider === "google" ? google : azure;
  if (!key) throw new Fatal(`The ${provider} key isn't set.`);
  return { provider, speak: (text, lang) => (provider === "google" ? googleSpeak : azureSpeak)(text, lang, key) };
}

export async function listGoogleVoices(lang) {
  const key = process.env.GOOGLE_TTS_API_KEY;
  if (!key) throw new Fatal("Set GOOGLE_TTS_API_KEY to list voices.");
  const response = await request(`${googleBase()}/v1/voices?languageCode=${GOOGLE[lang]?.code ?? lang}&key=${encodeURIComponent(key)}`, {}, "Google Text-to-Speech");
  return (await response.json()).voices ?? [];
}
