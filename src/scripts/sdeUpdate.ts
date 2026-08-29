import { ensureSde } from '../sde/ensure.js';

ensureSde().catch((e) => {
  console.error(e);
  process.exit(1);
});
