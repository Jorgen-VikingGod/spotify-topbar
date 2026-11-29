import {run} from './harness.js';
import './format.test.js';
import './static.test.js';

const failed = await run();
imports.system.exit(failed ? 1 : 0);
