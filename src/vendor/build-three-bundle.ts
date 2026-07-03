// Run: bun build src/vendor/build-three-bundle.ts --outfile src/vendor/three.bundle.js --target browser --minify
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
// Make globals for inline HTML use
;(globalThis as any).THREE = THREE
;(globalThis as any).OrbitControls = OrbitControls
