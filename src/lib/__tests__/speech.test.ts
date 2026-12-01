import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forSpeech, guessLang, hashText, resetAnswerManifest, speakAnswer, speakReply } from "../speech";

describe("forSpeech", () => {
  it("removes emoji, links and bullets", () => {
    const text = "Here's my journey 🎉:\n• Jun–Aug 2026: AI-ML Intern\n• See https://example.com/x for more.";
    const spoken = forSpeech(text);
    expect(spoken).not.toMatch(/https?:|•|🎉/);
    expect(spoken).toContain("AI-ML Intern");
  });

  it("keeps only the first few sentences so answers stay short", () => {
    const text = "One is here. Two is here. Three is here. Four is here. Five is here.";
    expect(forSpeech(text)).toBe("One is here. Two is here. Three is here.");
  });

  it("never exceeds the limit, even for one very long sentence", () => {
    const spoken = forSpeech("word ".repeat(200), 100);
    expect(spoken.length).toBeLessThanOrEqual(100);
    expect(spoken.endsWith("…")).toBe(true);
  });

  it("returns nothing for empty text", () => {
    expect(forSpeech("   ")).toBe("");
  });
});

describe("guessLang", () => {
  it("recognises the scripts we speak", () => {
    expect(guessLang("Hello there")).toBe("en");
    expect(guessLang("नमस्ते")).toBe("hi");
    expect(guessLang("નમસ્તે")).toBe("gu");
    expect(guessLang("こんにちは")).toBe("ja");
  });
});

describe("speakReply", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function install(voices: { name: string; lang: string }[]) {
    const spoken: { text: string; onend: (() => void) | null }[] = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("speechSynthesis", { speak: (u: (typeof spoken)[number]) => spoken.push(u), cancel: vi.fn(), getVoices: () => voices, speaking: false, pending: false });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        text: string;
        voice: unknown;
        lang = "";
        rate = 1;
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      },
    );
    return spoken;
  }

  it("speaks the answer and then says it's done", () => {
    const spoken = install([{ name: "Veena", lang: "en-IN" }]);
    const done = vi.fn();
    speakReply("I built Chotu. It is an assistant.", done);
    vi.advanceTimersByTime(10);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].text).toBe("I built Chotu. It is an assistant.");
    expect(done).toHaveBeenCalledTimes(0);
    spoken[0].onend?.();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("finishes at once when there is no suitable voice, so a conversation never stalls", () => {
    const spoken = install([{ name: "Veena", lang: "en-IN" }]);
    const done = vi.fn();
    speakReply("नमस्ते", done); // no Hindi voice: don't read it with an English one
    expect(done).toHaveBeenCalledTimes(1);
    expect(spoken).toHaveLength(0);
  });

  it("does not hang if the browser never reports the end", () => {
    install([{ name: "Veena", lang: "en-IN" }]);
    const done = vi.fn();
    speakReply("A short answer.", done);
    vi.advanceTimersByTime(7000);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("can be stopped without calling done", () => {
    install([{ name: "Veena", lang: "en-IN" }]);
    const done = vi.fn();
    const stop = speakReply("A short answer.", done);
    stop();
    vi.advanceTimersByTime(7000);
    expect(done).toHaveBeenCalledTimes(0);
  });
});

describe("hashText", () => {
  it("gives a short, stable fingerprint that changes with the words", () => {
    expect(hashText("Hello there")).toBe(hashText("Hello there"));
    expect(hashText("Hello there")).not.toBe(hashText("Hello there."));
    expect(hashText("Hello there")).toMatch(/^[0-9a-f]{8}$/);
    expect(hashText("")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("speakAnswer", () => {
  const text = "I built Chotu. It is an assistant.";
  const flush = async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };

  class FakeAudio {
    static made: FakeAudio[] = [];
    static playFails = false;
    src: string;
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    paused = false;
    constructor(src: string) {
      this.src = src;
      FakeAudio.made.push(this);
    }
    play() {
      return FakeAudio.playFails ? Promise.reject(new Error("blocked")) : Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }

  function setup(manifest: unknown, ok = true) {
    FakeAudio.made = [];
    FakeAudio.playFails = false;
    resetAnswerManifest();
    const spoken: { text: string }[] = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("Audio", FakeAudio);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok, json: async () => manifest }));
    vi.stubGlobal("speechSynthesis", { speak: (u: { text: string }) => spoken.push(u), cancel: vi.fn(), getVoices: () => [{ name: "Veena", lang: "en-IN" }], speaking: false, pending: false });
    vi.stubGlobal("SpeechSynthesisUtterance", class { text: string; voice: unknown; lang = ""; rate = 1; onend: (() => void) | null = null; onerror: (() => void) | null = null; constructor(t: string) { this.text = t; } });
    return spoken;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("plays the studio-quality clip when it still matches the answer", async () => {
    const spoken = setup({ about: { file: "about.mp3", hash: hashText(forSpeech(text)) } });
    const done = vi.fn();
    speakAnswer("about", text, done);
    await flush();
    vi.advanceTimersByTime(10);

    expect(FakeAudio.made.map((a) => a.src)).toEqual(["/answers/about.mp3"]);
    expect(spoken).toHaveLength(0); // no robot voice
    expect(done).toHaveBeenCalledTimes(0);
    FakeAudio.made[0].onended?.();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("never plays an old recording after the answer was edited", async () => {
    const spoken = setup({ about: { file: "about.mp3", hash: hashText(forSpeech("The old words.")) } });
    speakAnswer("about", text, vi.fn());
    await flush();
    vi.advanceTimersByTime(10);

    expect(FakeAudio.made).toHaveLength(0);
    expect(spoken).toHaveLength(1);
    expect(spoken[0].text).toBe(text);
  });

  it("uses the device voice for answers with no clip, or when the list can't be loaded", async () => {
    let spoken = setup({});
    speakAnswer("unknown-id", text, vi.fn());
    await flush();
    vi.advanceTimersByTime(10);
    expect(spoken).toHaveLength(1);

    spoken = setup(null, false);
    speakAnswer("about", text, vi.fn());
    await flush();
    vi.advanceTimersByTime(10);
    expect(spoken).toHaveLength(1);
  });

  it("falls back to the device voice if the clip fails to play", async () => {
    const spoken = setup({ about: { file: "about.mp3", hash: hashText(forSpeech(text)) } });
    const done = vi.fn();
    speakAnswer("about", text, done);
    await flush();
    FakeAudio.made[0].onerror?.();
    vi.advanceTimersByTime(10);
    expect(spoken).toHaveLength(1);

    FakeAudio.playFails = true;
    const second = setup({ about: { file: "about.mp3", hash: hashText(forSpeech(text)) } });
    FakeAudio.playFails = true;
    speakAnswer("about", text, done);
    await flush();
    await flush();
    vi.advanceTimersByTime(10);
    expect(second).toHaveLength(1);
  });

  it("can be stopped, and then says nothing more", async () => {
    const spoken = setup({ about: { file: "about.mp3", hash: hashText(forSpeech(text)) } });
    const done = vi.fn();
    const stop = speakAnswer("about", text, done);
    await flush();
    stop();
    expect(FakeAudio.made[0].paused).toBe(true);
    FakeAudio.made[0].onended?.();
    vi.advanceTimersByTime(30000);
    expect(done).toHaveBeenCalledTimes(0);
    expect(spoken).toHaveLength(0);
  });
});
