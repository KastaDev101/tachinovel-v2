/** Copy a report (Voice Test, the speed test, Developer): its own file so the main bundle doesn't pull in voice-test.ts. */
import { callCore } from '../capacitor-client.ts';

/** Clipboard first; else the share sheet (it has Copy), like Diagnostics. */
export async function copyText(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
    return 'Copied';
  } catch {
    await callCore('native.share', { text });
    return 'Copy Report';
  }
}

