/**
 * Types for the props tools/v1-design.ts adds to v1's Screen at build time (the large title of design A). Typecheck
 * reads the vendored screen.tsx, which doesn't have them; this augments its exported ScreenProps.
 */
import type { ComponentChildren } from 'preact';

declare module '@v1/ui/components/screen.tsx' {
  interface ScreenProps {
    /** Root screens: one line under the large title (e.g. "Manhwa · 47 series"). Data only, never a placeholder. */
    subtitle?: ComponentChildren;
    /** Root screens draw the large title (default); false when the screen draws its own. */
    largeTitle?: boolean;
  }
}

export {};
