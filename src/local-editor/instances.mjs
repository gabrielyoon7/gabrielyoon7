import { fileURLToPath } from 'node:url';
import { createStore } from './store.mjs';
import { createGit } from './git.mjs';

// 두 API가 같은 저장 큐를 쓰도록 인스턴스를 한 곳에서 만듭니다.
export const store = createStore(fileURLToPath(new URL('../content/blog/', import.meta.url)));
export const git = createGit(fileURLToPath(new URL('../../', import.meta.url)), { exclusive: store.exclusive });
