/** Every folder a test world created (world.ts) is removed when its test file is done. */
import { rmSync } from 'node:fs';
import { afterAll } from 'vitest';
import { createdDirs } from './world.ts';

afterAll(() => {
	for (const dir of createdDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
