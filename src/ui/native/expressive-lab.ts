/**
 * More › Developer › Voice Models: her model, Pocket TTS, on the iPhone (docs/expressive-tts.md): download it on demand
 * (Wi-Fi, size shown, confirmed with the native alert), play a sample with it and with Kokoro (A/B), run a speed test
 * (load, time to first audio, × real time, memory, thermal), free the model, copy the report. Its numbers refresh once
 * a second only while something runs (a download, a model loading, a sample, a speed test).
 * Personal flavor: a Nephis model pack (.tnmodel) opened with "Open in TachiNovel" opens this screen with the result
 * (installVoiceImports).
 * Native side: ExpressiveVoicePlugin.swift (ExpressiveService + ExpressiveSpeechEngine, Kokoro fallback).
 *
 * This file is the plugin and the import listener only (main bundle); the screen is expressive-lab-screen.ts, in the
 * voice-lab script (src/ui/voice-lab, 2026-12-11) that loads when it opens.
 */
import { registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import type { ExpressiveLine } from './expressive-samples.ts';
import { openExpressiveLabLazy } from '../voice-lab/lazy.ts';

type Obj = Record<string, unknown>;

interface ExpressiveVoicePlugin {
  status(): Promise<Obj>;
  download(o: { engine: string }): Promise<Obj>;
  cancelDownload(o: { engine: string }): Promise<Obj>;
  remove(o: { engine: string }): Promise<Obj>;
  play(o: { engine: string; sample: string; lines: ExpressiveLine[] }): Promise<Obj>;
  stop(): Promise<Obj>;
  speedTest(o: { engine: string; sample: string; lines: ExpressiveLine[] }): Promise<Obj>;
  cancelSpeedTest(): Promise<Obj>;
  unload(): Promise<Obj>;
  resetCrashes(): Promise<Obj>;
  resetStats(): Promise<Obj>;
  /** float32: a 32-bit float WAV (the exact samples that played) instead of 16-bit. */
  recordStart(o?: { float32?: boolean }): Promise<{ recording: boolean; float32?: boolean }>;
  /** sampleRate: the rate of the read the WAV holds (24 kHz, or 44.1 kHz with her studio); absent in older builds. */
  recordStop(): Promise<{ saved: boolean; bytes: number; sampleRate?: number; float32?: boolean }>;
  shareRecording(): Promise<void>;
  /** placement: only where Core ML runs her studio's models (MLComputePlan), on its own. */
  studioTest(o?: { placement?: boolean }): Promise<Obj>;
  /** Stop during the studio speed test: native cancels it (it then answers `stopped`). */
  studioTestStop(): Promise<Obj>;
  studioEnable(o: { on: boolean }): Promise<Obj>;
  /** Nephis's model packs on this iPhone (voice-packs.ts normalizes the answer); select/delete answer the same. */
  nephisPacks(): Promise<Obj>;
  selectNephisPack(o: { id: string }): Promise<Obj>;
  deleteNephisPack(o: { id: string }): Promise<Obj>;
  /** A pack reads narration or quoted dialogue (over its pack.json "role"); answers the packs. */
  setNephisPackRole(o: { id: string; role: 'narrator' | 'dialogue' }): Promise<Obj>;
  /** The dialogue pack she reads quoted dialogue with; null: the narrator pack reads it too. Answers the packs. */
  selectNephisDialogue(o: { id: string | null }): Promise<Obj>;
  /** Voice speed test (VoiceSpeedTest.swift, voice-speed.ts): renders the test passage the way Listen does, without
   * playing it, and answers the report ({ran: false, error} when it can't run); progress as the "voiceSpeedTest" event.
   * `banked` (seconds): the steady-state run, as if that much audio were already waiting (Developer: 60). */
  voiceSpeedTest(o?: { banked?: number }): Promise<Obj>;
  /** Stop: no new call starts; the report then says "stopped". */
  voiceSpeedTestStop(): Promise<{ stopping?: boolean }>;
  /** Plays the last rendered passage ({stop: true}: stops it). */
  voiceSpeedTestPlay(o?: { stop?: boolean }): Promise<{ playing: boolean; seconds?: number }>;
}

/** Events (kept out of the method list above, which mirrors the Swift plugin's methods). */
interface ExpressiveVoiceEvents {
  /** A Nephis model pack (.tnmodel) opened with "Open in TachiNovel" or dropped into Documents was installed (or refused). */
  addListener(event: 'voiceImport', fn: (e: Obj) => void): Promise<PluginListenerHandle>;
  /** The Voice speed test as it goes: {step, text, done, total}. */
  addListener(event: 'voiceSpeedTest', fn: (e: Obj) => void): Promise<PluginListenerHandle>;
}

export const ExpressiveVoice = registerPlugin<ExpressiveVoicePlugin & ExpressiveVoiceEvents>('ExpressiveVoice');

/** The banner for a pack install's result ({ok, message} from native). */
export function importEventMessage(e: unknown): { message: string; error: boolean } {
  const r = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
  const ok = r.ok === true;
  const message = typeof r.message === 'string' && r.message.trim() ? r.message.trim().slice(0, 400) : ok ? 'Voice pack installed.' : 'Couldn’t install the voice pack.';
  return { message, error: !ok };
}

/** "Open in TachiNovel" results for .tnmodel packs: open Voice Models with what happened (personal flavor, main.ts). */
export function installVoiceImports(): void {
  void ExpressiveVoice.addListener('voiceImport', (e) => {
    const { message, error } = importEventMessage(e);
    openExpressiveLabLazy({ message, error });
  }).catch(() => undefined);
}
