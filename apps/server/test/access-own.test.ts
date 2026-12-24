import { afterAll, beforeAll } from 'vite-plus/test';
import { startWorld, stopWorld } from './access-world.js';
import { usesTheirOwn } from './own-library.js';

beforeAll(() => startWorld('own'));
afterAll(stopWorld);

usesTheirOwn('owner');
