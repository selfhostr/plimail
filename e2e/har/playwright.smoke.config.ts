import { defineConfig } from '@playwright/test';
import base from './playwright.config.ts';

// The screen tour (tests/screens.smoke.ts): like the journey, by hand only, never in CI.
export default defineConfig({ ...base, testMatch: '*.smoke.ts', timeout: 15 * 60_000 });
