// SPDX-License-Identifier: AGPL-3.0-only
import {buildQuestServiceWorker, checkQuestServiceWorker, REPO_ROOT} from './quest-site.mjs';

const walk = buildQuestServiceWorker(REPO_ROOT);
checkQuestServiceWorker(REPO_ROOT);
console.log(`quest/sw.js built: ${walk.files.length} draw modules, cache version ${walk.cacheVersion}`);
