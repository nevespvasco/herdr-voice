import { createRequire } from "node:module";

// sherpa-onnx-node é CommonJS e não traz tipos. Fixado em 1.13.x: a 2.x deixou de trazer
// o espeak-ng, de que o Piper precisa para fonemizar.
const require = createRequire(import.meta.url);
export const sherpa: any = require("sherpa-onnx-node");

export interface Audio {
  samples: Float32Array;
  sampleRate: number;
}
