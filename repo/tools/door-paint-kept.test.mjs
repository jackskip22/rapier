import test from 'node:test';
import {keptPaintingFenceCell} from './witnesses/_agent-paint-door.mjs';

test('an unchanged painting fence sent back with a neighbor edit keeps the painting byte for byte and refuses changed seed or paper', async () => {
  await keptPaintingFenceCell();
});
