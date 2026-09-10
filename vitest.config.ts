import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { exclude: ['**/node_modules/**', '**/dist/**', '**/e2e/**'], testTimeout: 30000, hookTimeout: 30000 } });
