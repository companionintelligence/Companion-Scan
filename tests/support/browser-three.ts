// Playwright evaluates browser code outside Vite's transform. Re-export here so Vite
// resolves the same Three.js module as SceneEditor, including with a custom cacheDir.
// A second copy makes instanceof checks reject otherwise valid scene objects.
export * from 'three'
